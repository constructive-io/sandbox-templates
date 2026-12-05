import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';

import {
	ENDPOINTS_FIXTURE_DATABASE,
	ENDPOINTS_FIXTURE_ID,
	ENDPOINTS_FIXTURE_NETWORK,
	endpointsAppFixture,
	writeContextFixture,
	writeEndpointsFixture,
} from '../write-endpoints-fixture.ts';

type BuildEndpoints = {
	network: string;
	data: { name: string; endpoint: string; targets: Record<string, { endpoint: string }> };
	cachePath: string;
};

async function loadSource() {
	const modulePath = new URL('../../nextjs/app/endpoints-source.ts', import.meta.url).href;
	return (await import(modulePath)) as { resolveBuildEndpoints: (appDir?: string) => BuildEndpoints };
}

const backend = 'https://api.endpoints-fixture.invalid/graphql';
const appDirOf = (root: string) => join(root, 'packages', 'app');

function makeProject(root: string, project: unknown): void {
	mkdirSync(join(root, '.constructive'), { recursive: true });
	writeFileSync(join(root, '.constructive', 'project.json'), `${JSON.stringify(project, null, 2)}\n`);
	mkdirSync(appDirOf(root), { recursive: true });
}

function writeCacheFile(appDir: string, context: Record<string, unknown>): string {
	const cachePath = join(appDir, 'node_modules', '.cache', 'constructive', 'endpoints.json');
	mkdirSync(join(appDir, 'node_modules', '.cache', 'constructive'), { recursive: true });
	writeFileSync(cachePath, `${JSON.stringify(context)}\n`);
	return cachePath;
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

	it('reads the app entry of the bound database and writes it to build output', async () => {
		makeProject(root, { backend, database: { id: ENDPOINTS_FIXTURE_ID, name: ENDPOINTS_FIXTURE_DATABASE } });
		writeEndpointsFixture(root);

		const { resolveBuildEndpoints } = await loadSource();
		const resolved = resolveBuildEndpoints(appDirOf(root));

		assert.equal(resolved.network, ENDPOINTS_FIXTURE_NETWORK);
		assert.equal(resolved.data.targets.auth.endpoint, 'https://auth.endpoints-fixture.invalid/graphql');
		assert.equal(resolved.data.targets.admin.endpoint, 'https://admin.endpoints-fixture.invalid/graphql');
		assert.ok(existsSync(resolved.cachePath));
		const cached = JSON.parse(readFileSync(resolved.cachePath, 'utf8'));
		assert.equal(cached.targets.app.endpoint, 'https://api.endpoints-fixture.invalid/graphql');
		assert.deepEqual(cached.metadata, { databaseId: ENDPOINTS_FIXTURE_ID, network: ENDPOINTS_FIXTURE_NETWORK });
	});

	it('uses CONSTRUCTIVE_NETWORK over the project binding', async () => {
		makeProject(root, { backend, database: { id: ENDPOINTS_FIXTURE_ID, name: ENDPOINTS_FIXTURE_DATABASE } });
		writeEndpointsFixture(root);
		const other = endpointsAppFixture();
		other.endpoints = other.endpoints.map((endpoint) => ({
			...endpoint,
			url: endpoint.url.replace('endpoints-fixture.invalid', 'other-fixture.invalid'),
		}));
		writeContextFixture(root, 'other', other);
		process.env.CONSTRUCTIVE_NETWORK = 'other';

		const { resolveBuildEndpoints } = await loadSource();
		const resolved = resolveBuildEndpoints(appDirOf(root));

		assert.equal(resolved.network, 'other');
		assert.equal(resolved.data.targets.auth.endpoint, 'https://auth.other-fixture.invalid/graphql');
	});

	it('refuses the only app of a named network when the project is unbound', async () => {
		makeProject(root, {});
		writeEndpointsFixture(root);
		process.env.CONSTRUCTIVE_NETWORK = ENDPOINTS_FIXTURE_NETWORK;
		const appDir = appDirOf(root);

		const { resolveBuildEndpoints } = await loadSource();

		assert.throws(
			() => resolveBuildEndpoints(appDir),
			/No database binding for the app at .*packages\/app: no \.constructive\/project\.json above it names a database id or name/,
		);
		assert.equal(existsSync(join(appDir, 'node_modules', '.cache', 'constructive', 'endpoints.json')), false);
	});

	it('refuses the only app of a named network when the binding names another database', async () => {
		makeProject(root, { backend, database: { id: '00000000-0000-4000-8000-000000000999', name: 'other-database' } });
		writeEndpointsFixture(root);
		const appDir = appDirOf(root);

		const { resolveBuildEndpoints } = await loadSource();

		assert.throws(
			() => resolveBuildEndpoints(appDir),
			/No app with database id 00000000-0000-4000-8000-000000000999 in the prod network context/,
		);
		assert.equal(existsSync(join(appDir, 'node_modules', '.cache', 'constructive', 'endpoints.json')), false);
	});

	it('reads the app by database name when the binding has no id', async () => {
		makeProject(root, { backend, database: { name: ENDPOINTS_FIXTURE_DATABASE } });
		writeEndpointsFixture(root);

		const { resolveBuildEndpoints } = await loadSource();
		const resolved = resolveBuildEndpoints(appDirOf(root));

		assert.equal(resolved.network, ENDPOINTS_FIXTURE_NETWORK);
		assert.equal(resolved.data.targets.auth.endpoint, 'https://auth.endpoints-fixture.invalid/graphql');
	});

	it('uses a pre-supplied cache file when its database and network match the binding', async () => {
		makeProject(root, { backend, database: { id: ENDPOINTS_FIXTURE_ID, name: ENDPOINTS_FIXTURE_DATABASE } });
		process.env.CONSTRUCTIVE_NETWORK = 'ci';
		const appDir = appDirOf(root);
		writeCacheFile(appDir, suppliedContext({ databaseId: ENDPOINTS_FIXTURE_ID, network: 'ci' }));

		const { resolveBuildEndpoints } = await loadSource();
		const resolved = resolveBuildEndpoints(appDir);

		assert.equal(resolved.network, 'ci');
		assert.equal(resolved.data.targets.auth.endpoint, 'https://auth.exported-fixture.invalid/graphql');
	});

	it('reuses the cache a store build wrote for the same database and network', async () => {
		makeProject(root, { backend, database: { id: ENDPOINTS_FIXTURE_ID, name: ENDPOINTS_FIXTURE_DATABASE } });
		writeEndpointsFixture(root);
		process.env.CONSTRUCTIVE_NETWORK = ENDPOINTS_FIXTURE_NETWORK;
		const appDir = appDirOf(root);

		const { resolveBuildEndpoints } = await loadSource();
		const first = resolveBuildEndpoints(appDir);
		rmSync(join(root, '.constructive', 'config'), { recursive: true, force: true });
		const second = resolveBuildEndpoints(appDir);

		assert.equal(first.network, ENDPOINTS_FIXTURE_NETWORK);
		assert.equal(second.network, ENDPOINTS_FIXTURE_NETWORK);
		assert.equal(second.data.targets.auth.endpoint, 'https://auth.endpoints-fixture.invalid/graphql');
	});

	it('refuses a cache file written for another database', async () => {
		makeProject(root, { backend, database: { id: ENDPOINTS_FIXTURE_ID, name: ENDPOINTS_FIXTURE_DATABASE } });
		process.env.CONSTRUCTIVE_NETWORK = 'ci';
		writeCacheFile(appDirOf(root), suppliedContext({ databaseId: '00000000-0000-4000-8000-000000000999', network: 'ci' }));

		const { resolveBuildEndpoints } = await loadSource();

		assert.throws(
			() => resolveBuildEndpoints(appDirOf(root)),
			/No endpoints for database app-template-ci on network ci\./,
		);
	});

	it('refuses a cache file written for another network', async () => {
		makeProject(root, { backend, database: { id: ENDPOINTS_FIXTURE_ID, name: ENDPOINTS_FIXTURE_DATABASE } });
		process.env.CONSTRUCTIVE_NETWORK = 'ci';
		writeCacheFile(appDirOf(root), suppliedContext({ databaseId: ENDPOINTS_FIXTURE_ID, network: 'prod' }));

		const { resolveBuildEndpoints } = await loadSource();

		assert.throws(
			() => resolveBuildEndpoints(appDirOf(root)),
			/No endpoints for database app-template-ci on network ci\./,
		);
	});

	it('refuses a cache file that records no binding', async () => {
		makeProject(root, { backend, database: { id: ENDPOINTS_FIXTURE_ID, name: ENDPOINTS_FIXTURE_DATABASE } });
		process.env.CONSTRUCTIVE_NETWORK = 'ci';
		writeCacheFile(appDirOf(root), suppliedContext());

		const { resolveBuildEndpoints } = await loadSource();

		assert.throws(
			() => resolveBuildEndpoints(appDirOf(root)),
			/No endpoints for database app-template-ci on network ci\./,
		);
	});

	it('refuses a pre-supplied cache when the project is unbound', async () => {
		makeProject(root, {});
		process.env.CONSTRUCTIVE_NETWORK = 'ci';
		const appDir = appDirOf(root);
		writeCacheFile(appDir, suppliedContext({ databaseId: ENDPOINTS_FIXTURE_ID, network: 'ci' }));

		const { resolveBuildEndpoints } = await loadSource();

		assert.throws(
			() => resolveBuildEndpoints(appDir),
			/No database binding for the app at .*packages\/app: no \.constructive\/project\.json above it names a database id or name/,
		);
	});

	it('rejects a CONSTRUCTIVE_NETWORK that would name a path', async () => {
		makeProject(root, { backend, database: { id: ENDPOINTS_FIXTURE_ID, name: ENDPOINTS_FIXTURE_DATABASE } });
		process.env.CONSTRUCTIVE_NETWORK = '../../etc/passwd';

		const { resolveBuildEndpoints } = await loadSource();

		assert.throws(
			() => resolveBuildEndpoints(appDirOf(root)),
			/CONSTRUCTIVE_NETWORK is "\.\.\/\.\.\/etc\/passwd", which is not a valid context name/,
		);
	});

	it('rejects an empty CONSTRUCTIVE_NETWORK', async () => {
		makeProject(root, { backend, database: { id: ENDPOINTS_FIXTURE_ID, name: ENDPOINTS_FIXTURE_DATABASE } });
		process.env.CONSTRUCTIVE_NETWORK = '';

		const { resolveBuildEndpoints } = await loadSource();

		assert.throws(
			() => resolveBuildEndpoints(appDirOf(root)),
			/CONSTRUCTIVE_NETWORK is "", which is not a valid context name/,
		);
	});

	it('fails when CONSTRUCTIVE_STASH_DIR is set but empty', async () => {
		makeProject(root, { backend, database: { id: ENDPOINTS_FIXTURE_ID, name: ENDPOINTS_FIXTURE_DATABASE } });
		process.env.CONSTRUCTIVE_STASH_DIR = '';

		const { resolveBuildEndpoints } = await loadSource();

		assert.throws(
			() => resolveBuildEndpoints(appDirOf(root)),
			/CONSTRUCTIVE_STASH_DIR is set but empty, so it names no directory\./,
		);
	});

	it('reads the store under APPSTASH_BASE_DIR when CONSTRUCTIVE_STASH_DIR is unset', async () => {
		delete process.env.CONSTRUCTIVE_STASH_DIR;
		process.env.APPSTASH_BASE_DIR = root;
		makeProject(root, { backend, database: { id: ENDPOINTS_FIXTURE_ID, name: ENDPOINTS_FIXTURE_DATABASE } });
		writeEndpointsFixture(root);

		const { resolveBuildEndpoints } = await loadSource();
		const resolved = resolveBuildEndpoints(appDirOf(root));

		assert.equal(resolved.network, ENDPOINTS_FIXTURE_NETWORK);
		assert.equal(resolved.data.targets.auth.endpoint, 'https://auth.endpoints-fixture.invalid/graphql');
	});

	it('fails with the store and export steps when nothing supplies the endpoints', async () => {
		makeProject(root, { backend, database: { id: ENDPOINTS_FIXTURE_ID, name: ENDPOINTS_FIXTURE_DATABASE } });

		const { resolveBuildEndpoints } = await loadSource();

		assert.throws(
			() => resolveBuildEndpoints(appDirOf(root)),
			/No endpoints for database app-template-ci on network \(unknown\)\. Link the database in Constructive Desktop, or run `cnc context export --out node_modules\/\.cache\/constructive\/endpoints\.json`\./,
		);
	});

	it('fails when the stored app entry has no target the app reads', async () => {
		makeProject(root, { backend, database: { id: ENDPOINTS_FIXTURE_ID, name: ENDPOINTS_FIXTURE_DATABASE } });
		const app = endpointsAppFixture();
		app.endpoints = app.endpoints.filter((endpoint) => endpoint.name !== 'storage');
		writeContextFixture(root, ENDPOINTS_FIXTURE_NETWORK, app);

		const { resolveBuildEndpoints } = await loadSource();

		assert.throws(
			() => resolveBuildEndpoints(appDirOf(root)),
			/The app app-template-ci in the prod network context has no storage endpoint\./,
		);
	});
});
