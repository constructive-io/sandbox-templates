// Pure parts of compose: manifest shapes, components.json, dependency pins,
// toolchain preflight, and safe pre-composed tarball helpers.

import { createHash } from 'node:crypto';
import { accessSync, chmodSync, constants, existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { delimiter, dirname, join, resolve, sep } from 'node:path';
import { gunzipSync } from 'node:zlib';

export const MIN_NODE_VERSION = [22, 19, 0] as const;

export type TemplateManifest = {
	name: string;
	framework: string;
	/** Directories copied in order; a later layer overwrites an earlier one. */
	layers: string[];
	gen?: { emitter: string };
	/** Whether shadcn components.json enables React Server Components (true for Next.js, false for Vite/TanStack). */
	rsc?: boolean;
	/** Path to the Tailwind v4 CSS entry file for shadcn components.json. Defaults to `src/app/globals.css`. */
	tailwindCss?: string;
	/** Static production build output directory relative to app root (e.g. `out` for Next.js, `dist` for Vite/TanStack). */
	outDir?: string;
	registry: Record<string, string>;
	blocks: string[];
};

/** Optional `layer.json` in a layer directory. */
export type LayerConfig = {
	/** Where the layer lands in the app, relative to its root. Default: the root. */
	target?: string;
};

/** `.constructive/compose.json`: the first five fields are the contract with db-tools and the desktop. */
export type ComposeMarker = {
	templateSha: string;
	registryUrl: string;
	/** Hash of the registry index: names and paths only, blind to code changes. Kept for older readers. */
	registryIndexHash: string;
	/** Hash of the installed items' content, transitively: the one to key snapshots by. */
	registryContentHash: string;
	blocks: string[];
	composedAt: string;
	template: string;
	framework: string;
	outDir?: string;
	shadcn: string;
	/** True when the app directory was packaged as a pre-composed template tarball. */
	precomposed?: boolean;
};

/** Manifest written beside a pre-composed template tarball (`<path>.meta.json`). */
export type TemplateArchiveMeta = {
	template: string;
	framework: string;
	outDir?: string;
	templateSha: string;
	registryUrl: string;
	registryIndexHash: string;
	registryContentHash: string;
	blocks: string[];
	shadcn: string;
	composedAt: string;
	sha256: string;
	sizeBytes: number;
};

const CVE_2026_143945_ADVISORY =
	'https://nodejs.org/en/blog/vulnerability/december-2026-json-parse-vulnerability';

export function parseNodeVersion(version: string): readonly [number, number, number] {
	const match = /^v?(\d+)\.(\d+)\.(\d+)/.exec(version.trim());
	if (!match) throw new Error(`Unable to parse Node.js version: ${version}`);
	return [Number(match[1]), Number(match[2]), Number(match[3])];
}

function isVulnerableCve2026143945(version: string): boolean {
	const clean = version.trim().replace(/^v/, '');
	const match = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?$/.exec(clean);
	if (!match) return false;

	const major = Number(match[1]);
	const minor = Number(match[2]);
	const patch = Number(match[3]);
	const prerelease = match[4];

	if (major === 26 && (minor < 15 || (minor === 15 && patch < 1))) {
		return true;
	}
	if (major === 27 && minor === 0 && patch === 0 && prerelease) {
		const alpha = /^alpha\.(\d+)\.(\d+)(?:\.(\d+))?$/.exec(prerelease);
		if (alpha) {
			const a0 = Number(alpha[1]);
			const a1 = Number(alpha[2]);
			const a2 = alpha[3] === undefined ? 0 : Number(alpha[3]);
			return a0 === 0 && (a1 < 3 || (a1 === 3 && a2 === 0));
		}
	}
	return false;
}

export function assertNodeVersion(
	version = process.versions.node,
	min: readonly [number, number, number] = MIN_NODE_VERSION,
): void {
	const [major, minor, patch] = parseNodeVersion(version);
	const [minMajor, minMinor, minPatch] = min;
	const ok =
		major > minMajor ||
		(major === minMajor && (minor > minMinor || (minor === minMinor && patch >= minPatch)));
	const clean = version.trim().replace(/^v/, '');
	if (!ok) {
		throw new Error(
			`Node.js >= ${minMajor}.${minMinor}.${minPatch} is required for --experimental-strip-types (found v${clean}). Upgrade Node.js (e.g. via mise, nvm, fnm, or https://nodejs.org).`,
		);
	}
	if (isVulnerableCve2026143945(version)) {
		throw new Error(
			`Node.js v${clean} is vulnerable to CVE-2026-143945 (V8 JSON.parse() memory corruption). Upgrade to Node.js >= 26.15.1 (or Node.js 22/24 LTS). Advisory: ${CVE_2026_143945_ADVISORY}`,
		);
	}
}

function isExecutableFile(candidate: string, platform: NodeJS.Platform): boolean {
	try {
		if (!statSync(candidate).isFile()) return false;
		if (platform !== 'win32') accessSync(candidate, constants.X_OK);
		return true;
	} catch {
		return false;
	}
}

export function findOnPath(
	command: string,
	envPath = process.env.PATH ?? '',
	platform: NodeJS.Platform = process.platform,
): string | null {
	const extensions = platform === 'win32' ? ['', '.cmd', '.exe', '.bat'] : [''];
	for (const dir of envPath.split(delimiter)) {
		if (!dir) continue;
		for (const ext of extensions) {
			const candidate = join(dir, `${command}${ext}`);
			if (existsSync(candidate) && isExecutableFile(candidate, platform)) return candidate;
		}
	}
	return null;
}

export function assertPnpm(envPath = process.env.PATH ?? '', purpose = 'compose the app template'): string {
	const found = findOnPath('pnpm', envPath);
	if (!found) {
		throw new Error(
			`pnpm is required to ${purpose}, but was not found on PATH. Install it with: corepack enable pnpm (or npm install -g pnpm)`,
		);
	}
	return found;
}

export type ToolchainCheckOptions = {
	nodeVersion?: string;
	envPath?: string;
	requirePnpm?: boolean;
	purpose?: string;
};

export function assertToolchain(options: ToolchainCheckOptions = {}): { pnpmPath: string | null } {
	assertNodeVersion(options.nodeVersion);
	if (options.requirePnpm === false) return { pnpmPath: null };
	return { pnpmPath: assertPnpm(options.envPath, options.purpose) };
}

export function componentsJson(registryUrl: string, options: { rsc?: boolean; tailwindCss?: string } = {}) {
	return {
		$schema: 'https://ui.shadcn.com/schema.json',
		style: 'base-nova',
		rsc: options.rsc ?? true,
		tsx: true,
		tailwind: {
			config: '',
			css: options.tailwindCss ?? 'src/app/globals.css',
			baseColor: 'neutral',
			cssVariables: true,
			prefix: '',
		},
		iconLibrary: 'lucide',
		aliases: {
			components: '@/components',
			utils: '@/lib/utils',
			ui: '@/components/ui',
			lib: '@/lib',
			hooks: '@/hooks',
		},
		registries: { '@constructive': registryUrl },
	};
}

/** `https://host/r/{name}.json` → `https://host/r/registry.json` */
export function registryIndexUrl(registryUrl: string): string {
	return registryUrl.replace('{name}', 'registry');
}

type PackageJson = Record<string, unknown> & {
	dependencies?: Record<string, string>;
	devDependencies?: Record<string, string>;
};

/**
 * The shadcn CLI rewrites a dependency to the range a block asks for (or to
 * the latest version). Put back every version the template pins, keep the
 * dependencies the blocks added.
 */
export function applyTemplatePins(current: PackageJson, template: PackageJson): PackageJson {
	const fields = ['dependencies', 'devDependencies'] as const;
	const next: PackageJson = { ...current };
	for (const field of fields) next[field] = { ...current[field] };
	for (const field of fields) {
		for (const [name, version] of Object.entries(template[field] ?? {})) {
			for (const other of fields) if (other !== field && !template[other]?.[name]) delete next[other]?.[name];
			(next[field] as Record<string, string>)[name] = version;
		}
	}
	for (const field of fields) {
		next[field] = Object.fromEntries(Object.entries(next[field] ?? {}).sort(([a], [b]) => a.localeCompare(b)));
	}
	return next;
}

const NAMESPACE = '@constructive/';
const FETCH_CONCURRENCY = 4;

/**
 * A hash of what the blocks install: the item JSON (file contents included) of
 * every block and, transitively, every `@constructive` item it depends on,
 * sorted by name. A code change in any of them changes the hash; the registry
 * index alone lists only names and paths, so it can't see one. Dependencies
 * from other registries can't be fetched here and enter the hash by name.
 */
export async function registryContentHash(
	blocks: readonly string[],
	fetchItem: (name: string) => Promise<string>,
): Promise<{ hash: string; items: string[] }> {
	const contents = new Map<string, string>();
	const external = new Set<string>();
	const scheduled = new Set(blocks);
	let pending = [...scheduled];
	while (pending.length) {
		// A few at a time: small static servers drop connections under a burst.
		const fetched: Array<readonly [string, string]> = [];
		for (let start = 0; start < pending.length; start += FETCH_CONCURRENCY) {
			const batch = pending.slice(start, start + FETCH_CONCURRENCY);
			fetched.push(...(await Promise.all(batch.map(async (name) => [name, await fetchItem(name)] as const))));
		}
		pending = [];
		for (const [name, raw] of fetched) {
			contents.set(name, raw);
			const dependencies = (JSON.parse(raw) as { registryDependencies?: string[] }).registryDependencies ?? [];
			for (const dependency of dependencies) {
				const item = dependency.slice(NAMESPACE.length);
				if (!dependency.startsWith(NAMESPACE)) external.add(dependency);
				else if (!scheduled.has(item)) {
					scheduled.add(item);
					pending.push(item);
				}
			}
		}
	}
	const hash = createHash('sha256');
	const items = [...contents.keys()].sort();
	for (const name of items) hash.update(`${name}\0${contents.get(name)}\0`);
	for (const name of [...external].sort()) hash.update(`external:${name}\0`);
	return { hash: hash.digest('hex'), items };
}

/** Derives `<path>.meta.json` from `<path.tgz>` (or `<path.tar.gz>`). */
export function metaPathForArchive(archivePath: string): string {
	return `${archivePath.replace(/(?:\.tar\.gz|\.tgz)$/i, '')}.meta.json`;
}

export type TarEntry = {
	path: string;
	type: 'file' | 'directory';
	mode: number;
	content: Buffer;
};

/**
 * Validates that a tar entry path is strictly relative and stays inside `destDir`.
 * Rejects absolute paths, Windows drive letters, NUL bytes, and any `..` traversal
 * (with either forward or back slashes).
 */
export function validateTarEntryPath(entryPath: string, destDir: string, options: { allowRoot?: boolean } = {}): string {
	if (!entryPath || entryPath.includes('\0')) {
		throw new Error(`Unsafe tar entry path (empty or contains NUL): ${JSON.stringify(entryPath)}`);
	}
	if (/^[A-Za-z]:/.test(entryPath) || entryPath.startsWith('/') || entryPath.startsWith('\\')) {
		throw new Error(`Unsafe tar entry path (absolute path not allowed): ${entryPath}`);
	}
	const posix = entryPath.replace(/\\/g, '/');
	const rawSegments = posix.split('/');
	const cleanSegments: string[] = [];
	for (const segment of rawSegments) {
		if (segment === '..') {
			throw new Error(`Unsafe tar entry path (path traversal not allowed): ${entryPath}`);
		}
		if (segment === '' || segment === '.') continue;
		cleanSegments.push(segment);
	}
	if (cleanSegments.length === 0) {
		if (options.allowRoot) return '.';
		throw new Error(`Unsafe tar entry path (resolves to archive root): ${entryPath}`);
	}
	const normalized = cleanSegments.join('/');
	const destRoot = resolve(destDir);
	const resolvedTarget = resolve(destRoot, normalized);
	if (resolvedTarget !== destRoot && !resolvedTarget.startsWith(`${destRoot}${sep}`)) {
		throw new Error(`Unsafe tar entry path (escapes destination directory): ${entryPath}`);
	}
	if (resolvedTarget === destRoot && !options.allowRoot) {
		throw new Error(`Unsafe tar entry path (resolves to destination root): ${entryPath}`);
	}
	return normalized;
}

const TAR_BLOCK_SIZE = 512;

function isZeroBlock(buffer: Buffer, offset: number): boolean {
	for (let i = 0; i < TAR_BLOCK_SIZE; i++) {
		if (buffer[offset + i] !== 0) return false;
	}
	return true;
}

function readTarString(buffer: Buffer, start: number, length: number): string {
	const slice = buffer.subarray(start, start + length);
	const nul = slice.indexOf(0);
	return (nul === -1 ? slice : slice.subarray(0, nul)).toString('utf8');
}

function readTarNumber(buffer: Buffer, start: number, length: number): number {
	const first = buffer[start];
	// GNU base-256 numeric encoding (high bit set).
	if ((first & 0x80) !== 0) {
		let value = first & 0x7f;
		for (let i = 1; i < length; i++) value = value * 256 + buffer[start + i];
		return value;
	}
	const raw = readTarString(buffer, start, length).trim();
	if (!raw) return 0;
	const parsed = Number.parseInt(raw, 8);
	if (!Number.isFinite(parsed) || parsed < 0) {
		throw new Error(`Corrupt tar header numeric field: ${JSON.stringify(raw)}`);
	}
	return parsed;
}

function parsePaxRecords(payload: Buffer): Record<string, string> {
	const records: Record<string, string> = {};
	let offset = 0;
	while (offset < payload.length) {
		const space = payload.indexOf(0x20, offset);
		if (space === -1) break;
		const length = Number.parseInt(payload.subarray(offset, space).toString('ascii'), 10);
		if (!Number.isFinite(length) || length <= 0 || offset + length > payload.length) {
			throw new Error('Corrupt PAX extended header in tar archive.');
		}
		const record = payload.subarray(space + 1, offset + length - 1).toString('utf8');
		const eq = record.indexOf('=');
		if (eq !== -1) records[record.slice(0, eq)] = record.slice(eq + 1);
		offset += length;
	}
	return records;
}

/**
 * Parses and validates every entry in an uncompressed tar buffer against `destDir`.
 * Rejects path traversal, absolute paths, symlinks, hardlinks, and special device files.
 */
export function parseTarBuffer(tarBuffer: Buffer, destDir: string): TarEntry[] {
	const entries: TarEntry[] = [];
	let offset = 0;
	let paxGlobal: Record<string, string> = {};
	let paxNext: Record<string, string> | null = null;
	let gnuLongName: string | null = null;

	while (offset + TAR_BLOCK_SIZE <= tarBuffer.length) {
		if (isZeroBlock(tarBuffer, offset)) break;

		const header = tarBuffer.subarray(offset, offset + TAR_BLOCK_SIZE);
		const rawName = readTarString(header, 0, 100);
		const mode = readTarNumber(header, 100, 8);
		let size = readTarNumber(header, 124, 12);
		const typeByte = header[156];
		const typeflag = typeByte === 0 ? '0' : String.fromCharCode(typeByte);
		const magic = readTarString(header, 257, 6);
		const prefix = magic.startsWith('ustar') ? readTarString(header, 345, 155) : '';

		const pax = paxNext ? { ...paxGlobal, ...paxNext } : paxGlobal;
		if (pax.size !== undefined) {
			const paxSize = Number.parseInt(pax.size, 10);
			if (!Number.isFinite(paxSize) || paxSize < 0) throw new Error(`Invalid PAX size: ${pax.size}`);
			size = paxSize;
		}

		const dataStart = offset + TAR_BLOCK_SIZE;
		const dataEnd = dataStart + size;
		if (dataEnd > tarBuffer.length) {
			throw new Error(`Truncated tar archive while reading entry "${rawName}".`);
		}
		const payload = tarBuffer.subarray(dataStart, dataEnd);
		const paddedSize = Math.ceil(size / TAR_BLOCK_SIZE) * TAR_BLOCK_SIZE;
		offset = dataStart + paddedSize;

		if (typeflag === 'x') {
			paxNext = parsePaxRecords(payload);
			continue;
		}
		if (typeflag === 'g') {
			paxGlobal = { ...paxGlobal, ...parsePaxRecords(payload) };
			continue;
		}
		if (typeflag === 'L') {
			gnuLongName = payload.toString('utf8').replace(/\0+$/, '');
			continue;
		}
		if (typeflag === 'K') {
			// GNU LongLink for a link entry; the following entry itself will be rejected below.
			continue;
		}

		const fullName = pax.path ?? gnuLongName ?? (prefix ? `${prefix}/${rawName}` : rawName);
		paxNext = null;
		gnuLongName = null;

		if (typeflag === '5') {
			const clean = validateTarEntryPath(fullName, destDir, { allowRoot: true });
			if (clean !== '.') {
				entries.push({ path: clean, type: 'directory', mode: (mode & 0o777) || 0o755, content: Buffer.alloc(0) });
			}
			continue;
		}
		if (typeflag === '0') {
			const clean = validateTarEntryPath(fullName, destDir, { allowRoot: false });
			entries.push({ path: clean, type: 'file', mode: (mode & 0o777) || 0o644, content: payload });
			continue;
		}

		const kind =
			typeflag === '1'
				? 'hardlink'
				: typeflag === '2'
					? 'symlink'
					: typeflag === '3' || typeflag === '4'
						? 'device'
						: typeflag === '6'
							? 'fifo'
							: `type "${typeflag}"`;
		throw new Error(`Unsafe tar entry "${fullName}": ${kind} entries are not allowed in template archives.`);
	}

	return entries;
}

export type UnpackOptions = {
	/** Optional expected lowercase hex SHA-256 digest of the `.tgz` archive. */
	expectedSha256?: string;
};

/**
 * Safely extracts a `.tgz` template archive into `destDir`.
 * Validates every entry (and optional SHA-256) before writing any file to disk.
 */
export function unpackTarGz(
	archivePath: string,
	destDir: string,
	options: UnpackOptions = {},
): { sha256: string; filesExtracted: number } {
	const compressed = readFileSync(archivePath);
	const sha256 = createHash('sha256').update(compressed).digest('hex');
	if (options.expectedSha256 && sha256 !== options.expectedSha256.toLowerCase()) {
		throw new Error(
			`Archive SHA-256 mismatch for ${archivePath}: expected ${options.expectedSha256.toLowerCase()}, got ${sha256}.`,
		);
	}
	const tarBuffer = gunzipSync(compressed);
	const entries = parseTarBuffer(tarBuffer, destDir);

	mkdirSync(destDir, { recursive: true });
	let filesExtracted = 0;
	for (const entry of entries) {
		const target = join(destDir, entry.path);
		if (entry.type === 'directory') {
			mkdirSync(target, { recursive: true });
		} else {
			mkdirSync(dirname(target), { recursive: true });
			writeFileSync(target, entry.content);
			// Mask off special bits and ensure owner read/write so extracted files stay usable.
			chmodSync(target, (entry.mode & 0o777) | 0o600);
			filesExtracted++;
		}
	}
	return { sha256, filesExtracted };
}
