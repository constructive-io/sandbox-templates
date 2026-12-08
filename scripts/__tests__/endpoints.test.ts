import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, before, beforeEach, describe, it } from 'node:test';

import { runtimeConfigFromEndpoints } from '../../shared/app/lib/runtime/config-core.ts';
import {
	ENDPOINTS_FIXTURE_DATABASE,
	ENDPOINTS_FIXTURE_ID,
	ENDPOINTS_FIXTURE_NETWORK,
	ENDPOINTS_FIXTURE_PROJECT,
	ENDPOINTS_FIXTURE_PROJECT_ID,
	endpointsAppFixture,
	projectStoreFixture,
	writeContextFixture,
	writeProjectsFixture,
	writeSettingsFixture,
} from '../write-endpoints-fixture.ts';

type EndpointTarget = { endpoint: string; kind?: string; tags?: string[]; metadata?: Record<string, unknown> };
type EndpointContext = { name: string; endpoint: string; targets: Record<string, EndpointTarget> };
type EndpointRegistry = {
	endpoint(target: 'auth' | 'app'): string;
	one(query: { name: 'admin' | 'storage' }): { endpoint: string };
};
type CreateEndpointRegistry = (targets: readonly ['auth', 'app'], context: EndpointContext) => EndpointRegistry;

type ResolveBuildEndpoints = (appDir?: string) => {
	network: string;
	data: EndpointContext;
	cachePath: string;
};

let resolveBuildEndpoints: ResolveBuildEndpoints;
let createEndpointRegistry: CreateEndpointRegistry;

const appDirOf = (root: string) => join(root, 'packages', 'app');
const cacheFileOf = (appDir: string) => join(appDir, 'node_modules', '.cache', 'constructive', 'endpoints.json');

function makeProject(root: string, project: unknown = { id: ENDPOINTS_FIXTURE_PROJECT_ID }): void {
	mkdirSync(join(root, '.constructive'), { recursive: true });
	writeFileSync(join(root, '.constructive', 'project.json'), `${JSON.stringify(project, null, 2)}\n`);
	mkdirSync(appDirOf(root), { recursive: true });
}

function makeRawProject(root: string, text: string): void {
	mkdirSync(join(root, '.constructive'), { recursive: true });
	writeFileSync(join(root, '.constructive', 'project.json'), text);
	mkdirSync(appDirOf(root), { recursive: true });
}

function makeStore(root: string): void {
	writeContextFixture(root);
	writeProjectsFixture(root);
	writeSettingsFixture(root);
}

function writeCacheFile(appDir: string, context: Record<string, unknown>): void {
	const cachePath = cacheFileOf(appDir);
	mkdirSync(dirname(cachePath), { recursive: true });
	writeFileSync(cachePath, `${JSON.stringify(context)}\n`);
}

function makeCiProject(root: string, project: unknown = { id: ENDPOINTS_FIXTURE_PROJECT_ID }): void {
	makeProject(root, project);
	writeProjectsFixture(root, projectStoreFixture([{ network: 'ci', app: ENDPOINTS_FIXTURE_ID }]));
	writeSettingsFixture(root, 'ci');
}

function assertNoCiEndpoints(appDir: string): void {
	assert.throws(
		() => resolveBuildEndpoints(appDir),
		new RegExp(`No endpoints for database ${ENDPOINTS_FIXTURE_ID} on network ci\\.`),
	);
}

function suppliedContext(metadata?: { databaseId: string; network: string }) {
	return {
		name: 'ci',
		endpoint: 'https://api.exported-fixture.invalid/graphql',
		targets: Object.fromEntries(
			['app', 'auth', 'admin', 'storage'].map((name) => [
				name,
				{ endpoint: `https://${name}.exported-fixture.invalid/graphql` },
			]),
		),
		...(metadata ? { metadata } : {}),
	};
}

describe('the build endpoints', () => {
	before(async () => {
		const modulePath = new URL('../../nextjs/app/endpoints-source.ts', import.meta.url).href;
		const registryPath = new URL('../../nextjs/app/src/graphql/sdk/endpoint-registry.ts', import.meta.url).href;
		({ resolveBuildEndpoints } = (await import(modulePath)) as { resolveBuildEndpoints: ResolveBuildEndpoints });
		({ createEndpointRegistry } = (await import(registryPath)) as { createEndpointRegistry: CreateEndpointRegistry });
	});

	let root: string;
	let previousStash: string | undefined;
	let previousAppstash: string | undefined;
	let previousNetwork: string | undefined;

	beforeEach(() => {
		root = mkdtempSync(join(tmpdir(), 'endpoints-source-'));
		previousStash = process.env.CONSTRUCTIVE_STASH_DIR;
		previousAppstash = process.env.APPSTASH_BASE_DIR;
		previousNetwork = process.env.CONSTRUCTIVE_NETWORK;
		process.env.CONSTRUCTIVE_STASH_DIR = root;
		delete process.env.APPSTASH_BASE_DIR;
		delete process.env.CONSTRUCTIVE_NETWORK;
	});

	afterEach(() => {
		if (previousStash === undefined) delete process.env.CONSTRUCTIVE_STASH_DIR;
		else process.env.CONSTRUCTIVE_STASH_DIR = previousStash;
		if (previousAppstash === undefined) delete process.env.APPSTASH_BASE_DIR;
		else process.env.APPSTASH_BASE_DIR = previousAppstash;
		if (previousNetwork === undefined) delete process.env.CONSTRUCTIVE_NETWORK;
		else process.env.CONSTRUCTIVE_NETWORK = previousNetwork;
		rmSync(root, { recursive: true, force: true });
	});

	it('resolves the project id through the project store and writes the endpoints to build output', () => {
		makeProject(root, { id: ENDPOINTS_FIXTURE_PROJECT_ID, agent: 'helper' });
		makeStore(root);

		const resolved = resolveBuildEndpoints(appDirOf(root));

		assert.equal(resolved.network, ENDPOINTS_FIXTURE_NETWORK);
		assert.equal(resolved.data.targets.auth.endpoint, 'https://auth.endpoints-fixture.invalid/graphql');
		assert.equal(resolved.data.targets.admin.endpoint, 'https://admin.endpoints-fixture.invalid/graphql');
		assert.ok(existsSync(resolved.cachePath));
		const cached = JSON.parse(readFileSync(resolved.cachePath, 'utf8'));
		assert.equal(cached.targets.app.endpoint, 'https://api.endpoints-fixture.invalid/graphql');
		assert.deepEqual(cached.metadata, { databaseId: ENDPOINTS_FIXTURE_ID, network: ENDPOINTS_FIXTURE_NETWORK });
	});

	it('uses the project key when its embedded id disagrees', () => {
		makeProject(root);
		const projects = projectStoreFixture();
		const entry = projects[ENDPOINTS_FIXTURE_PROJECT_ID];
		assert.ok(entry && typeof entry === 'object' && !Array.isArray(entry));
		(entry as { id: string }).id = '00000000-0000-4000-8000-000000000999';
		writeContextFixture(root);
		writeProjectsFixture(root, projects);
		writeSettingsFixture(root);

		const resolved = resolveBuildEndpoints(appDirOf(root));

		assert.equal(resolved.network, ENDPOINTS_FIXTURE_NETWORK);
		assert.equal(resolved.data.targets.auth.endpoint, 'https://auth.endpoints-fixture.invalid/graphql');
	});

	it('uses CONSTRUCTIVE_NETWORK over the active context', () => {
		makeProject(root);
		writeContextFixture(root);
		const other = endpointsAppFixture();
		other.endpoints = other.endpoints.map((endpoint) => ({
			...endpoint,
			url: endpoint.url.replace('endpoints-fixture.invalid', 'other-fixture.invalid'),
		}));
		writeContextFixture(root, 'other', other);
		writeProjectsFixture(
			root,
			projectStoreFixture([
				{ network: ENDPOINTS_FIXTURE_NETWORK, app: ENDPOINTS_FIXTURE_ID },
				{ network: 'other', app: ENDPOINTS_FIXTURE_ID },
			]),
		);
		writeSettingsFixture(root, ENDPOINTS_FIXTURE_NETWORK);
		process.env.CONSTRUCTIVE_NETWORK = 'other';

		const resolved = resolveBuildEndpoints(appDirOf(root));

		assert.equal(resolved.network, 'other');
		assert.equal(resolved.data.targets.auth.endpoint, 'https://auth.other-fixture.invalid/graphql');
	});

	it('fails when projects.json is missing', () => {
		makeProject(root);
		writeSettingsFixture(root);

		assert.throws(
			() => resolveBuildEndpoints(appDirOf(root)),
			new RegExp(`No project store at .*\\.constructive/config/projects\\.json, so project ${ENDPOINTS_FIXTURE_PROJECT_ID} cannot resolve its database`),
		);
	});

	it('fails when the project has no entry in projects.json', () => {
		makeProject(root);
		writeProjectsFixture(root, {});
		writeSettingsFixture(root);

		assert.throws(
			() => resolveBuildEndpoints(appDirOf(root)),
			new RegExp(`No entry for project ${ENDPOINTS_FIXTURE_PROJECT_ID} in .*projects\\.json`),
		);
	});

	it('fails when the project has no apis entry for the selected network', () => {
		makeProject(root);
		writeProjectsFixture(root);
		writeSettingsFixture(root, 'other');
		const appDir = appDirOf(root);

		assert.throws(
			() => resolveBuildEndpoints(appDir),
			new RegExp(
				`Project ${ENDPOINTS_FIXTURE_PROJECT} \\(${ENDPOINTS_FIXTURE_PROJECT_ID}\\) has no apis entry for network other in .*projects\\.json`,
			),
		);
		assert.equal(existsSync(cacheFileOf(appDir)), false);
	});

	it('does not fall back to the sole apis entry of another network', () => {
		makeProject(root);
		writeProjectsFixture(root);
		writeSettingsFixture(root, ENDPOINTS_FIXTURE_NETWORK);
		process.env.CONSTRUCTIVE_NETWORK = 'other';

		assert.throws(
			() => resolveBuildEndpoints(appDirOf(root)),
			/has no apis entry for network other/,
		);
	});

	it('fails when the project file is malformed JSON', () => {
		makeRawProject(root, '{\n');

		assert.throws(
			() => resolveBuildEndpoints(appDirOf(root)),
			/\.constructive\/project\.json is not valid JSON, so the app cannot read its project id/,
		);
	});

	it('fails when the project file has no id string', () => {
		makeProject(root, { agent: 'helper' });

		assert.throws(
			() => resolveBuildEndpoints(appDirOf(root)),
			/has no project id string in its id field/,
		);
	});

	it('fails when no network is selected', () => {
		makeProject(root);
		writeProjectsFixture(root);

		assert.throws(
			() => resolveBuildEndpoints(appDirOf(root)),
			new RegExp(`No network is selected for project ${ENDPOINTS_FIXTURE_PROJECT_ID}: CONSTRUCTIVE_NETWORK is unset`),
		);
	});

	it('fails when projects.json is malformed', () => {
		makeProject(root);
		mkdirSync(join(root, '.constructive', 'config'), { recursive: true });
		writeFileSync(join(root, '.constructive', 'config', 'projects.json'), '{\n');

		assert.throws(
			() => resolveBuildEndpoints(appDirOf(root)),
			/projects\.json is not valid JSON, so the project store cannot be read/,
		);
	});

	it('uses a pre-supplied cache file when its database and network match the project link', () => {
		makeCiProject(root);
		const appDir = appDirOf(root);
		writeCacheFile(appDir, suppliedContext({ databaseId: ENDPOINTS_FIXTURE_ID, network: 'ci' }));

		const resolved = resolveBuildEndpoints(appDir);

		assert.equal(resolved.network, 'ci');
		assert.equal(resolved.data.targets.auth.endpoint, 'https://auth.exported-fixture.invalid/graphql');
	});

	it('trusts an exported cache when no project file or project store exists', () => {
		const appDir = appDirOf(root);
		mkdirSync(appDir, { recursive: true });
		writeCacheFile(appDir, suppliedContext({ databaseId: ENDPOINTS_FIXTURE_ID, network: 'ci' }));

		const resolved = resolveBuildEndpoints(appDir);

		assert.equal(resolved.network, 'ci');
		assert.equal(resolved.data.targets.auth.endpoint, 'https://auth.exported-fixture.invalid/graphql');
	});

	it('does not trust a cache when the store exists but lacks the project entry', () => {
		makeProject(root);
		writeProjectsFixture(root, {});
		writeSettingsFixture(root, 'ci');
		const appDir = appDirOf(root);
		writeCacheFile(appDir, suppliedContext({ databaseId: ENDPOINTS_FIXTURE_ID, network: 'ci' }));

		assert.throws(
			() => resolveBuildEndpoints(appDir),
			new RegExp(`No entry for project ${ENDPOINTS_FIXTURE_PROJECT_ID} in .*projects\\.json`),
		);
	});

	it('refuses an exported cache for another network when CONSTRUCTIVE_NETWORK selects one', () => {
		const appDir = appDirOf(root);
		mkdirSync(appDir, { recursive: true });
		writeCacheFile(appDir, suppliedContext({ databaseId: ENDPOINTS_FIXTURE_ID, network: 'ci' }));
		process.env.CONSTRUCTIVE_NETWORK = ENDPOINTS_FIXTURE_NETWORK;

		assert.throws(
			() => resolveBuildEndpoints(appDir),
			new RegExp(`endpoints cache at .* is for network ci, but CONSTRUCTIVE_NETWORK selects ${ENDPOINTS_FIXTURE_NETWORK}\\.`),
		);
	});

	it('reuses the cache a store build wrote for the same database and network', () => {
		makeProject(root);
		makeStore(root);
		const appDir = appDirOf(root);

		const first = resolveBuildEndpoints(appDir);
		rmSync(join(root, '.constructive', 'config', 'contexts', `${ENDPOINTS_FIXTURE_NETWORK}.json`), { force: true });
		const second = resolveBuildEndpoints(appDir);

		assert.equal(first.network, ENDPOINTS_FIXTURE_NETWORK);
		assert.equal(second.network, ENDPOINTS_FIXTURE_NETWORK);
		assert.equal(second.data.targets.auth.endpoint, 'https://auth.endpoints-fixture.invalid/graphql');
	});

	for (const [name, metadata] of [
		['written for another database', { databaseId: '00000000-0000-4000-8000-000000000999', network: 'ci' }],
		['written for another network', { databaseId: ENDPOINTS_FIXTURE_ID, network: ENDPOINTS_FIXTURE_NETWORK }],
		['that records no binding', undefined],
	] as const) {
		it(`refuses a cache file ${name}`, () => {
			makeCiProject(root);
			writeCacheFile(appDirOf(root), suppliedContext(metadata));

			assertNoCiEndpoints(appDirOf(root));
		});
	}

	it('refuses a pre-supplied cache when the project file has no id', () => {
		makeCiProject(root, {});
		const appDir = appDirOf(root);
		writeCacheFile(appDir, suppliedContext({ databaseId: ENDPOINTS_FIXTURE_ID, network: 'ci' }));

		assert.throws(
			() => resolveBuildEndpoints(appDir),
			/has no project id string in its id field/,
		);
	});

	it('rejects a CONSTRUCTIVE_NETWORK that would name a path', () => {
		makeProject(root);
		writeProjectsFixture(root);
		process.env.CONSTRUCTIVE_NETWORK = '../../etc/passwd';

		assert.throws(
			() => resolveBuildEndpoints(appDirOf(root)),
			/CONSTRUCTIVE_NETWORK is "\.\.\/\.\.\/etc\/passwd", which is not a valid context name/,
		);
	});

	it('rejects an empty CONSTRUCTIVE_NETWORK', () => {
		makeProject(root);
		writeProjectsFixture(root);
		process.env.CONSTRUCTIVE_NETWORK = '';

		assert.throws(
			() => resolveBuildEndpoints(appDirOf(root)),
			/CONSTRUCTIVE_NETWORK is "", which is not a valid context name/,
		);
	});

	it('fails when CONSTRUCTIVE_STASH_DIR is set but empty', () => {
		makeProject(root);
		process.env.CONSTRUCTIVE_STASH_DIR = '';

		assert.throws(
			() => resolveBuildEndpoints(appDirOf(root)),
			/CONSTRUCTIVE_STASH_DIR is set but empty, so it names no directory\./,
		);
	});

	it('reads the store under APPSTASH_BASE_DIR when CONSTRUCTIVE_STASH_DIR is unset', () => {
		delete process.env.CONSTRUCTIVE_STASH_DIR;
		process.env.APPSTASH_BASE_DIR = root;
		makeProject(root);
		makeStore(root);

		const resolved = resolveBuildEndpoints(appDirOf(root));

		assert.equal(resolved.network, ENDPOINTS_FIXTURE_NETWORK);
		assert.equal(resolved.data.targets.auth.endpoint, 'https://auth.endpoints-fixture.invalid/graphql');
	});

	it('fails with the store and export steps when nothing supplies the endpoints', () => {
		makeProject(root);
		writeProjectsFixture(root);
		writeSettingsFixture(root);

		assert.throws(
			() => resolveBuildEndpoints(appDirOf(root)),
			/No endpoints for database 00000000-0000-4000-8000-000000000342 on network prod\. Link the database in Constructive Desktop, or run `cnc context export --out node_modules\/\.cache\/constructive\/endpoints\.json`\./,
		);
	});

	it('fails when the network context has no app with the linked database id', () => {
		makeProject(root);
		const other = endpointsAppFixture();
		other.id = '00000000-0000-4000-8000-000000000999';
		writeContextFixture(root, ENDPOINTS_FIXTURE_NETWORK, other);
		writeProjectsFixture(root);
		writeSettingsFixture(root);
		const appDir = appDirOf(root);

		assert.throws(
			() => resolveBuildEndpoints(appDir),
			new RegExp(`No app with database id ${ENDPOINTS_FIXTURE_ID} in the ${ENDPOINTS_FIXTURE_NETWORK} network context`),
		);
		assert.equal(existsSync(cacheFileOf(appDir)), false);
	});

	it('fails when the stored app entry has no target the app reads', () => {
		makeProject(root);
		const app = endpointsAppFixture();
		app.endpoints = app.endpoints.filter((endpoint) => endpoint.name !== 'storage');
		writeContextFixture(root, ENDPOINTS_FIXTURE_NETWORK, app);
		writeProjectsFixture(root);
		writeSettingsFixture(root);

		assert.throws(
			() => resolveBuildEndpoints(appDirOf(root)),
			new RegExp(`The app ${ENDPOINTS_FIXTURE_DATABASE} in the ${ENDPOINTS_FIXTURE_NETWORK} network context has no storage endpoint\\.`),
		);
	});

	it('throws a parse error for a corrupt network context instead of using the cache', () => {
		makeProject(root);
		writeProjectsFixture(root);
		writeSettingsFixture(root);
		const contextDir = join(root, '.constructive', 'config', 'contexts');
		mkdirSync(contextDir, { recursive: true });
		writeFileSync(join(contextDir, `${ENDPOINTS_FIXTURE_NETWORK}.json`), '{\n');
		const appDir = appDirOf(root);
		writeCacheFile(appDir, suppliedContext({ databaseId: ENDPOINTS_FIXTURE_ID, network: ENDPOINTS_FIXTURE_NETWORK }));

		assert.throws(
			() => resolveBuildEndpoints(appDir),
			new RegExp(`contexts/${ENDPOINTS_FIXTURE_NETWORK}\\.json is not valid JSON, so the ${ENDPOINTS_FIXTURE_NETWORK} network context cannot be read`),
		);
	});

	it('resolves admin and storage by name when endpoint entries have no tags', () => {
		makeProject(root);
		const app = endpointsAppFixture();
		for (const endpoint of app.endpoints) delete endpoint.tags;
		writeContextFixture(root, ENDPOINTS_FIXTURE_NETWORK, app);
		writeProjectsFixture(root);
		writeSettingsFixture(root);

		const resolved = resolveBuildEndpoints(appDirOf(root));
		const registry = createEndpointRegistry(['auth', 'app'] as const, resolved.data);
		const runtime = runtimeConfigFromEndpoints(registry);

		assert.equal(runtime.adminEndpoint, 'https://admin.endpoints-fixture.invalid/graphql');
		assert.equal(runtime.storageEndpoint, 'https://storage.endpoints-fixture.invalid/graphql');
	});
});
