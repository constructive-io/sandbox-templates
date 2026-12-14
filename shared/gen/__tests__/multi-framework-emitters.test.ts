import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';

import ts from 'typescript';

import { componentsJson } from '../../../scripts/compose-lib.ts';
import { applySpec, type AppSpec } from '../app-spec.ts';
import { emitter as tanstackEmitter } from '../emitters/tanstack.ts';
import { emitter as viteEmitter } from '../emitters/vite.ts';
import { buildMetaModel, parseMetaDocument } from '../meta-ir.ts';

const AGENT_META = join(import.meta.dirname, '__fixtures__', 'agent', 'meta.json');

function agentTables() {
	return parseMetaDocument(JSON.parse(readFileSync(AGENT_META, 'utf8')));
}

describe('multi-framework emitters (vite & tanstack)', () => {
	const spec: AppSpec = {
		version: 1,
		name: 'Agent Workspace',
		tagline: 'Agent threads + Data Rooms',
		backend: { kind: 'blueprint', slug: 'agent' },
		ui: {
			workspace: { scope: 'org' },
			access: ['app', 'org'],
			resources: {
				agent_threads: {
					fields: { entity_id: { default: '$scope:org' } },
					panels: { scope: 'data_room', show: ['members', 'files'] },
				},
			},
		},
	};
	const model = applySpec(buildMetaModel(agentTables()), spec);

	it('vite emitter outputs valid React Router routes, EntityPanels, and STATIC_ROUTES', () => {
		const files = viteEmitter.emit(model);
		const byPath = new Map(files.map((f) => [f.path, f.content]));
		assert.equal(viteEmitter.name, 'vite');
		assert.ok(byPath.has('src/config/app.ts'));
		assert.ok(byPath.has('src/config/scopes.ts'));
		assert.ok(byPath.has('src/resources/index.ts'));
		assert.ok(byPath.has('src/resources/agent-threads.ts'));
		assert.ok(byPath.has('src/pages/dashboard.tsx'));

		const routes = byPath.get('src/routes.generated.tsx') ?? '';
		assert.match(routes, /from 'react-router'/);
		assert.match(routes, /export const STATIC_ROUTES/);
		assert.match(routes, /'\/agent-threads'/);
		assert.match(routes, /'\/agent-threads\/view'/);
		assert.match(routes, /<EntityPanels scope=\{'data_room'\} entityId=\{id\} show=\{\['members', 'files'\]\} \/>/);
		assert.doesNotMatch(routes, /next\/navigation/);

		for (const [path, content] of byPath) {
			const out = ts.transpileModule(content, {
				fileName: path,
				reportDiagnostics: true,
				compilerOptions: { jsx: ts.JsxEmit.Preserve },
			});
			assert.deepEqual(out.diagnostics ?? [], [], path);
		}
	});

	it('tanstack emitter outputs valid TanStack Router route factories, validateSearch, and STATIC_ROUTES', () => {
		const files = tanstackEmitter.emit(model);
		const byPath = new Map(files.map((f) => [f.path, f.content]));
		assert.equal(tanstackEmitter.name, 'tanstack');
		assert.ok(byPath.has('src/resources/agent-threads.ts'));
		assert.ok(byPath.has('src/pages/dashboard.tsx'));

		const routes = byPath.get('src/routes.generated.tsx') ?? '';
		assert.match(routes, /from '@tanstack\/react-router'/);
		assert.match(routes, /export function createResourceRoutes\(parentRoute: AnyRoute\)/);
		assert.match(routes, /validateSearch:/);
		assert.match(routes, /'\/agent-threads'/);
		assert.match(routes, /'\/agent-threads\/view'/);
		assert.match(routes, /<EntityPanels scope=\{'data_room'\} entityId=\{id\} show=\{\['members', 'files'\]\} \/>/);
		assert.doesNotMatch(routes, /next\/navigation/);

		for (const [path, content] of byPath) {
			const out = ts.transpileModule(content, {
				fileName: path,
				reportDiagnostics: true,
				compilerOptions: { jsx: ts.JsxEmit.Preserve },
			});
			assert.deepEqual(out.diagnostics ?? [], [], path);
		}
	});

	it('both emitters handle zero-table models cleanly without unused imports', () => {
		const empty = applySpec(buildMetaModel([]));
		const viteRoutes = viteEmitter.emit(empty).find((f) => f.path === 'src/routes.generated.tsx')?.content ?? '';
		const tsRoutes = tanstackEmitter.emit(empty).find((f) => f.path === 'src/routes.generated.tsx')?.content ?? '';
		assert.match(viteRoutes, /export const resourceRoutes: ReactElement\[\] = \[\];/);
		assert.doesNotMatch(viteRoutes, /from 'react-router'/);
		assert.match(tsRoutes, /export function createResourceRoutes\(_parentRoute: AnyRoute\)/);
		assert.doesNotMatch(tsRoutes, /createRoute/);
	});

	it('componentsJson supports framework-specific rsc and tailwindCss options', () => {
		const nextCfg = componentsJson('https://example.invalid/r/{name}.json');
		assert.equal(nextCfg.rsc, true);
		assert.equal(nextCfg.tailwind.css, 'src/app/globals.css');

		const viteCfg = componentsJson('https://example.invalid/r/{name}.json', { rsc: false, tailwindCss: 'src/index.css' });
		assert.equal(viteCfg.rsc, false);
		assert.equal(viteCfg.tailwind.css, 'src/index.css');
	});
});
