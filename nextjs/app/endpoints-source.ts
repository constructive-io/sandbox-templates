import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';

import type { EndpointContext } from '@constructive-io/graphql-codegen/endpoint-registry';

export type EndpointsData = EndpointContext<'auth' | 'app'>;

export type BuildEndpoints = {
	/** The network context the app entry came from. */
	network: string;
	data: EndpointsData;
	/** Build output the app imports as `@constructive/endpoints-data`. */
	cachePath: string;
};

/** The build output the app imports, relative to the app directory. Turbopack resolves aliases from the project root. */
export const ENDPOINTS_CACHE_FILE = 'node_modules/.cache/constructive/endpoints.json';

const CACHE_FILE = path.join(...ENDPOINTS_CACHE_FILE.split('/'));
const TARGET_NAMES = ['app', 'auth', 'admin', 'storage'] as const;

type StoredEndpoint = { name?: unknown; url?: unknown; kind?: unknown; tags?: unknown };
type StoredApp = { id?: unknown; name?: unknown; endpoints?: unknown };
type StoredContext = { endpoint?: unknown; apps?: unknown };
type ProjectFile = { id: string; file: string };
type ProjectLink = { databaseId: string };

/** What a cache file records about the binding it was written for, so a later build can refuse a stale one. */
type CacheMetadata = { databaseId: string; network: string };
type CacheFile = EndpointsData & { metadata: CacheMetadata };

const isObject = (value: unknown): value is Record<string, unknown> =>
	!!value && typeof value === 'object' && !Array.isArray(value);

/**
 * The base directory appstash resolves: `CONSTRUCTIVE_STASH_DIR`, then `APPSTASH_BASE_DIR`, then the home directory.
 * An empty `CONSTRUCTIVE_STASH_DIR` is an error, as in the session layer: treating it as unset would open a different
 * store than the one the caller named.
 */
function stashBaseDir(): string {
	const dir = process.env.CONSTRUCTIVE_STASH_DIR;
	if (dir === '') {
		throw new Error(
			'CONSTRUCTIVE_STASH_DIR is set but empty, so it names no directory. Set it to a directory, or unset it to use the store under the home directory.',
		);
	}
	return dir || process.env.APPSTASH_BASE_DIR || homedir();
}

/** The shared store directory: appstash's layout, mirrored here so the build reads the same files the desktop and the CLI write. */
function configDir(): string {
	return path.join(stashBaseDir(), '.constructive', 'config');
}

function contextsDir(): string {
	return path.join(configDir(), 'contexts');
}

function projectsFile(): string {
	return path.join(configDir(), 'projects.json');
}

function settingsFile(): string {
	return path.join(configDir(), 'settings.json');
}

// A context name becomes a file name, so these characters would reach outside the contexts directory.
const PATH_CHARACTERS = ['/', '\\', '\0'];

function assertContextName(name: string, source: string): void {
	if (name !== '' && name !== '.' && name !== '..' && !PATH_CHARACTERS.some((character) => name.includes(character))) return;
	throw new Error(
		`${source} is ${JSON.stringify(name)}, which is not a valid context name: a context name becomes a file name, so it must not be empty, "." or "..", and must not contain "/", "\\" or NUL.`,
	);
}

/** The project file above the app directory: `packages/app` is two levels under its project root. */
function readProject(appDir: string): ProjectFile | null {
	let directory = path.resolve(appDir);
	for (;;) {
		const file = path.join(directory, '.constructive', 'project.json');
		if (existsSync(file)) {
			let parsed: unknown;
			try {
				parsed = JSON.parse(readFileSync(file, 'utf8'));
			} catch (err) {
				throw new Error(`${file} is not valid JSON, so the app cannot read its project id: ${(err as Error).message}`);
			}
			if (!isObject(parsed)) throw new Error(`${file} is not a JSON object, so the app cannot read its project id.`);
			if (typeof parsed.id !== 'string' || !parsed.id.trim()) {
				throw new Error(
					`${file} has no project id string in its id field, so the app cannot resolve its database. Link the project in Constructive Desktop, or bind the directory with 'cnc db use'.`,
				);
			}
			return { id: parsed.id, file };
		}
		const parent = path.dirname(directory);
		if (parent === directory) return null;
		directory = parent;
	}
}

function readSettings(): Record<string, unknown> {
	const file = settingsFile();
	if (!existsSync(file)) return {};
	let parsed: unknown;
	try {
		parsed = JSON.parse(readFileSync(file, 'utf8'));
	} catch (err) {
		throw new Error(`${file} is not valid JSON, so the active network context cannot be read: ${(err as Error).message}`);
	}
	if (!isObject(parsed)) throw new Error(`${file} is not a JSON object, so the active network context cannot be read.`);
	return parsed;
}

/** The selected network: `CONSTRUCTIVE_NETWORK` first, then the store's active context. Never an inferred one. */
function selectedNetwork(): string | null {
	const requested = process.env.CONSTRUCTIVE_NETWORK;
	if (requested !== undefined) {
		assertContextName(requested, 'CONSTRUCTIVE_NETWORK');
		return requested;
	}
	const current = readSettings().currentContext;
	if (current === undefined) return null;
	if (typeof current !== 'string') {
		throw new Error(`${settingsFile()} has a currentContext value that is not a string, so the active network context cannot be read.`);
	}
	assertContextName(current, `The active context in ${settingsFile()}`);
	return current;
}

/** The project store, keyed by project id. A missing file is different from a missing entry: each needs its own fix. */
function readProjects(projectId: string): Record<string, unknown> {
	const file = projectsFile();
	if (!existsSync(file)) {
		throw new Error(
			`No project store at ${file}, so project ${projectId} cannot resolve its database. Link the project in Constructive Desktop, or bind the directory with 'cnc db use'.`,
		);
	}
	let parsed: unknown;
	try {
		parsed = JSON.parse(readFileSync(file, 'utf8'));
	} catch (err) {
		throw new Error(`${file} is not valid JSON, so the project store cannot be read: ${(err as Error).message}`);
	}
	if (!isObject(parsed)) throw new Error(`${file} is not a JSON object keyed by project id, so the project store cannot be read.`);
	return parsed;
}

function projectStoreError(projectId: string, file: string, problem: string): Error {
	return new Error(`The entry for project ${projectId} in ${file} is not valid: ${problem}. Link the project again in Constructive Desktop.`);
}

/**
 * The database the project uses on the selected network. The object key is the project id even when the entry's
 * own id disagrees, and no other network or sole entry is ever a substitute for an exact network match.
 */
function projectLink(projects: Record<string, unknown>, projectId: string, network: string): ProjectLink {
	const file = projectsFile();
	const entry = Object.hasOwn(projects, projectId) ? projects[projectId] : undefined;
	if (entry === undefined) {
		throw new Error(
			`No entry for project ${projectId} in ${file}, so the build cannot resolve its database. Link the project in Constructive Desktop, or bind the directory with 'cnc db use'.`,
		);
	}
	if (!isObject(entry)) throw projectStoreError(projectId, file, 'the entry is not an object');
	if (!Array.isArray(entry.apis)) throw projectStoreError(projectId, file, 'apis is not a list');
	const api = entry.apis.find((item) => isObject(item) && item.network === network) as Record<string, unknown> | undefined;
	const projectName = typeof entry.name === 'string' && entry.name ? entry.name : undefined;
	if (!api) {
		const shown = projectName ? `${projectName} (${projectId})` : projectId;
		throw new Error(
			`Project ${shown} has no apis entry for network ${network} in ${file}. Link the project on that network in Constructive Desktop, or select the network it uses.`,
		);
	}
	if (typeof api.app !== 'string' || !api.app.trim()) throw projectStoreError(projectId, file, 'the matching apis entry has no database id string in its app field');
	return { databaseId: api.app };
}

function readContext(network: string): StoredContext | null {
	const file = path.join(contextsDir(), `${network}.json`);
	try {
		const parsed: unknown = JSON.parse(readFileSync(file, 'utf8'));
		return isObject(parsed) ? parsed : null;
	} catch {
		return null;
	}
}

/** Why the stored app entry cannot be used, or null when it can. */
function appShapeError(app: unknown): string | null {
	if (!isObject(app)) return 'the entry is not an object';
	if (typeof app.id !== 'string' || !app.id) return 'id is not a string';
	if (typeof app.name !== 'string' || !app.name) return 'name is not a string';
	if (!Array.isArray(app.endpoints) || app.endpoints.length === 0) return 'endpoints is not a non-empty list';
	for (const endpoint of app.endpoints as StoredEndpoint[]) {
		if (!isObject(endpoint)) return 'an endpoint is not an object';
		if (typeof endpoint.name !== 'string' || !endpoint.name) return 'an endpoint has no name';
		if (typeof endpoint.url !== 'string' || !endpoint.url) return `endpoints.${endpoint.name}.url is not a string`;
		if (endpoint.kind !== undefined && typeof endpoint.kind !== 'string') return `endpoints.${endpoint.name}.kind is not a string`;
		if (endpoint.tags !== undefined && (!Array.isArray(endpoint.tags) || endpoint.tags.some((tag) => typeof tag !== 'string'))) {
			return `endpoints.${endpoint.name}.tags is not a list of strings`;
		}
	}
	return null;
}

/** The app entry the project link names, by immutable database id. Never by count. */
function appOf(context: StoredContext, databaseId: string): StoredApp | null {
	const apps = (Array.isArray(context.apps) ? context.apps : []) as unknown[];
	const found = apps.find((app) => isObject(app) && app.id === databaseId);
	return found ? (found as StoredApp) : null;
}

/** A build without a project id has no database link to read, and no cache can be checked against it. */
function noProjectError(appDir: string): Error {
	return new Error(
		`No project id for the app at ${path.resolve(appDir)}: no .constructive/project.json above it names id, so the build cannot resolve its database. Link the project in Constructive Desktop, or bind the directory with 'cnc db use'.`,
	);
}

function noNetworkError(projectId: string): Error {
	return new Error(
		`No network is selected for project ${projectId}: CONSTRUCTIVE_NETWORK is unset and ${settingsFile()} names no active context. Set CONSTRUCTIVE_NETWORK, or run 'cnc context use <network>'.`,
	);
}

/** The store holds a network context, but none of its apps is the linked database. */
function noAppError(databaseId: string, network: string): Error {
	return new Error(
		`No app with database id ${databaseId} in the ${network} network context, so the build cannot read its endpoints. Link the database in Constructive Desktop so its app entry is added to the context.`,
	);
}

/** The app's endpoints as the context the app imports: the target map `defineEndpoints` reads. */
function contextOf(app: StoredApp, network: string): EndpointsData {
	const targets: Record<string, { endpoint: string; kind?: string; tags?: string[] }> = {};
	for (const endpoint of app.endpoints as StoredEndpoint[]) {
		targets[endpoint.name as string] = {
			endpoint: endpoint.url as string,
			...(typeof endpoint.kind === 'string' ? { kind: endpoint.kind } : {}),
			...(Array.isArray(endpoint.tags) ? { tags: endpoint.tags as string[] } : {}),
		};
	}
	const missing = TARGET_NAMES.filter((name) => !targets[name]?.endpoint);
	if (missing.length) throw new Error(`The app ${app.name} in the ${network} network context has no ${missing.join(', ')} endpoint.`);
	return { name: network, endpoint: targets.app.endpoint, targets: targets as EndpointsData['targets'] };
}

/**
 * The pre-supplied cache file, when a build has no store entry to read. A file without the metadata that names the
 * binding it was written for is not usable: it cannot be checked against the current project.
 */
function readCache(cachePath: string): CacheFile | null {
	if (!existsSync(cachePath)) return null;
	let parsed: unknown;
	try {
		parsed = JSON.parse(readFileSync(cachePath, 'utf8'));
	} catch (err) {
		throw new Error(`${cachePath} is not valid JSON: ${(err as Error).message}`);
	}
	if (!isObject(parsed) || typeof parsed.name !== 'string' || typeof parsed.endpoint !== 'string' || !isObject(parsed.targets)) {
		throw new Error(`${cachePath} is not an endpoints context: it needs a name, an endpoint and targets.`);
	}
	const missing = TARGET_NAMES.filter((name) => {
		const target = (parsed.targets as Record<string, unknown>)[name];
		return !isObject(target) || typeof target.endpoint !== 'string' || !target.endpoint;
	});
	if (missing.length) throw new Error(`${cachePath} has no ${missing.join(', ')} endpoint.`);
	const metadata = parsed.metadata;
	if (!isObject(metadata) || typeof metadata.databaseId !== 'string' || typeof metadata.network !== 'string') return null;
	return {
		name: parsed.name,
		endpoint: parsed.endpoint,
		targets: parsed.targets as EndpointsData['targets'],
		metadata: { databaseId: metadata.databaseId, network: metadata.network },
	};
}

/**
 * The endpoints a build of the app imports. The project file names only the project id; the shared project store
 * links that id to a database on the selected network, and the network context holds the app's endpoint records.
 * `CONSTRUCTIVE_NETWORK` selects the network, with the store's active context as the default. The resolved data is
 * written to build output under `node_modules/.cache`, which is all the app bundles. A build with no exact project,
 * network, or app entry stops: it never falls back to another network or app. With no network context entry, a cache
 * file supplied ahead of the build (`cnc context export --out …`) is used only when it records the same database and
 * network as this build. No endpoint is ever stored in the project sources.
 */
export function resolveBuildEndpoints(appDir = process.cwd()): BuildEndpoints {
	const cachePath = path.join(appDir, CACHE_FILE);
	const project = readProject(appDir);
	// An empty CONSTRUCTIVE_STASH_DIR is an error even when a cache could answer, as in the session layer.
	stashBaseDir();
	if (!project) throw noProjectError(appDir);
	const projects = readProjects(project.id);
	const network = selectedNetwork();
	if (!network) throw noNetworkError(project.id);
	const link = projectLink(projects, project.id, network);
	const stored = readContext(network);
	if (stored) {
		const app = appOf(stored, link.databaseId);
		if (!app) throw noAppError(link.databaseId, network);
		const invalid = appShapeError(app);
		if (invalid) throw new Error(`The app entry in the ${network} network context is not valid: ${invalid}.`);
		const data = contextOf(app, network);
		const metadata: CacheMetadata = { databaseId: app.id as string, network };
		mkdirSync(path.dirname(cachePath), { recursive: true });
		const temporary = `${cachePath}.${process.pid}.tmp`;
		writeFileSync(temporary, `${JSON.stringify({ ...data, metadata }, null, 2)}\n`);
		renameSync(temporary, cachePath);
		return { network, data, cachePath };
	}

	const cached = readCache(cachePath);
	if (cached && cached.metadata.databaseId === link.databaseId && cached.metadata.network === network) {
		const data: EndpointsData = { name: cached.name, endpoint: cached.endpoint, targets: cached.targets };
		return { network: cached.metadata.network, data, cachePath };
	}

	throw new Error(
		`No endpoints for database ${link.databaseId} on network ${network}. Link the database in Constructive Desktop, or run \`cnc context export --out ${ENDPOINTS_CACHE_FILE}\`.`,
	);
}
