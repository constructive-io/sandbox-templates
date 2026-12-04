import assert from 'node:assert/strict';
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, it } from 'node:test';

import { endpointsFixture, validateEndpointsFixture, writeEndpointsFixture } from '../write-endpoints-fixture.ts';

type ReadEndpointsFile = (appDir?: string) => {
	name: string;
	path: string;
	data: { targets: Record<string, { endpoint: string }> };
};

type EndpointRegistryModule = {
	createEndpointRegistry: (targetNames: readonly string[], context: unknown) => { endpoint: (target: string) => string };
};

async function loadEndpointsFile() {
	const modulePath = new URL('../../nextjs/app/endpoints-file.ts', import.meta.url).href;
	return (await import(modulePath)) as { readEndpointsFile: ReadEndpointsFile };
}

async function loadEndpointRegistry() {
	const modulePath = new URL('../../nextjs/app/src/graphql/sdk/endpoint-registry.ts', import.meta.url).href;
	return (await import(modulePath)) as EndpointRegistryModule;
}

function restoreEnvironment(value: string | undefined) {
	if (value === undefined) delete process.env.CONSTRUCTIVE_ENV;
	else process.env.CONSTRUCTIVE_ENV = value;
}

describe('the endpoint environment fixture', () => {
	it('writes prod.json, and CONSTRUCTIVE_ENV=prod selects it', async () => {
		const directory = mkdtempSync(join(tmpdir(), 'endpoints-fixture-'));
		const previous = process.env.CONSTRUCTIVE_ENV;
		try {
			cpSync(fileURLToPath(new URL('../../nextjs/app/endpoints-file.ts', import.meta.url)), join(directory, 'endpoints-file.ts'));
			const written = writeEndpointsFixture(directory);
			assert.equal(basename(written), 'prod.json');

			const local = { ...endpointsFixture(), name: 'local' };
			writeFileSync(join(directory, '.constructive', 'endpoints', 'local.json'), `${JSON.stringify(local)}\n`);
			process.env.CONSTRUCTIVE_ENV = 'prod';

			const { readEndpointsFile } = await loadEndpointsFile();
			const selected = readEndpointsFile(directory);
			assert.equal(selected.name, 'prod');
			assert.equal(basename(selected.path), 'prod.json');
			assert.match(selected.data.targets.auth.endpoint, /endpoints-fixture\.invalid/);
			await validateEndpointsFixture(directory);

			const data = JSON.parse(readFileSync(written, 'utf8')) as ReturnType<typeof endpointsFixture>;
			assert.equal(data.targets.auth.metadata?.fixture, 'app-template-ci');
		} finally {
			restoreEnvironment(previous);
			rmSync(directory, { recursive: true, force: true });
		}
	});
});

describe('the endpoint registry copy', () => {
	const validContext = () => ({
		name: 'prod',
		endpoint: 'https://api.endpoints-fixture.invalid/graphql',
		targets: { auth: { endpoint: 'https://auth.endpoints-fixture.invalid/graphql' } },
	});

	it('accepts a string endpoint', async () => {
		const { createEndpointRegistry } = await loadEndpointRegistry();
		const endpoints = createEndpointRegistry(['auth'], validContext());
		assert.equal(endpoints.endpoint('auth'), 'https://auth.endpoints-fixture.invalid/graphql');
	});

	it('rejects a non-string endpoint', async () => {
		const { createEndpointRegistry } = await loadEndpointRegistry();
		const context = validContext();
		(context.targets.auth as { endpoint: unknown }).endpoint = 42;
		assert.throws(() => createEndpointRegistry(['auth'], context), /have no usable auth target/);
	});

	it('rejects a malformed endpoint outside the SDK targets', async () => {
		const { createEndpointRegistry } = await loadEndpointRegistry();
		const context = {
			name: 'prod',
			endpoint: 'https://api.endpoints-fixture.invalid/graphql',
			targets: {
				auth: { endpoint: 'https://auth.endpoints-fixture.invalid/graphql' },
				storage: { endpoint: 42 },
			},
		};
		assert.throws(() => createEndpointRegistry(['auth'], context), /have no usable storage target/);
	});

	it('keeps the missing-target error', async () => {
		const { createEndpointRegistry } = await loadEndpointRegistry();
		const context = {
			name: 'prod',
			endpoint: 'https://api.endpoints-fixture.invalid/graphql',
			targets: {},
		};
		assert.throws(() => createEndpointRegistry(['auth'], context), /The endpoints of "prod" have no auth target/);
	});
});
