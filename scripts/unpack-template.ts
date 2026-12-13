// Safely extracts a pre-composed template tarball (Option B) into an app directory.
//
//   node --experimental-strip-types scripts/unpack-template.ts --archive <path.tgz> --out <dir>
//        [--sha256 <expected-sha256>] [--force]
//
// Rejects path traversal (`..`), absolute paths, symlinks, hardlinks, and device nodes
// before writing any files. Extracts into a sibling staging directory and moves it into
// place only when every entry succeeds.

import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';

import { assertNodeVersion, type ComposeMarker, unpackTarGz } from './compose-lib.ts';

function log(message: string) {
	process.stderr.write(`${message}\n`);
}

function main() {
	const started = performance.now();
	const { values } = parseArgs({
		options: {
			archive: { type: 'string' },
			out: { type: 'string' },
			sha256: { type: 'string' },
			force: { type: 'boolean', default: false },
		},
	});
	if (!values.archive || !values.out) {
		throw new Error('Usage: unpack-template --archive <path.tgz> --out <dir> [--sha256 <hex>] [--force]');
	}

	assertNodeVersion();

	const archive = resolve(values.archive);
	if (!existsSync(archive)) {
		throw new Error(`Template archive does not exist: ${archive}`);
	}

	const finalOut = resolve(values.out);
	if (existsSync(finalOut) && readdirSync(finalOut).length > 0 && !values.force) {
		throw new Error(`${finalOut} is not empty; pass --force to replace it.`);
	}

	const work = `${finalOut}.unpacking-${process.pid}`;
	rmSync(work, { recursive: true, force: true });
	mkdirSync(work, { recursive: true });

	try {
		const { sha256, filesExtracted } = unpackTarGz(archive, work, { expectedSha256: values.sha256 });

		const markerPath = join(work, '.constructive', 'compose.json');
		const marker = existsSync(markerPath) ? (JSON.parse(readFileSync(markerPath, 'utf8')) as ComposeMarker) : undefined;

		rmSync(finalOut, { recursive: true, force: true });
		renameSync(work, finalOut);

		const totalMs = Math.round(performance.now() - started);
		log(`unpacked ${filesExtracted} files into ${finalOut} in ${(totalMs / 1000).toFixed(2)}s (sha256:${sha256.slice(0, 12)})`);
		process.stdout.write(
			`${JSON.stringify({ out: finalOut, archive, sha256, filesExtracted, marker, totalMs }, null, 2)}\n`,
		);
	} catch (error) {
		rmSync(work, { recursive: true, force: true });
		throw error;
	}
}

try {
	main();
} catch (error: unknown) {
	log(`unpack-template failed: ${error instanceof Error ? error.message : String(error)}`);
	process.exit(1);
}
