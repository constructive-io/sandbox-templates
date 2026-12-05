import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

export const ENDPOINTS_FIXTURE_NETWORK = 'prod';
export const ENDPOINTS_FIXTURE_DATABASE = 'app-template-ci';
export const ENDPOINTS_FIXTURE_ID = '00000000-0000-4000-8000-000000000342';

type EndpointTargetData = {
	url: string;
	kind?: string;
	tags?: string[];
	metadata?: Record<string, unknown>;
};

type EndpointApp = {
	id: string;
	name: string;
	endpoints: ({ name: string } & EndpointTargetData)[];
};

type EndpointContext = {
	name: string;
	endpoint: string;
	apps: EndpointApp[];
	createdAt: string;
	updatedAt: string;
};

type ResolveBuildEndpoints = (appDir?: string) => {
	network: string;
	data: { targets: Record<string, { endpoint: string }> };
	cachePath: string;
};

function fixtureEndpoint(subdomain: string, role: string): EndpointTargetData {
	return {
		url: `https://${subdomain}.endpoints-fixture.invalid/graphql`,
		kind: 'graphql',
		tags: [`role:${role}`, `sdk:${role}`],
		metadata: { fixture: ENDPOINTS_FIXTURE_DATABASE },
	};
}

/** The app entry a build reads, as `provision_database` stores it in a network context. */
export function endpointsAppFixture(): EndpointApp {
	return {
		id: ENDPOINTS_FIXTURE_ID,
		name: ENDPOINTS_FIXTURE_DATABASE,
		endpoints: [
			{ name: 'admin', ...fixtureEndpoint('admin', 'admin') },
			{ name: 'app', ...fixtureEndpoint('api', 'data') },
			{ name: 'auth', ...fixtureEndpoint('auth', 'auth') },
			{ name: 'storage', ...fixtureEndpoint('storage', 'storage') },
		],
	};
}

/** A network context holding the fixture app. */
export function endpointContextFixture(
	network = ENDPOINTS_FIXTURE_NETWORK,
	app = endpointsAppFixture(),
): EndpointContext {
	const now = new Date(0).toISOString();
	return {
		name: network,
		endpoint: 'https://api.endpoints-fixture.invalid/graphql',
		apps: [app],
		createdAt: now,
		updatedAt: now,
	};
}

/** Write a network context to the shared stash's `config/contexts`, as appstash lays it out. */
export function writeContextFixture(
	stashBase: string,
	network = ENDPOINTS_FIXTURE_NETWORK,
	app = endpointsAppFixture(),
): string {
	const directory = join(stashBase, '.constructive', 'config', 'contexts');
	mkdirSync(directory, { recursive: true });
	const file = join(directory, `${network}.json`);
	writeFileSync(file, `${JSON.stringify(endpointContextFixture(network, app), null, 2)}\n`);
	return file;
}

export function writeEndpointsFixture(stashBase: string): string {
	return writeContextFixture(stashBase);
}

/** The database binding the app's build reads, as the desktop writes it. */
export function writeProjectBindingFixture(appDir: string): string {
	const directory = join(appDir, '.constructive');
	mkdirSync(directory, { recursive: true });
	const file = join(directory, 'project.json');
	writeFileSync(
		file,
		`${JSON.stringify(
			{
				backend: 'https://api.endpoints-fixture.invalid/graphql',
				database: { id: ENDPOINTS_FIXTURE_ID, name: ENDPOINTS_FIXTURE_DATABASE },
			},
			null,
			2,
		)}\n`,
	);
	return file;
}

export async function validateEndpointsFixture(appDir: string): Promise<void> {
	const modulePath = pathToFileURL(join(resolve(appDir), 'endpoints-source.ts')).href;
	const { resolveBuildEndpoints } = (await import(modulePath)) as { resolveBuildEndpoints: ResolveBuildEndpoints };
	const previous = process.env.CONSTRUCTIVE_NETWORK;
	process.env.CONSTRUCTIVE_NETWORK = ENDPOINTS_FIXTURE_NETWORK;
	try {
		const resolved = resolveBuildEndpoints(resolve(appDir));
		if (resolved.network !== ENDPOINTS_FIXTURE_NETWORK) {
			throw new Error(`CONSTRUCTIVE_NETWORK=${ENDPOINTS_FIXTURE_NETWORK} did not select the ${ENDPOINTS_FIXTURE_NETWORK} network.`);
		}
		if (resolved.data.targets.auth?.endpoint !== 'https://auth.endpoints-fixture.invalid/graphql') {
			throw new Error(`The build did not read the auth endpoint of the fixture app.`);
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
	const file = writeEndpointsFixture(resolve(stashBase));
	const binding = writeProjectBindingFixture(resolve(appDir));
	await validateEndpointsFixture(resolve(appDir));
	console.log(`wrote endpoint fixture: ${file}`);
	console.log(`wrote project binding: ${binding}`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
	main().catch((error: unknown) => {
		console.error(error instanceof Error ? error.message : String(error));
		process.exit(1);
	});
}
