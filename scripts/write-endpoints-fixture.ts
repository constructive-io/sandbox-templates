import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

export const ENDPOINTS_FIXTURE_NETWORK = 'prod';
export const ENDPOINTS_FIXTURE_DATABASE = 'app-template-ci';
export const ENDPOINTS_FIXTURE_ID = '00000000-0000-4000-8000-000000000342';
export const ENDPOINTS_FIXTURE_PROJECT = 'Template CI project';
export const ENDPOINTS_FIXTURE_PROJECT_ID = '00000000-0000-4000-8000-000000000343';

function fixtureEndpoint(subdomain: string, role: string): {
	url: string;
	kind: string;
	tags?: string[];
	metadata: { fixture: string };
} {
	return {
		url: `https://${subdomain}.endpoints-fixture.invalid/graphql`,
		kind: 'graphql',
		tags: [`role:${role}`, `sdk:${role}`],
		metadata: { fixture: ENDPOINTS_FIXTURE_DATABASE },
	};
}

/** The endpoints a provisioned database embeds in its project apis item. */
export function endpointsFixture() {
	return [
		{ name: 'admin', ...fixtureEndpoint('admin', 'admin') },
		{ name: 'app', ...fixtureEndpoint('api', 'data') },
		{ name: 'auth', ...fixtureEndpoint('auth', 'auth') },
		{ name: 'storage', ...fixtureEndpoint('storage', 'storage') },
	];
}

/** One apis item: the database a project uses on a network, with the endpoints it embeds. */
export function projectApiFixture(network = ENDPOINTS_FIXTURE_NETWORK, endpoints = endpointsFixture()) {
	return { network, app: ENDPOINTS_FIXTURE_ID, name: ENDPOINTS_FIXTURE_DATABASE, endpoints };
}

/** The project store: one object whose projects list holds the fixture project. */
export function projectStoreFixture(apis = [projectApiFixture()]) {
	return {
		projects: [
			{
				id: ENDPOINTS_FIXTURE_PROJECT_ID,
				name: ENDPOINTS_FIXTURE_PROJECT,
				createdAt: 0,
				scope: { userId: '00000000-0000-4000-8000-000000000001', network: ENDPOINTS_FIXTURE_NETWORK },
				apis,
				desktop: { fixture: true },
			},
		],
	};
}

function writeJson(file: string, value: unknown): string {
	mkdirSync(dirname(file), { recursive: true });
	writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`);
	return file;
}

/** The plane targets a network definition holds. */
function networkTargets(subdomain: string) {
	return Object.fromEntries(
		['api', 'auth', 'modules', 'agent', 'compute'].map((name) => [name, { endpoint: `https://${name}.${subdomain}/graphql` }]),
	);
}

/** Write a network definition to the shared stash's `config/contexts`, as appstash lays it out. */
export function writeContextFixture(
	stashBase: string,
	network = ENDPOINTS_FIXTURE_NETWORK,
	targets = networkTargets('endpoints-fixture.invalid'),
): string {
	const now = new Date(0).toISOString();
	return writeJson(join(stashBase, '.constructive', 'config', 'contexts', `${network}.json`), {
		name: network,
		endpoint: 'https://api.endpoints-fixture.invalid/graphql',
		targets,
		createdAt: now,
		updatedAt: now,
	});
}

/** Write the shared project store that links the fixture project to its database. */
export function writeProjectsFixture(stashBase: string, projects: Record<string, unknown> = projectStoreFixture()): string {
	return writeJson(join(stashBase, '.constructive', 'config', 'projects.json'), projects);
}

/** Write the store's active network context. */
export function writeSettingsFixture(stashBase: string, network = ENDPOINTS_FIXTURE_NETWORK): string {
	return writeJson(join(stashBase, '.constructive', 'config', 'settings.json'), { currentContext: network });
}

async function validateEndpointsFixture(appDir: string): Promise<void> {
	const modulePath = pathToFileURL(join(resolve(appDir), 'endpoints-source.ts')).href;
	type Resolver = (appDir?: string) => { network: string; data: { targets: Record<string, { endpoint: string }> } };
	const { resolveBuildEndpoints } = (await import(modulePath)) as { resolveBuildEndpoints: Resolver };
	const previous = process.env.CONSTRUCTIVE_NETWORK;
	process.env.CONSTRUCTIVE_NETWORK = ENDPOINTS_FIXTURE_NETWORK;
	try {
		const resolved = resolveBuildEndpoints(resolve(appDir));
		if (resolved.network !== ENDPOINTS_FIXTURE_NETWORK) {
			throw new Error(`CONSTRUCTIVE_NETWORK=${ENDPOINTS_FIXTURE_NETWORK} did not select the ${ENDPOINTS_FIXTURE_NETWORK} network.`);
		}
		if (resolved.data.targets.auth?.endpoint !== 'https://auth.endpoints-fixture.invalid/graphql') {
			throw new Error('The build did not read the auth endpoint of the fixture app.');
		}
	} finally {
		if (previous === undefined) delete process.env.CONSTRUCTIVE_NETWORK;
		else process.env.CONSTRUCTIVE_NETWORK = previous;
	}
}

async function main() {
	const appDir = process.argv[2];
	if (!appDir) throw new Error('Usage: node --experimental-strip-types scripts/write-endpoints-fixture.ts <app-dir>');
	const stashBase = process.env.CONSTRUCTIVE_STASH_DIR;
	if (!stashBase) throw new Error('Set CONSTRUCTIVE_STASH_DIR to the stash the build reads.');
	const context = writeContextFixture(resolve(stashBase));
	const projects = writeProjectsFixture(resolve(stashBase));
	writeSettingsFixture(resolve(stashBase));
	const project = writeJson(join(resolve(appDir), '.constructive', 'project.json'), { id: ENDPOINTS_FIXTURE_PROJECT_ID });
	await validateEndpointsFixture(resolve(appDir));
	console.log(`wrote network definition: ${context}`);
	console.log(`wrote project store: ${projects}`);
	console.log(`wrote project file: ${project}`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
	main().catch((error: unknown) => {
		console.error(error instanceof Error ? error.message : String(error));
		process.exit(1);
	});
}
