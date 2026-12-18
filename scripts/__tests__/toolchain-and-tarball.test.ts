import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { gzipSync } from 'node:zlib';

import {
	assertNodeVersion,
	assertPnpm,
	metaPathForArchive,
	parseTarBuffer,
	unpackTarGz,
	validateTarEntryPath,
} from '../compose-lib.ts';

const REPO_ROOT = resolve(import.meta.dirname, '..', '..');
const COMPOSE_SCRIPT = join(REPO_ROOT, 'scripts', 'compose.ts');
const PACK_SCRIPT = join(REPO_ROOT, 'scripts', 'pack-template.ts');
const UNPACK_SCRIPT = join(REPO_ROOT, 'scripts', 'unpack-template.ts');

/** Builds a minimal POSIX ustar tar archive buffer for testing safe/adversarial entries. */
function buildTarGz(
	entries: Array<{ name: string; content?: string; typeflag?: string; mode?: number; linkname?: string }>,
): Buffer {
	const blocks: Buffer[] = [];
	for (const entry of entries) {
		const header = Buffer.alloc(512, 0);
		const data = Buffer.from(entry.content ?? '', 'utf8');
		const typeflag = entry.typeflag ?? '0';
		const mode = entry.mode ?? (typeflag === '5' ? 0o755 : 0o644);
		header.write(entry.name, 0, Math.min(entry.name.length, 100), 'utf8');
		header.write(`${mode.toString(8).padStart(7, '0')}\0`, 100, 8, 'ascii');
		header.write(`${'0'.padStart(7, '0')}\0`, 108, 8, 'ascii');
		header.write(`${'0'.padStart(7, '0')}\0`, 116, 8, 'ascii');
		header.write(`${data.length.toString(8).padStart(11, '0')}\0`, 124, 12, 'ascii');
		header.write(`${'0'.padStart(11, '0')}\0`, 136, 12, 'ascii');
		header.fill(0x20, 148, 156); // checksum field placeholder
		header.write(typeflag, 156, 1, 'ascii');
		if (entry.linkname) {
			header.write(entry.linkname, 157, Math.min(entry.linkname.length, 100), 'utf8');
		}
		header.write('ustar\0', 257, 6, 'ascii');
		header.write('00', 263, 2, 'ascii');

		let sum = 0;
		for (let i = 0; i < 512; i++) sum += header[i];
		header.write(`${sum.toString(8).padStart(6, '0')}\0 `, 148, 8, 'ascii');

		blocks.push(header);
		if (data.length > 0) {
			blocks.push(data);
			const rem = data.length % 512;
			if (rem !== 0) blocks.push(Buffer.alloc(512 - rem, 0));
		}
	}
	blocks.push(Buffer.alloc(1024, 0));
	return gzipSync(Buffer.concat(blocks));
}

describe('toolchain preflight', () => {
	let work: string;
	beforeEach(() => {
		work = mkdtempSync(join(tmpdir(), 'templates-preflight-'));
	});
	afterEach(() => rmSync(work, { recursive: true, force: true }));

	it('accepts safe Node >= 22.19.0 and rejects older or CVE-2026-143945 vulnerable versions with actionable messages', () => {
		assert.doesNotThrow(() => assertNodeVersion('22.19.0'));
		assert.doesNotThrow(() => assertNodeVersion('v22.21.3'));
		assert.doesNotThrow(() => assertNodeVersion('24.0.0'));
		assert.doesNotThrow(() => assertNodeVersion('26.15.1'));
		assert.doesNotThrow(() => assertNodeVersion('26.16.0'));
		assert.doesNotThrow(() => assertNodeVersion('27.0.0-alpha.0.4.0'));
		assert.throws(
			() => assertNodeVersion('22.18.9'),
			/Node\.js >= 22\.19\.0 is required for --experimental-strip-types \(found v22\.18\.9\)/,
		);
		assert.throws(
			() => assertNodeVersion('20.19.0'),
			/Node\.js >= 22\.19\.0 is required for --experimental-strip-types \(found v20\.19\.0\)/,
		);
		for (const vulnerable of ['26.0.0', '26.13.1', '26.15.0', 'v26.15.0', '27.0.0-alpha.0.0', '27.0.0-alpha.0.3', '27.0.0-alpha.0.3.0']) {
			assert.throws(
				() => assertNodeVersion(vulnerable),
				/CVE-2026-143945.*26\.15\.1/,
				`expected vulnerable Node.js ${vulnerable} to be rejected`,
			);
		}
	});

	it('assertPnpm throws an actionable install message when pnpm is missing from PATH', () => {
		const emptyBin = join(work, 'empty-bin');
		mkdirSync(emptyBin, { recursive: true });
		assert.throws(
			() => assertPnpm(emptyBin),
			(error: unknown) => {
				assert.ok(error instanceof Error);
				assert.equal(
					error.message,
					'pnpm is required to compose the app template, but was not found on PATH. Install it with: corepack enable pnpm (or npm install -g pnpm)',
				);
				return true;
			},
		);
	});

	it('compose.ts fails immediately with the actionable pnpm error under a restricted PATH', () => {
		const emptyBin = join(work, 'empty-bin');
		const outDir = join(work, 'app');
		mkdirSync(emptyBin, { recursive: true });

		const result = spawnSync(
			process.execPath,
			['--experimental-strip-types', COMPOSE_SCRIPT, '--template', 'nextjs/app', '--out', outDir],
			{
				cwd: REPO_ROOT,
				env: { ...process.env, PATH: emptyBin },
				encoding: 'utf8',
			},
		);

		assert.notEqual(result.status, 0);
		assert.match(
			result.stderr,
			/pnpm is required to compose the app template, but was not found on PATH\. Install it with: corepack enable pnpm \(or npm install -g pnpm\)/,
		);
		assert.doesNotMatch(result.stderr, /ENOENT/);
		assert.equal(existsSync(outDir), false, 'preflight must fail before creating output directory');
	});

	it('pack-template.ts fails immediately with an actionable pnpm error under a restricted PATH', () => {
		const emptyBin = join(work, 'empty-bin');
		const archivePath = join(work, 'nextjs-app.tgz');
		mkdirSync(emptyBin, { recursive: true });

		const result = spawnSync(
			process.execPath,
			['--experimental-strip-types', PACK_SCRIPT, '--template', 'nextjs/app', '--out', archivePath],
			{
				cwd: REPO_ROOT,
				env: { ...process.env, PATH: emptyBin },
				encoding: 'utf8',
			},
		);

		assert.notEqual(result.status, 0);
		assert.match(
			result.stderr,
			/pnpm is required to pack the pre-composed app template, but was not found on PATH\. Install it with: corepack enable pnpm \(or npm install -g pnpm\)/,
		);
		assert.doesNotMatch(result.stderr, /ENOENT/);
		assert.equal(existsSync(archivePath), false);
	});
});

describe('safe tarball validation and extraction', () => {
	let work: string;
	beforeEach(() => {
		work = mkdtempSync(join(tmpdir(), 'templates-tarball-'));
	});
	afterEach(() => rmSync(work, { recursive: true, force: true }));

	it('derives <path>.meta.json from .tgz and .tar.gz archive paths', () => {
		assert.equal(metaPathForArchive('/tmp/nextjs-app.tgz'), '/tmp/nextjs-app.meta.json');
		assert.equal(metaPathForArchive('/tmp/nextjs-app.tar.gz'), '/tmp/nextjs-app.meta.json');
		assert.equal(metaPathForArchive('/tmp/nextjs-app.bin'), '/tmp/nextjs-app.bin.meta.json');
	});

	it('rejects path traversal, absolute paths, backslash traversal, and NUL bytes', () => {
		const dest = join(work, 'out');
		assert.equal(validateTarEntryPath('src/app/page.tsx', dest), 'src/app/page.tsx');
		assert.equal(validateTarEntryPath('./.constructive/compose.json', dest), '.constructive/compose.json');
		assert.equal(validateTarEntryPath('.', dest, { allowRoot: true }), '.');

		for (const bad of [
			'../escape.txt',
			'a/b/../../../escape.txt',
			'/etc/passwd',
			'\\windows\\system32',
			'..\\escape.txt',
			'C:\\evil.txt',
			'foo\0bar.txt',
			'',
		]) {
			assert.throws(() => validateTarEntryPath(bad, dest), /Unsafe tar entry path/, `expected rejection for ${JSON.stringify(bad)}`);
		}
	});

	it('rejects malicious archives with ../ traversal without writing any files', () => {
		const archive = join(work, 'evil.tgz');
		const dest = join(work, 'extracted');
		const escaped = join(work, 'escape.txt');
		writeFileSync(
			archive,
			buildTarGz([
				{ name: 'package.json', content: '{"name":"ok"}\n' },
				{ name: '../escape.txt', content: 'pwned\n' },
			]),
		);

		assert.throws(() => unpackTarGz(archive, dest), /path traversal not allowed/i);
		assert.equal(existsSync(escaped), false, 'traversal target must never be written');
		assert.equal(existsSync(join(dest, 'package.json')), false, 'validation must reject before writing any file');
	});

	it('rejects absolute paths, symlinks, and hardlinks in archives', () => {
		const dest = join(work, 'extracted');

		const absArchive = join(work, 'abs.tgz');
		writeFileSync(absArchive, buildTarGz([{ name: '/tmp/evil.txt', content: 'x' }]));
		assert.throws(() => unpackTarGz(absArchive, dest), /absolute path not allowed/i);

		const symlinkArchive = join(work, 'symlink.tgz');
		writeFileSync(symlinkArchive, buildTarGz([{ name: 'link', typeflag: '2', linkname: '/etc/passwd' }]));
		assert.throws(() => unpackTarGz(symlinkArchive, dest), /symlink entries are not allowed/i);

		const hardlinkArchive = join(work, 'hardlink.tgz');
		writeFileSync(hardlinkArchive, buildTarGz([{ name: 'hlink', typeflag: '1', linkname: '../secret' }]));
		assert.throws(() => unpackTarGz(hardlinkArchive, dest), /hardlink entries are not allowed/i);
	});

	it('unpack-template.ts CLI rejects path-traversal archives cleanly and leaves no artifacts', () => {
		const archive = join(work, 'traversal.tgz');
		const dest = join(work, 'app');
		writeFileSync(archive, buildTarGz([{ name: 'sub/../../outside.txt', content: 'nope' }]));

		const result = spawnSync(
			process.execPath,
			['--experimental-strip-types', UNPACK_SCRIPT, '--archive', archive, '--out', dest],
			{ cwd: REPO_ROOT, encoding: 'utf8' },
		);

		assert.notEqual(result.status, 0);
		assert.match(result.stderr, /path traversal not allowed/i);
		assert.equal(existsSync(dest), false);
		assert.equal(existsSync(join(work, 'outside.txt')), false);
	});

	it('safely round-trips a real system tar -czf archive with long paths, dotfiles, and sha256 verification', () => {
		const src = join(work, 'src');
		const longDir = join('src', 'components', 'very-deeply-nested-directory-for-pax-or-ustar-prefix-testing', 'segment-two', 'segment-three');
		mkdirSync(join(src, '.constructive'), { recursive: true });
		mkdirSync(join(src, longDir), { recursive: true });
		writeFileSync(join(src, 'package.json'), '{"name":"roundtrip"}\n');
		writeFileSync(join(src, '.constructive', 'compose.json'), '{"precomposed":true}\n');
		writeFileSync(join(src, longDir, 'component-with-a-very-long-filename.tsx'), 'export const x = 1;\n');

		const archive = join(work, 'real.tgz');
		execFileSync('tar', ['-czf', archive, '-C', src, '.constructive/compose.json', 'package.json', `${longDir}/component-with-a-very-long-filename.tsx`], {
			env: { ...process.env, COPYFILE_DISABLE: '1' },
		});

		const expectedSha = createHash('sha256').update(readFileSync(archive)).digest('hex');
		const dest = join(work, 'unpacked');

		// Mismatched sha256 fails before writing.
		assert.throws(() => unpackTarGz(archive, dest, { expectedSha256: '0'.repeat(64) }), /SHA-256 mismatch/);
		assert.equal(existsSync(dest), false);

		// Matching sha256 succeeds through the CLI.
		const result = spawnSync(
			process.execPath,
			['--experimental-strip-types', UNPACK_SCRIPT, '--archive', archive, '--out', dest, '--sha256', expectedSha],
			{ cwd: REPO_ROOT, encoding: 'utf8' },
		);
		assert.equal(result.status, 0, result.stderr);
		const summary = JSON.parse(result.stdout) as { filesExtracted: number; sha256: string; marker?: { precomposed?: boolean } };
		assert.equal(summary.filesExtracted, 3);
		assert.equal(summary.sha256, expectedSha);
		assert.equal(summary.marker?.precomposed, true);

		assert.equal(readFileSync(join(dest, 'package.json'), 'utf8'), '{"name":"roundtrip"}\n');
		assert.equal(readFileSync(join(dest, longDir, 'component-with-a-very-long-filename.tsx'), 'utf8'), 'export const x = 1;\n');
		assert.ok(statSync(join(dest, '.constructive', 'compose.json')).isFile());

		// Also verify parseTarBuffer directly recognizes all 3 files.
		const entries = parseTarBuffer(
			execFileSync('gzip', ['-dc', archive]),
			dest,
		);
		assert.equal(entries.filter((e) => e.type === 'file').length, 3);
	});
});
