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

const CACHE_FILE = path.join('.next', 'cache', 'constructive', 'endpoints.json');
const TARGET_NAMES = ['app', 'auth', 'admin', 'storage'] as const;

type StoredEndpoint = { name?: unknown; url?: unknown; kind?: unknown; tags?: unknown };
type StoredApp = { id?: unknown; name?: unknown; endpoints?: unknown };
type StoredContext = { endpoint?: unknown; apps?: unknown };
type ProjectBinding = { backend?: string; database?: { id?: string; name?: string } };

const isObject = (value: unknown): value is Record<string, unknown> =>
	!!value && typeof value === 'object' && !Array.isArray(value);

/**
 * The shared stash of the network contexts: appstash's layout, mirrored here so the build reads the same files the
 * desktop and the CLI write. `CONSTRUCTIVE_STASH_DIR` is the base that appstash takes, and the tool directory under it
 * is `.constructive`.
 */
function contextsDir(): string {
	return path.join(process.env.CONSTRUCTIVE_STASH_DIR || homedir(), '.constructive', 'config', 'contexts');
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

/** The app entry the project is bound to, else the only app of a context a build names without a binding. */
function appOf(context: StoredContext, project: ProjectBinding | null): StoredApp | null {
	const apps = (Array.isArray(context.apps) ? context.apps : []) as unknown[];
	const id = project?.database?.id;
	const name = project?.database?.name;
	const found = id
		? apps.find((app) => isObject(app) && app.id === id)
		: name
			? apps.find((app) => isObject(app) && app.name === name)
			: undefined;
	if (found) return found as StoredApp;
	if (!id && !name && apps.length === 1) return apps[0] as StoredApp;
	return null;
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

/** The pre-supplied cache file, when a build has no store entry to read. */
function readCache(cachePath: string): EndpointsData | null {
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
	return parsed as EndpointsData;
}

/**
 * The endpoints a build of the app imports. They come from the app's entry in its network context in the shared store,
 * found by the project's binding; `CONSTRUCTIVE_NETWORK` names the context for a build with no binding (CI). The
 * resolved data is written to build output, which is all the app bundles. With no store entry, a cache file supplied
 * ahead of the build (`cnc context export --out …`) is used instead; with neither, the build stops and says how to fix
 * it. No endpoint is ever stored in the project.
 */
export function resolveBuildEndpoints(appDir = process.cwd()): BuildEndpoints {
	const cachePath = path.join(appDir, CACHE_FILE);
	const project = readProject(appDir);
	const network =
		process.env.CONSTRUCTIVE_NETWORK ||
		(project?.backend ? networkOfBackend(project.backend) : null);
	const stored = network ? readContext(network) : null;
	const app = stored ? appOf(stored, project) : null;
	if (network && app) {
		const invalid = appShapeError(app);
		if (invalid) throw new Error(`The app entry in the ${network} network context is not valid: ${invalid}.`);
		const data = contextOf(app, network);
		mkdirSync(path.dirname(cachePath), { recursive: true });
		const temporary = `${cachePath}.${process.pid}.tmp`;
		writeFileSync(temporary, `${JSON.stringify(data, null, 2)}\n`);
		renameSync(temporary, cachePath);
		return { network, data, cachePath };
	}

	const cached = readCache(cachePath);
	if (cached) return { network: cached.name, data: cached, cachePath };

	const database = project?.database?.name ?? project?.database?.id ?? '(unbound)';
	throw new Error(
		`No endpoints for database ${database} on network ${network ?? '(unknown)'}. Link the database in Constructive Desktop, or run \`cnc context export --out ${CACHE_FILE}\`.`,
	);
}
