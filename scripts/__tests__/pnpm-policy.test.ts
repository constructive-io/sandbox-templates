import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join, resolve } from 'node:path';
import { describe, it } from 'node:test';

import { check, loadConfig, readConfig, readInventory } from 'pnpm-policy';

const REPO_ROOT = resolve(import.meta.dirname, '../..');
const CONFIG_PATH = join(REPO_ROOT, 'pnpm-policy.yaml');
const POLICY_TARGETS = ['.', 'nextjs/app', 'shared/spa'] as const;
const TEMPLATE_WORKSPACES = ['nextjs/app', 'shared/spa'] as const;

const require = createRequire(import.meta.url);

describe('pnpm-policy supply-chain configuration', () => {
	it('matches all generated pnpm-workspace.yaml files with no drift or expired waivers', () => {
		for (const target of POLICY_TARGETS) {
			const result = check({ cwd: join(REPO_ROOT, target), config: CONFIG_PATH });
			assert.equal(
				result.drifted,
				false,
				`${target}/pnpm-workspace.yaml drifted from pnpm-policy.yaml — run \`pnpm run policy\``,
			);
			assert.deepEqual(result.expired, [], `expired exception waivers in pnpm-policy.yaml`);
			assert.equal(result.ok, true);
		}
	});

	it('claims only first-party scopes and packages present in @constructive-io/pnpm-policy', () => {
		const { config } = loadConfig(CONFIG_PATH);
		const firstParty = readInventory(require.resolve('@constructive-io/pnpm-policy/inventory.json'));
		const knownScopes = new Set(firstParty.scopes);
		const knownPackages = new Set(firstParty.packages);

		const unknownScopes = config.scopes.filter((scope) => !knownScopes.has(scope));
		assert.deepEqual(
			unknownScopes,
			[],
			`scopes not in @constructive-io/pnpm-policy/inventory.json: ${unknownScopes.join(', ')}`,
		);

		const unknownPackages = config.packages.filter((pkg) => !knownPackages.has(pkg));
		assert.deepEqual(
			unknownPackages,
			[],
			`packages not in @constructive-io/pnpm-policy/inventory.json (move third-party entries to exceptions): ${unknownPackages.join(', ')}`,
		);
	});

	it('restricts standing (non-expiring) exceptions to the pinned @constructive-io/pnpm-policy-graphile allowlist', () => {
		const { config } = loadConfig(CONFIG_PATH);
		const graphile = readInventory(require.resolve('@constructive-io/pnpm-policy-graphile/inventory.json'));
		const graphilePackages = new Set(graphile.packages);

		const unexpiringNonGraphile = config.exceptions
			.filter((exception) => !exception.until && !graphilePackages.has(exception.package))
			.map((exception) => exception.package);

		assert.deepEqual(
			unexpiringNonGraphile,
			[],
			`standing exceptions without \`until\` must come from @constructive-io/pnpm-policy-graphile: ${unexpiringNonGraphile.join(', ')}`,
		);
	});

	it('keeps template pnpm-workspace.yaml files identical and aligned with legacy pnpm < 10.26 build lists', () => {
		const { config } = loadConfig(CONFIG_PATH);
		const expectedAllowed = config.allowBuilds.map((entry) => entry.package).sort();
		const expectedIgnored = config.denyBuilds.map((entry) => entry.package).sort();

		const contents = TEMPLATE_WORKSPACES.map((target) =>
			readFileSync(join(REPO_ROOT, target, 'pnpm-workspace.yaml'), 'utf8'),
		);
		assert.equal(contents[0], contents[1], 'nextjs/app/pnpm-workspace.yaml and shared/spa/pnpm-workspace.yaml should match');

		for (const target of TEMPLATE_WORKSPACES) {
			const parsed = readConfig(join(REPO_ROOT, target, 'pnpm-workspace.yaml')) as Record<string, unknown>;
			const onlyBuilt = Array.isArray(parsed.onlyBuiltDependencies)
				? [...(parsed.onlyBuiltDependencies as string[])].sort()
				: [];
			const ignoredBuilt = Array.isArray(parsed.ignoredBuiltDependencies)
				? [...(parsed.ignoredBuiltDependencies as string[])].sort()
				: [];
			assert.deepEqual(onlyBuilt, expectedAllowed, `${target}/pnpm-workspace.yaml onlyBuiltDependencies drifted from allowBuilds`);
			assert.deepEqual(
				ignoredBuilt,
				expectedIgnored,
				`${target}/pnpm-workspace.yaml ignoredBuiltDependencies drifted from denyBuilds`,
			);
		}
	});
});
