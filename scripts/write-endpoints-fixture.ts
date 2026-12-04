import { mkdirSync, writeFileSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

export const ENDPOINTS_FIXTURE_ENVIRONMENT = 'prod';
export const ENDPOINTS_FIXTURE_NAME = 'app-template-ci';

type EndpointTargetData = {
	endpoint: string;
	kind?: string;
	tags?: string[];
	metadata?: Record<string, unknown>;
};

type EndpointFixture = {
	name: string;
	endpoint: string;
	targets: Record<string, EndpointTargetData>;
};

type ReadEndpointsFile = (appDir?: string) => { name: string; path: string };

async function loadReadEndpointsFile(appDir: string): Promise<ReadEndpointsFile> {
	const modulePath = pathToFileURL(join(resolve(appDir), 'endpoints-file.ts')).href;
	const module = (await import(modulePath)) as { readEndpointsFile: ReadEndpointsFile };
	return module.readEndpointsFile;
}

function fixtureTarget(subdomain: string, role: string, sdk: string) {
	return {
		endpoint: `https://${subdomain}.endpoints-fixture.invalid/graphql`,
		kind: 'graphql',
		tags: [`role:${role}`, `sdk:${sdk}`],
		metadata: { fixture: ENDPOINTS_FIXTURE_NAME },
	};
}

export function endpointsFixture(): EndpointFixture {
	return {
		name: ENDPOINTS_FIXTURE_ENVIRONMENT,
		endpoint: 'https://api.endpoints-fixture.invalid/graphql',
		targets: {
			admin: fixtureTarget('admin', 'admin', 'admin'),
			app: fixtureTarget('api', 'data', 'app'),
			auth: fixtureTarget('auth', 'auth', 'auth'),
			storage: fixtureTarget('storage', 'storage', 'storage'),
		},
	};
}

export function writeEndpointsFixture(appDir: string): string {
	const directory = join(appDir, '.constructive', 'endpoints');
	mkdirSync(directory, { recursive: true });
	const file = join(directory, `${ENDPOINTS_FIXTURE_ENVIRONMENT}.json`);
	writeFileSync(file, `${JSON.stringify(endpointsFixture(), null, 2)}\n`);
	return file;
}

export async function validateEndpointsFixture(appDir: string): Promise<void> {
	const readEndpointsFile = await loadReadEndpointsFile(appDir);
	const previous = process.env.CONSTRUCTIVE_ENV;
	process.env.CONSTRUCTIVE_ENV = ENDPOINTS_FIXTURE_ENVIRONMENT;
	try {
		const file = readEndpointsFile(appDir);
		if (file.name !== ENDPOINTS_FIXTURE_ENVIRONMENT || basename(file.path) !== `${ENDPOINTS_FIXTURE_ENVIRONMENT}.json`) {
			throw new Error(`CONSTRUCTIVE_ENV=${ENDPOINTS_FIXTURE_ENVIRONMENT} did not select ${ENDPOINTS_FIXTURE_ENVIRONMENT}.json.`);
		}
	} finally {
		if (previous === undefined) delete process.env.CONSTRUCTIVE_ENV;
		else process.env.CONSTRUCTIVE_ENV = previous;
	}
}

async function main() {
	const appDir = process.argv[2];
	if (!appDir) throw new Error('Usage: node --experimental-strip-types scripts/write-endpoints-fixture.ts <app-dir>');
	const file = writeEndpointsFixture(resolve(appDir));
	await validateEndpointsFixture(resolve(appDir));
	console.log(`wrote endpoint fixture: ${file}`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
	main().catch((error: unknown) => {
		console.error(error instanceof Error ? error.message : String(error));
		process.exit(1);
	});
}
