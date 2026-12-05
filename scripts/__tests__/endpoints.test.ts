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

describe('the build endpoints', () => {
	let root: string;
	let previousStash: string | undefined;
	let previousNetwork: string | undefined;

	beforeEach(() => {
		root = mkdtempSync(join(tmpdir(), 'endpoints-source-'));
		previousStash = process.env.CONSTRUCTIVE_STASH_DIR;
		previousNetwork = process.env.CONSTRUCTIVE_NETWORK;
		process.env.CONSTRUCTIVE_STASH_DIR = root;
		delete process.env.CONSTRUCTIVE_NETWORK;
	});

	afterEach(() => {
		if (previousStash === undefined) delete process.env.CONSTRUCTIVE_STASH_DIR;
		else process.env.CONSTRUCTIVE_STASH_DIR = previousStash;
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

	it('reads the only app of a named network when the project is unbound', async () => {
		makeProject(root, {});
		writeEndpointsFixture(root);
		process.env.CONSTRUCTIVE_NETWORK = ENDPOINTS_FIXTURE_NETWORK;

		const { resolveBuildEndpoints } = await loadSource();
		const resolved = resolveBuildEndpoints(appDirOf(root));

		assert.equal(resolved.network, ENDPOINTS_FIXTURE_NETWORK);
		assert.equal(resolved.data.targets.app.endpoint, 'https://api.endpoints-fixture.invalid/graphql');
	});

	it('uses a pre-supplied cache file when the store has no entry', async () => {
		makeProject(root, { backend, database: { id: ENDPOINTS_FIXTURE_ID, name: ENDPOINTS_FIXTURE_DATABASE } });
		const appDir = appDirOf(root);
		const cachePath = join(appDir, '.next', 'cache', 'constructive', 'endpoints.json');
		mkdirSync(join(appDir, '.next', 'cache', 'constructive'), { recursive: true });
		const supplied = {
			name: 'ci',
			endpoint: 'https://api.exported-fixture.invalid/graphql',
			targets: Object.fromEntries(
				['app', 'auth', 'admin', 'storage'].map((name) => [
					name,
					{ endpoint: `https://${name}.exported-fixture.invalid/graphql` },
				]),
			),
		};
		writeFileSync(cachePath, `${JSON.stringify(supplied)}\n`);

		const { resolveBuildEndpoints } = await loadSource();
		const resolved = resolveBuildEndpoints(appDir);

		assert.equal(resolved.network, 'ci');
		assert.equal(resolved.data.targets.auth.endpoint, 'https://auth.exported-fixture.invalid/graphql');
	});

	it('fails with the store and export steps when nothing supplies the endpoints', async () => {
		makeProject(root, { backend, database: { id: ENDPOINTS_FIXTURE_ID, name: ENDPOINTS_FIXTURE_DATABASE } });

		const { resolveBuildEndpoints } = await loadSource();

		assert.throws(
			() => resolveBuildEndpoints(appDirOf(root)),
			/No endpoints for database app-template-ci on network \(unknown\)\. Link the database in Constructive Desktop, or run `cnc context export --out \.next\/cache\/constructive\/endpoints\.json`\./,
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
