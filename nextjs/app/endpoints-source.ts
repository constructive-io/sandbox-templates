import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';

import type { EndpointContext, EndpointTarget } from './src/graphql/sdk/endpoint-registry.ts';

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
const PATH_CHARACTERS = ['/', '\\', '\0'];

const PROJECT_LINK_HELP = "Link the project in Constructive Desktop, or bind the directory with 'cnc db use'.";

type JsonObject = Record<string, unknown>;
type CacheFile = EndpointsData & { metadata: { databaseId: string; network: string } };

const isObject = (value: unknown): value is JsonObject => !!value && typeof value === 'object' && !Array.isArray(value);

/** The base directory appstash resolves. An empty override names no store, so it is an error rather than a fallback. */
function stashBaseDir(): string {
	const dir = process.env.CONSTRUCTIVE_STASH_DIR;
	if (dir === '') {
		throw new Error(
			'CONSTRUCTIVE_STASH_DIR is set but empty, so it names no directory. Set it to a directory, or unset it to use the store under the home directory.',
		);
	}
	return dir || process.env.APPSTASH_BASE_DIR || homedir();
}

const storePath = (...parts: string[]) => path.join(stashBaseDir(), '.constructive', 'config', ...parts);

function readObject(file: string, reason: string, shape = 'a JSON object'): JsonObject {
	let parsed: unknown;
	try {
		parsed = JSON.parse(readFileSync(file, 'utf8'));
	} catch (err) {
		throw new Error(`${file} is not valid JSON, so ${reason}: ${(err as Error).message}`);
	}
	if (!isObject(parsed)) throw new Error(`${file} is not ${shape}, so ${reason}.`);
	return parsed;
}

// A context name becomes a file name, so these characters would reach outside the contexts directory.
function assertContextName(name: string, source: string): void {
	if (name !== '' && name !== '.' && name !== '..' && !PATH_CHARACTERS.some((character) => name.includes(character))) return;
	throw new Error(
		`${source} is ${JSON.stringify(name)}, which is not a valid context name: a context name becomes a file name, so it must not be empty, "." or "..", and must not contain "/", "\\" or NUL.`,
	);
}

/** The project id from the nearest project file above the app directory. */
function readProjectId(appDir: string): string | null {
	let directory = path.resolve(appDir);
	for (;;) {
		const file = path.join(directory, '.constructive', 'project.json');
		if (existsSync(file)) {
			const project = readObject(file, 'the app cannot read its project id');
			const id = project.id;
			if (typeof id !== 'string' || !id.trim()) {
				throw new Error(`${file} has no project id string in its id field, so the app cannot resolve its database. ${PROJECT_LINK_HELP}`);
			}
			return id;
		}
		const parent = path.dirname(directory);
		if (parent === directory) return null;
		directory = parent;
	}
}

function requestedNetwork(): string | null {
	const requested = process.env.CONSTRUCTIVE_NETWORK;
	if (requested === undefined) return null;
	assertContextName(requested, 'CONSTRUCTIVE_NETWORK');
	return requested;
}

/** The selected network: `CONSTRUCTIVE_NETWORK` first, then the store's active context. Never an inferred one. */
function selectedNetwork(): string | null {
	const requested = requestedNetwork();
	if (requested !== null) return requested;
	const file = storePath('settings.json');
	if (!existsSync(file)) return null;
	const current = readObject(file, 'the active network context cannot be read').currentContext;
	if (current === undefined) return null;
	if (typeof current !== 'string') {
		throw new Error(`${file} has a currentContext value that is not a string, so the active network context cannot be read.`);
	}
	assertContextName(current, `The active context in ${file}`);
	return current;
}

/** The project store, keyed by project id. A missing file is different from a missing entry: each needs its own fix. */
function readProjects(projectId: string): JsonObject {
	const file = storePath('projects.json');
	if (!existsSync(file)) {
		throw new Error(`No project store at ${file}, so project ${projectId} cannot resolve its database. ${PROJECT_LINK_HELP}`);
	}
	return readObject(file, 'the project store cannot be read', 'a JSON object keyed by project id');
}

const projectStoreError = (projectId: string, file: string, problem: string) =>
	new Error(`The entry for project ${projectId} in ${file} is not valid: ${problem}. Link the project again in Constructive Desktop.`);

/** The database the project uses on exactly the selected network. The object key wins over the entry's own id. */
function projectDatabase(projects: JsonObject, projectId: string, network: string): string {
	const file = storePath('projects.json');
	const entry = projects[projectId];
	if (entry === undefined) {
		throw new Error(`No entry for project ${projectId} in ${file}, so the build cannot resolve its database. ${PROJECT_LINK_HELP}`);
	}
	if (!isObject(entry)) throw projectStoreError(projectId, file, 'the entry is not an object');
	if (!Array.isArray(entry.apis)) throw projectStoreError(projectId, file, 'apis is not a list');
	const api = entry.apis.find((item): item is JsonObject => isObject(item) && item.network === network);
	if (!api) {
		const shown = typeof entry.name === 'string' && entry.name ? `${entry.name} (${projectId})` : projectId;
		throw new Error(
			`Project ${shown} has no apis entry for network ${network} in ${file}. Link the project on that network in Constructive Desktop, or select the network it uses.`,
		);
	}
	if (typeof api.app !== 'string' || !api.app.trim()) {
		throw projectStoreError(projectId, file, 'the matching apis entry has no database id string in its app field');
	}
	return api.app;
}

function readContext(network: string): JsonObject | null {
	const file = storePath('contexts', `${network}.json`);
	if (!existsSync(file)) return null;
	return readObject(file, `the ${network} network context cannot be read`);
}

function missingTargets(targets: Record<string, unknown>): string[] {
	return TARGET_NAMES.filter((name) => {
		const target = targets[name];
		return !isObject(target) || typeof target.endpoint !== 'string' || !target.endpoint;
	});
}

/** The app's endpoints as the target map `defineEndpoints` reads. */
function contextOf(app: JsonObject, network: string): EndpointsData {
	const targets: Record<string, EndpointTarget> = {};
	const endpoints = Array.isArray(app.endpoints) ? app.endpoints : [];
	for (const endpoint of endpoints) {
		if (!isObject(endpoint) || typeof endpoint.name !== 'string' || typeof endpoint.url !== 'string' || !endpoint.url) continue;
		targets[endpoint.name] = {
			endpoint: endpoint.url,
			...(typeof endpoint.kind === 'string' ? { kind: endpoint.kind } : {}),
			...(Array.isArray(endpoint.tags) ? { tags: endpoint.tags as string[] } : {}),
		};
	}
	const missing = missingTargets(targets);
	if (missing.length) throw new Error(`The app ${app.name} in the ${network} network context has no ${missing.join(', ')} endpoint.`);
	return { name: network, endpoint: targets.app.endpoint, targets: targets as EndpointsData['targets'] };
}

/** A pre-supplied cache is usable only when its metadata names the database and network it was written for. */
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
	const missing = missingTargets(parsed.targets);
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

function cacheData(cached: CacheFile): EndpointsData {
	return { name: cached.name, endpoint: cached.endpoint, targets: cached.targets };
}

/** A cache with binding metadata is the exported CI input when no project store exists. */
function cacheWithoutStore(cachePath: string): BuildEndpoints | null {
	const cached = readCache(cachePath);
	if (!cached) return null;
	const requested = requestedNetwork();
	if (requested !== null && requested !== cached.metadata.network) {
		throw new Error(
			`The endpoints cache at ${cachePath} is for network ${cached.metadata.network}, but CONSTRUCTIVE_NETWORK selects ${requested}. Export a cache for ${requested}, or unset CONSTRUCTIVE_NETWORK.`,
		);
	}
	return { network: cached.metadata.network, data: cacheData(cached), cachePath };
}

/**
 * Resolve folder project id → projects.json api entry for the selected network → network context app endpoints.
 * Never fall back to another network or app. Write store-resolved endpoints atomically to the build cache; when the
 * context is absent, accept that cache only for the same database and network. When projects.json is absent, an
 * exported cache with binding metadata is the CI input. No endpoint is stored in project sources.
 */
export function resolveBuildEndpoints(appDir = process.cwd()): BuildEndpoints {
	const cachePath = path.join(appDir, CACHE_FILE);
	// An empty CONSTRUCTIVE_STASH_DIR is an error even when a cache could answer, as in the session layer.
	stashBaseDir();
	if (!existsSync(storePath('projects.json'))) {
		const cached = cacheWithoutStore(cachePath);
		if (cached) return cached;
	}
	const projectId = readProjectId(appDir);
	if (!projectId) {
		throw new Error(`No project id for the app at ${path.resolve(appDir)}: no .constructive/project.json above it names id, so the build cannot resolve its database. ${PROJECT_LINK_HELP}`);
	}
	const projects = readProjects(projectId);
	const network = selectedNetwork();
	if (!network) {
		throw new Error(
			`No network is selected for project ${projectId}: CONSTRUCTIVE_NETWORK is unset and ${storePath('settings.json')} names no active context. Set CONSTRUCTIVE_NETWORK, or run 'cnc context use <network>'.`,
		);
	}
	const databaseId = projectDatabase(projects, projectId, network);
	const context = readContext(network);
	if (context) {
		const apps = Array.isArray(context.apps) ? context.apps : [];
		const app = apps.find((item): item is JsonObject => isObject(item) && item.id === databaseId);
		if (!app) {
			throw new Error(
				`No app with database id ${databaseId} in the ${network} network context, so the build cannot read its endpoints. Link the database in Constructive Desktop so its app entry is added to the context.`,
			);
		}
		const data = contextOf(app, network);
		mkdirSync(path.dirname(cachePath), { recursive: true });
		const temporary = `${cachePath}.${process.pid}.tmp`;
		writeFileSync(temporary, `${JSON.stringify({ ...data, metadata: { databaseId, network } }, null, 2)}\n`);
		renameSync(temporary, cachePath);
		return { network, data, cachePath };
	}

	const cached = readCache(cachePath);
	if (cached && cached.metadata.databaseId === databaseId && cached.metadata.network === network) {
		return { network, data: cacheData(cached), cachePath };
	}

	throw new Error(
		`No endpoints for database ${databaseId} on network ${network}. Link the database in Constructive Desktop, or run \`cnc context export --out ${ENDPOINTS_CACHE_FILE}\`.`,
	);
}
