// Packages a pre-composed template tarball (Option B) for fast offline-friendly app creation.
//
//   node --experimental-strip-types scripts/pack-template.ts --template nextjs/app --out <path.tgz>
//        [--registry-url <url with {name}>] [--blocks a,b] [--meta-out <path.meta.json>]
//
// 1. runs `compose.ts --no-install` into a temporary staging directory (blocks, scripts/gen,
//    components.json, pnpm-lock.yaml, and .constructive/compose.json — zero node_modules/.next)
// 2. stamps `precomposed: true` in `.constructive/compose.json`
// 3. packs a clean, deterministic `.tgz` archive with `tar -czf` and verifies its entries
// 4. writes `<path>.meta.json` with template/registry hashes, archive sha256, and byte size
//
// Step timings go to stderr; a JSON summary goes to stdout.

import { execFileSync, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
	lstatSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	renameSync,
	rmSync,
	utimesSync,
	writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { parseArgs } from 'node:util';
import { gunzipSync } from 'node:zlib';

import {
	assertToolchain,
	type ComposeMarker,
	findOnPath,
	metaPathForArchive,
	parseTarBuffer,
	type TemplateArchiveMeta,
	validateTarEntryPath,
} from './compose-lib.ts';

const COMPOSE_SCRIPT = resolve(import.meta.dirname, 'compose.ts');
const FORBIDDEN_NAMES = new Set(['node_modules', '.next', 'out', 'dist', '.git', '.DS_Store']);
// 2020-01-01T00:00:00Z — stable across POSIX/macOS/Linux when SOURCE_DATE_EPOCH is unset.
const DEFAULT_EPOCH_SEC = 1_577_836_800;

type Step = { step: string; ms: number };
type TarFlavor = 'bsdtar' | 'gnu' | 'unknown';

function log(message: string) {
	process.stderr.write(`${message}\n`);
}

async function timed<T>(steps: Step[], step: string, work: () => Promise<T> | T): Promise<T> {
	const started = performance.now();
	const result = await work();
	const ms = Math.round(performance.now() - started);
	steps.push({ step, ms });
	log(`✓ ${step.padEnd(28)} ${(ms / 1000).toFixed(1)}s`);
	return result;
}

function runCommand(command: string, args: string[], options: { cwd?: string; env?: NodeJS.ProcessEnv; passthroughStderr?: boolean } = {}): Promise<void> {
	return new Promise((resolvePromise, reject) => {
		const child = spawn(command, args, {
			cwd: options.cwd,
			env: options.env ?? process.env,
			stdio: ['ignore', 'pipe', options.passthroughStderr ? 'inherit' : 'pipe'],
		});
		let output = '';
		child.stdout?.on('data', (chunk: Buffer) => (output += chunk.toString()));
		child.stderr?.on('data', (chunk: Buffer) => (output += chunk.toString()));
		child.on('error', reject);
		child.on('exit', (code) =>
			code === 0
				? resolvePromise()
				: reject(new Error(`${command} ${args.join(' ')} exited with ${code}${output ? `\n${output}` : ''}`)),
		);
	});
}

function detectTarFlavor(tarPath: string): TarFlavor {
	try {
		const out = execFileSync(tarPath, ['--version'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
		if (/GNU tar/i.test(out)) return 'gnu';
		if (/bsdtar/i.test(out)) return 'bsdtar';
	} catch {
		// Fall through to generic POSIX flags.
	}
	return 'unknown';
}

function collectStagedFiles(stageDir: string, currentDir = stageDir): string[] {
	const files: string[] = [];
	const entries = readdirSync(currentDir, { withFileTypes: true }).sort((a, b) =>
		a.name < b.name ? -1 : a.name > b.name ? 1 : 0,
	);
	for (const entry of entries) {
		if (FORBIDDEN_NAMES.has(entry.name)) {
			throw new Error(`Staging directory contains forbidden path: ${relative(stageDir, join(currentDir, entry.name))}`);
		}
		const abs = join(currentDir, entry.name);
		const stat = lstatSync(abs);
		if (stat.isSymbolicLink()) {
			throw new Error(`Staging directory contains unexpected symlink: ${relative(stageDir, abs)}`);
		}
		if (stat.isDirectory()) {
			files.push(...collectStagedFiles(stageDir, abs));
		} else if (stat.isFile()) {
			const rel = relative(stageDir, abs).split(sep).join('/');
			if (rel.startsWith('-')) {
				throw new Error(`Staging directory contains filename starting with '-': ${rel}`);
			}
			files.push(validateTarEntryPath(rel, stageDir));
		}
	}
	return files.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
}

function deterministicEpochSec(): { epochSec: number; fromEnv: boolean } {
	const raw = process.env.SOURCE_DATE_EPOCH?.trim();
	if (!raw) return { epochSec: DEFAULT_EPOCH_SEC, fromEnv: false };
	const parsed = Number.parseInt(raw, 10);
	if (!Number.isFinite(parsed) || parsed < 0) {
		throw new Error(`Invalid SOURCE_DATE_EPOCH: ${raw}`);
	}
	return { epochSec: parsed, fromEnv: true };
}

function buildTarArgs(flavor: TarFlavor, outArchive: string, stageDir: string, fileListPath: string): { args: string[]; env: NodeJS.ProcessEnv } {
	if (flavor === 'bsdtar') {
		return {
			args: [
				'--uid', '0',
				'--gid', '0',
				'--uname', '',
				'--gname', '',
				'--no-xattrs',
				'--no-mac-metadata',
				'--options', 'gzip:!timestamp',
				'-czf', outArchive,
				'-C', stageDir,
				'-T', fileListPath,
			],
			env: { ...process.env, COPYFILE_DISABLE: '1' },
		};
	}
	if (flavor === 'gnu') {
		return {
			args: [
				'--sort=name',
				'--owner=0',
				'--group=0',
				'--numeric-owner',
				'-czf', outArchive,
				'-C', stageDir,
				'-T', fileListPath,
			],
			env: { ...process.env },
		};
	}
	return {
		args: ['-czf', outArchive, '-C', stageDir, '-T', fileListPath],
		env: { ...process.env },
	};
}

async function main() {
	const started = performance.now();
	const { values } = parseArgs({
		options: {
			template: { type: 'string' },
			out: { type: 'string' },
			'registry-url': { type: 'string' },
			blocks: { type: 'string' },
			'meta-out': { type: 'string' },
		},
	});
	if (!values.template || !values.out) {
		throw new Error(
			'Usage: pack-template --template <dir> --out <path.tgz> [--registry-url <url>] [--blocks a,b] [--meta-out <path.meta.json>]',
		);
	}

	assertToolchain({ purpose: 'pack the pre-composed app template' });
	const tarPath = findOnPath('tar');
	if (!tarPath) {
		throw new Error('tar is required to pack the pre-composed app template, but was not found on PATH.');
	}

	const outArchive = resolve(values.out);
	const metaPath = values['meta-out'] ? resolve(values['meta-out']) : metaPathForArchive(outArchive);
	const { epochSec, fromEnv: pinnedEpoch } = deterministicEpochSec();
	const steps: Step[] = [];

	const tmpRoot = mkdtempSync(join(tmpdir(), 'pack-template-'));
	const stageDir = join(tmpRoot, 'app');
	const fileListPath = join(tmpRoot, 'files.txt');
	const tmpArchive = `${outArchive}.packing-${process.pid}`;

	try {
		const composeArgs = [
			'--experimental-strip-types',
			COMPOSE_SCRIPT,
			'--template', values.template,
			'--out', stageDir,
			'--no-install',
			'--force',
		];
		if (values['registry-url']) composeArgs.push('--registry-url', values['registry-url']);
		if (values.blocks) composeArgs.push('--blocks', values.blocks);

		await timed(steps, 'compose --no-install', () =>
			runCommand(process.execPath, composeArgs, { passthroughStderr: true }),
		);

		const markerPath = join(stageDir, '.constructive', 'compose.json');
		const marker = JSON.parse(readFileSync(markerPath, 'utf8')) as ComposeMarker;
		marker.precomposed = true;
		if (pinnedEpoch) marker.composedAt = new Date(epochSec * 1000).toISOString();
		writeFileSync(markerPath, `${JSON.stringify(marker, null, 2)}\n`);

		const files = await timed(steps, 'verify staged files', () => {
			const list = collectStagedFiles(stageDir);
			const mtime = new Date(epochSec * 1000);
			for (const rel of list) utimesSync(join(stageDir, rel), mtime, mtime);
			writeFileSync(fileListPath, `${list.join('\n')}\n`);
			return list;
		});

		const flavor = detectTarFlavor(tarPath);
		mkdirSync(dirname(outArchive), { recursive: true });
		rmSync(tmpArchive, { force: true });
		const { args: tarArgs, env: tarEnv } = buildTarArgs(flavor, tmpArchive, stageDir, fileListPath);
		await timed(steps, `tar -czf (${flavor}, ${files.length} files)`, () =>
			runCommand(tarPath, tarArgs, { env: tarEnv }),
		);

		const { sha256, sizeBytes } = await timed(steps, 'verify & hash tarball', () => {
			const bytes = readFileSync(tmpArchive);
			const parsed = parseTarBuffer(gunzipSync(bytes), stageDir);
			const fileEntries = parsed.filter((entry) => entry.type === 'file');
			if (fileEntries.length !== files.length) {
				throw new Error(`Packed archive entry count mismatch: expected ${files.length}, got ${fileEntries.length}.`);
			}
			return {
				sha256: createHash('sha256').update(bytes).digest('hex'),
				sizeBytes: bytes.length,
			};
		});

		renameSync(tmpArchive, outArchive);

		const meta: TemplateArchiveMeta = {
			template: marker.template,
			framework: marker.framework,
			...(marker.outDir ? { outDir: marker.outDir } : {}),
			templateSha: marker.templateSha,
			registryUrl: marker.registryUrl,
			registryIndexHash: marker.registryIndexHash,
			registryContentHash: marker.registryContentHash,
			blocks: marker.blocks,
			shadcn: marker.shadcn,
			composedAt: marker.composedAt,
			sha256,
			sizeBytes,
		};
		mkdirSync(dirname(metaPath), { recursive: true });
		writeFileSync(metaPath, `${JSON.stringify(meta, null, 2)}\n`);

		const totalMs = Math.round(performance.now() - started);
		log(
			`packed ${meta.template} → ${outArchive} (${(sizeBytes / 1024).toFixed(1)} KB, ${files.length} files, sha256:${sha256.slice(0, 12)}) in ${(totalMs / 1000).toFixed(1)}s`,
		);
		process.stdout.write(
			`${JSON.stringify({ out: outArchive, metaPath, fileCount: files.length, ...meta, steps, totalMs }, null, 2)}\n`,
		);
	} catch (error) {
		rmSync(tmpArchive, { force: true });
		throw error;
	} finally {
		rmSync(tmpRoot, { recursive: true, force: true });
	}
}

main().catch((error: unknown) => {
	log(`pack-template failed: ${error instanceof Error ? error.message : String(error)}`);
	process.exit(1);
});
