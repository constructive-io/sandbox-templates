import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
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
type ProjectBinding = { backend?: string; database?: { id?: string; name?: string } };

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

/**
 * The shared stash of the network contexts: appstash's layout, mirrored here so the build reads the same files the
 * desktop and the CLI write. The tool directory under the base is `.constructive`.
 */
function contextsDir(): string {
	return path.join(stashBaseDir(), '.constructive', 'config', 'contexts');
}

// A context name becomes a file name, so these characters would reach outside the contexts directory.
const PATH_CHARACTERS = ['/', '\\', '\0'];

/** The rule appstash's `assertContextName` applies, so an operator value cannot name a path. */
function assertContextName(name: string): void {
	if (name !== '' && name !== '.' && name !== '..' && !PATH_CHARACTERS.some((character) => name.includes(character))) return;
	throw new Error(
		`CONSTRUCTIVE_NETWORK is ${JSON.stringify(name)}, which is not a valid context name: a context name becomes a file name, so it must not be empty, "." or "..", and must not contain "/", "\\" or NUL.`,
	);
}

/** The project binding above the app directory: `packages/app` is two levels under its project root. */
function readProject(appDir: string): ProjectBinding | null {
	let directory = path.resolve(appDir);
	for (;;) {
		const file = path.join(directory, '.constructive', 'project.json');
		if (existsSync(file)) {
			let parsed: unknown;
			try {
				parsed = JSON.parse(readFileSync(file, 'utf8'));
			} catch (err) {
				throw new Error(`${file} is not valid JSON, so the app cannot read its database binding: ${(err as Error).message}`);
			}
			if (!isObject(parsed)) throw new Error(`${file} is not a JSON object, so the app cannot read its database binding.`);
			const database = isObject(parsed.database) ? parsed.database : undefined;
			return {
				...(typeof parsed.backend === 'string' ? { backend: parsed.backend } : {}),
				...(database
					? {
							database: {
								...(typeof database.id === 'string' ? { id: database.id } : {}),
								...(typeof database.name === 'string' ? { name: database.name } : {}),
							},
						}
					: {}),
			};
		}
		const parent = path.dirname(directory);
		if (parent === directory) return null;
		directory = parent;
	}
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

const sameEndpoint = (a: string, b: string) => a.replace(/\/+$/, '') === b.replace(/\/+$/, '');

/** The network context whose api endpoint is the project's bound backend. */
function networkOfBackend(backend: string): string | null {
	let files: string[];
	try {
		files = readdirSync(contextsDir()).filter((file) => file.endsWith('.json')).sort();
	} catch {
		return null;
	}
	for (const file of files) {
		const context = readContext(file.slice(0, -'.json'.length));
		if (typeof context?.endpoint === 'string' && sameEndpoint(context.endpoint, backend)) {
			return file.slice(0, -'.json'.length);
		}
	}
	return null;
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

/** The app entry the binding names: by database id, else by name when the binding has no id. Never by count. */
function appOf(context: StoredContext, database: NonNullable<ProjectBinding['database']>): StoredApp | null {
	const apps = (Array.isArray(context.apps) ? context.apps : []) as unknown[];
	const id = database.id;
	const name = database.name;
	const found = id
		? apps.find((app) => isObject(app) && app.id === id)
		: name
			? apps.find((app) => isObject(app) && app.name === name)
			: undefined;
	return found ? (found as StoredApp) : null;
}

/** A build without a database binding has no app to read, and no cache can be checked against it. */
function noBindingError(appDir: string): Error {
	return new Error(
		`No database binding for the app at ${path.resolve(appDir)}: no .constructive/project.json above it names a database id or name, so the build cannot tell which app to read. Link the database in Constructive Desktop.`,
	);
}

/** The store holds a network context, but none of its apps is the bound database. */
function noAppError(database: NonNullable<ProjectBinding['database']>, network: string): Error {
	const named = database.id ? `database id ${database.id}` : `database name ${database.name}`;
	return new Error(
		`No app with ${named} in the ${network} network context, so the build cannot read its endpoints. Link the database in Constructive Desktop so its app entry is added to the context.`,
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
 * The endpoints a build of the app imports. They come from the app's entry in its network context in the shared store,
 * found by the project's binding; `CONSTRUCTIVE_NETWORK` names the context. The resolved data is written to build
 * output under `node_modules/.cache`, which is all the app bundles. A build without a binding, or with no app entry
 * for the bound database, stops: it never falls back to another app of the context. With no store entry, a cache file
 * supplied ahead of the build (`cnc context export --out …`) is used only when it records the same database and
 * network as this build; with neither, the build stops and says how to fix it. No endpoint is ever stored in the
 * project sources.
 */
export function resolveBuildEndpoints(appDir = process.cwd()): BuildEndpoints {
	const cachePath = path.join(appDir, CACHE_FILE);
	const project = readProject(appDir);
	// An empty CONSTRUCTIVE_STASH_DIR is an error even when a cache could answer, as in the session layer.
	stashBaseDir();
	const requested = process.env.CONSTRUCTIVE_NETWORK;
	if (requested !== undefined) assertContextName(requested);
	const database = project?.database;
	const binding = database && (database.id || database.name) ? database : null;
	if (!binding) throw noBindingError(appDir);
	const databaseId = binding.id;
	const network =
		requested ||
		(project?.backend ? networkOfBackend(project.backend) : null);
	const stored = network ? readContext(network) : null;
	if (network && stored) {
		const app = appOf(stored, binding);
		if (!app) throw noAppError(binding, network);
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
	if (cached && cached.metadata.databaseId === databaseId && cached.metadata.network === network) {
		const data: EndpointsData = { name: cached.name, endpoint: cached.endpoint, targets: cached.targets };
		return { network: cached.metadata.network, data, cachePath };
	}

	throw new Error(
		`No endpoints for database ${binding.name ?? binding.id} on network ${network ?? '(unknown)'}. Link the database in Constructive Desktop, or run \`cnc context export --out ${ENDPOINTS_CACHE_FILE}\`.`,
	);
}
