import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';

import {
	ENDPOINTS_FIXTURE_DATABASE,
	ENDPOINTS_FIXTURE_ID,
	ENDPOINTS_FIXTURE_NETWORK,
	ENDPOINTS_FIXTURE_PROJECT,
	ENDPOINTS_FIXTURE_PROJECT_ID,
	endpointsAppFixture,
	projectStoreFixture,
	writeContextFixture,
	writeEndpointsFixture,
	writeProjectsFixture,
	writeSettingsFixture,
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
	writeEndpointsFixture(root);
	writeProjectsFixture(root);
	writeSettingsFixture(root);
}

function writeCacheFile(appDir: string, context: Record<string, unknown>): string {
	const cachePath = cacheFileOf(appDir);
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

	it('resolves the project id through the project store and writes the endpoints to build output', async () => {
		makeProject(root, { id: ENDPOINTS_FIXTURE_PROJECT_ID, agent: 'helper' });
		makeStore(root);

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

	it('uses the project key when its embedded id disagrees', async () => {
		makeProject(root);
		const projects = projectStoreFixture();
		const entry = projects[ENDPOINTS_FIXTURE_PROJECT_ID];
		assert.ok(entry && typeof entry === 'object' && !Array.isArray(entry));
		(entry as { id: string }).id = '00000000-0000-4000-8000-000000000999';
		writeEndpointsFixture(root);
		writeProjectsFixture(root, projects);
		writeSettingsFixture(root);

		const { resolveBuildEndpoints } = await loadSource();
		const resolved = resolveBuildEndpoints(appDirOf(root));

		assert.equal(resolved.network, ENDPOINTS_FIXTURE_NETWORK);
		assert.equal(resolved.data.targets.auth.endpoint, 'https://auth.endpoints-fixture.invalid/graphql');
	});

	it('uses CONSTRUCTIVE_NETWORK over the active context', async () => {
		makeProject(root);
		writeEndpointsFixture(root);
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

		const { resolveBuildEndpoints } = await loadSource();
		const resolved = resolveBuildEndpoints(appDirOf(root));

		assert.equal(resolved.network, 'other');
		assert.equal(resolved.data.targets.auth.endpoint, 'https://auth.other-fixture.invalid/graphql');
	});

	it('fails when projects.json is missing', async () => {
		makeProject(root);
		writeSettingsFixture(root);

		const { resolveBuildEndpoints } = await loadSource();

		assert.throws(
			() => resolveBuildEndpoints(appDirOf(root)),
			new RegExp(`No project store at .*\\.constructive/config/projects\\.json, so project ${ENDPOINTS_FIXTURE_PROJECT_ID} cannot resolve its database`),
		);
	});

	it('fails when the project has no entry in projects.json', async () => {
		makeProject(root);
		writeProjectsFixture(root, {});
		writeSettingsFixture(root);

		const { resolveBuildEndpoints } = await loadSource();

		assert.throws(
			() => resolveBuildEndpoints(appDirOf(root)),
			new RegExp(`No entry for project ${ENDPOINTS_FIXTURE_PROJECT_ID} in .*projects\\.json`),
		);
	});

	it('fails when the project has no apis entry for the selected network', async () => {
		makeProject(root);
		writeProjectsFixture(root);
		writeSettingsFixture(root, 'other');
		const appDir = appDirOf(root);

		const { resolveBuildEndpoints } = await loadSource();

		assert.throws(
			() => resolveBuildEndpoints(appDir),
			new RegExp(
				`Project ${ENDPOINTS_FIXTURE_PROJECT} \\(${ENDPOINTS_FIXTURE_PROJECT_ID}\\) has no apis entry for network other in .*projects\\.json`,
			),
		);
		assert.equal(existsSync(cacheFileOf(appDir)), false);
	});

	it('does not fall back to the sole apis entry of another network', async () => {
		makeProject(root);
		writeProjectsFixture(root);
		writeSettingsFixture(root, ENDPOINTS_FIXTURE_NETWORK);
		process.env.CONSTRUCTIVE_NETWORK = 'other';

		const { resolveBuildEndpoints } = await loadSource();

		assert.throws(
			() => resolveBuildEndpoints(appDirOf(root)),
			/has no apis entry for network other/,
		);
	});

	it('fails when the project file is malformed JSON', async () => {
		makeRawProject(root, '{\n');

		const { resolveBuildEndpoints } = await loadSource();

		assert.throws(
			() => resolveBuildEndpoints(appDirOf(root)),
			/\.constructive\/project\.json is not valid JSON, so the app cannot read its project id/,
		);
	});

	it('fails when the project file has no id string', async () => {
		makeProject(root, { agent: 'helper' });

		const { resolveBuildEndpoints } = await loadSource();

		assert.throws(
			() => resolveBuildEndpoints(appDirOf(root)),
			/has no project id string in its id field/,
		);
	});

	it('fails when no network is selected', async () => {
		makeProject(root);
		writeProjectsFixture(root);

		const { resolveBuildEndpoints } = await loadSource();

		assert.throws(
			() => resolveBuildEndpoints(appDirOf(root)),
			new RegExp(`No network is selected for project ${ENDPOINTS_FIXTURE_PROJECT_ID}: CONSTRUCTIVE_NETWORK is unset`),
		);
	});

	it('fails when projects.json is malformed', async () => {
		makeProject(root);
		mkdirSync(join(root, '.constructive', 'config'), { recursive: true });
		writeFileSync(join(root, '.constructive', 'config', 'projects.json'), '{\n');

		const { resolveBuildEndpoints } = await loadSource();

		assert.throws(
			() => resolveBuildEndpoints(appDirOf(root)),
			/projects\.json is not valid JSON, so the project store cannot be read/,
		);
	});

	it('uses a pre-supplied cache file when its database and network match the project link', async () => {
		makeProject(root);
		writeProjectsFixture(root, projectStoreFixture([{ network: 'ci', app: ENDPOINTS_FIXTURE_ID }]));
		writeSettingsFixture(root, 'ci');
		const appDir = appDirOf(root);
		writeCacheFile(appDir, suppliedContext({ databaseId: ENDPOINTS_FIXTURE_ID, network: 'ci' }));

		const { resolveBuildEndpoints } = await loadSource();
		const resolved = resolveBuildEndpoints(appDir);

		assert.equal(resolved.network, 'ci');
		assert.equal(resolved.data.targets.auth.endpoint, 'https://auth.exported-fixture.invalid/graphql');
	});

	it('reuses the cache a store build wrote for the same database and network', async () => {
		makeProject(root);
		makeStore(root);
		const appDir = appDirOf(root);

		const { resolveBuildEndpoints } = await loadSource();
		const first = resolveBuildEndpoints(appDir);
		rmSync(join(root, '.constructive', 'config', 'contexts', `${ENDPOINTS_FIXTURE_NETWORK}.json`), { force: true });
		const second = resolveBuildEndpoints(appDir);

		assert.equal(first.network, ENDPOINTS_FIXTURE_NETWORK);
		assert.equal(second.network, ENDPOINTS_FIXTURE_NETWORK);
		assert.equal(second.data.targets.auth.endpoint, 'https://auth.endpoints-fixture.invalid/graphql');
	});

	it('refuses a cache file written for another database', async () => {
		makeProject(root);
		writeProjectsFixture(root, projectStoreFixture([{ network: 'ci', app: ENDPOINTS_FIXTURE_ID }]));
		writeSettingsFixture(root, 'ci');
		writeCacheFile(appDirOf(root), suppliedContext({ databaseId: '00000000-0000-4000-8000-000000000999', network: 'ci' }));

		const { resolveBuildEndpoints } = await loadSource();

		assert.throws(
			() => resolveBuildEndpoints(appDirOf(root)),
			new RegExp(`No endpoints for database ${ENDPOINTS_FIXTURE_ID} on network ci\\.`),
		);
	});

	it('refuses a cache file written for another network', async () => {
		makeProject(root);
		writeProjectsFixture(root, projectStoreFixture([{ network: 'ci', app: ENDPOINTS_FIXTURE_ID }]));
		writeSettingsFixture(root, 'ci');
		writeCacheFile(appDirOf(root), suppliedContext({ databaseId: ENDPOINTS_FIXTURE_ID, network: ENDPOINTS_FIXTURE_NETWORK }));

		const { resolveBuildEndpoints } = await loadSource();

		assert.throws(
			() => resolveBuildEndpoints(appDirOf(root)),
			new RegExp(`No endpoints for database ${ENDPOINTS_FIXTURE_ID} on network ci\\.`),
		);
	});

	it('refuses a cache file that records no binding', async () => {
		makeProject(root);
		writeProjectsFixture(root, projectStoreFixture([{ network: 'ci', app: ENDPOINTS_FIXTURE_ID }]));
		writeSettingsFixture(root, 'ci');
		writeCacheFile(appDirOf(root), suppliedContext());

		const { resolveBuildEndpoints } = await loadSource();

		assert.throws(
			() => resolveBuildEndpoints(appDirOf(root)),
			new RegExp(`No endpoints for database ${ENDPOINTS_FIXTURE_ID} on network ci\\.`),
		);
	});

	it('refuses a pre-supplied cache when the project file has no id', async () => {
		makeProject(root, {});
		writeProjectsFixture(root, projectStoreFixture([{ network: 'ci', app: ENDPOINTS_FIXTURE_ID }]));
		writeSettingsFixture(root, 'ci');
		const appDir = appDirOf(root);
		writeCacheFile(appDir, suppliedContext({ databaseId: ENDPOINTS_FIXTURE_ID, network: 'ci' }));

		const { resolveBuildEndpoints } = await loadSource();

		assert.throws(
			() => resolveBuildEndpoints(appDir),
			/has no project id string in its id field/,
		);
	});

	it('rejects a CONSTRUCTIVE_NETWORK that would name a path', async () => {
		makeProject(root);
		writeProjectsFixture(root);
		process.env.CONSTRUCTIVE_NETWORK = '../../etc/passwd';

		const { resolveBuildEndpoints } = await loadSource();

		assert.throws(
			() => resolveBuildEndpoints(appDirOf(root)),
			/CONSTRUCTIVE_NETWORK is "\.\.\/\.\.\/etc\/passwd", which is not a valid context name/,
		);
	});

	it('rejects an empty CONSTRUCTIVE_NETWORK', async () => {
		makeProject(root);
		writeProjectsFixture(root);
		process.env.CONSTRUCTIVE_NETWORK = '';

		const { resolveBuildEndpoints } = await loadSource();

		assert.throws(
			() => resolveBuildEndpoints(appDirOf(root)),
			/CONSTRUCTIVE_NETWORK is "", which is not a valid context name/,
		);
	});

	it('fails when CONSTRUCTIVE_STASH_DIR is set but empty', async () => {
		makeProject(root);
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
		makeProject(root);
		makeStore(root);

		const { resolveBuildEndpoints } = await loadSource();
		const resolved = resolveBuildEndpoints(appDirOf(root));

		assert.equal(resolved.network, ENDPOINTS_FIXTURE_NETWORK);
		assert.equal(resolved.data.targets.auth.endpoint, 'https://auth.endpoints-fixture.invalid/graphql');
	});

	it('fails with the store and export steps when nothing supplies the endpoints', async () => {
		makeProject(root);
		writeProjectsFixture(root);
		writeSettingsFixture(root);

		const { resolveBuildEndpoints } = await loadSource();

		assert.throws(
			() => resolveBuildEndpoints(appDirOf(root)),
			/No endpoints for database 00000000-0000-4000-8000-000000000342 on network prod\. Link the database in Constructive Desktop, or run `cnc context export --out node_modules\/\.cache\/constructive\/endpoints\.json`\./,
		);
	});

	it('fails when the network context has no app with the linked database id', async () => {
		makeProject(root);
		const other = endpointsAppFixture();
		other.id = '00000000-0000-4000-8000-000000000999';
		writeContextFixture(root, ENDPOINTS_FIXTURE_NETWORK, other);
		writeProjectsFixture(root);
		writeSettingsFixture(root);
		const appDir = appDirOf(root);

		const { resolveBuildEndpoints } = await loadSource();

		assert.throws(
			() => resolveBuildEndpoints(appDir),
			new RegExp(`No app with database id ${ENDPOINTS_FIXTURE_ID} in the ${ENDPOINTS_FIXTURE_NETWORK} network context`),
		);
		assert.equal(existsSync(cacheFileOf(appDir)), false);
	});

	it('fails when the stored app entry has no target the app reads', async () => {
		makeProject(root);
		const app = endpointsAppFixture();
		app.endpoints = app.endpoints.filter((endpoint) => endpoint.name !== 'storage');
		writeContextFixture(root, ENDPOINTS_FIXTURE_NETWORK, app);
		writeProjectsFixture(root);
		writeSettingsFixture(root);

		const { resolveBuildEndpoints } = await loadSource();

		assert.throws(
			() => resolveBuildEndpoints(appDirOf(root)),
			new RegExp(`The app ${ENDPOINTS_FIXTURE_DATABASE} in the ${ENDPOINTS_FIXTURE_NETWORK} network context has no storage endpoint\\.`),
		);
	});
});
