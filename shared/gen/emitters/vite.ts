// Vite + React Router emitter: resource configs, the registry, the dashboard,
// app config, and a single generated route table (`src/routes.generated.tsx`)
// plus static route manifest (`STATIC_ROUTES`) used for per-route HTML export.

import type { AppModel, ScopeFeatures } from '../app-spec.ts';
import type { EmittedFile, Emitter } from '../emitter.ts';
import type { ResourceIR } from '../meta-ir.ts';
import { quote, tsLiteral } from '../ts-literal.ts';
import {
	appConfigModule,
	componentName,
	dashboardPageModule,
	emittedFile,
	registryModule,
	relationLabelsOf,
	resourceModule,
	routeSegment,
	scopesModule,
	staticRoutePathsOf,
	usesScopes,
} from './_shared.ts';

export { routeSegment, usesScopes };

function detailComponent(ir: ResourceIR, panels: ScopeFeatures['panels'][string] | undefined): string {
	const name = componentName(ir, 'DetailPage');
	const seg = routeSegment(ir);
	const record = panels
		? `<RecordDetail resource={${quote(ir.name)}} id={id}>
			<EntityPanels scope={${quote(panels.scope)}} entityId={id} show={${tsLiteral(panels.show)}} />
		</RecordDetail>`
		: `<RecordDetail resource={${quote(ir.name)}} id={id} />`;
	return `function ${name}() {
	const [params] = useSearchParams();
	const id = params.get('id');
	if (!id) return <Navigate to={${quote(`/${seg}`)}} replace />;
	return ${record};
}`;
}

function routesModule(model: AppModel): EmittedFile {
	const hasResources = model.resources.length > 0;
	const hasPanels = model.resources.some((ir) => Boolean(model.scopes.panels[ir.name]));
	const staticRoutes = staticRoutePathsOf(model);

	const imports = hasResources
		? [
				`import type { ReactElement } from 'react';`,
				`import { Navigate, Route, useSearchParams } from 'react-router';`,
				'',
				hasPanels ? `import { EntityPanels } from '@/components/entity-panels';` : null,
				`import { RecordDetail, ResourcePage } from '@/components/ui/resource-kit';`,
			].filter((line): line is string => line !== null)
		: [`import type { ReactElement } from 'react';`];

	const details = model.resources.map((ir) => detailComponent(ir, model.scopes.panels[ir.name])).join('\n\n');

	const routeEntries = model.resources.flatMap((ir) => {
		const seg = routeSegment(ir);
		const detailName = componentName(ir, 'DetailPage');
		return [
			`\t<Route key=${quote(`${ir.name}-list`)} path=${quote(seg)} element={<ResourcePage resource={${quote(ir.name)}} />} />,`,
			`\t<Route key=${quote(`${ir.name}-view`)} path=${quote(`${seg}/view`)} element={<${detailName} />} />,`,
		];
	});

	const routesExport = hasResources
		? `export const resourceRoutes: ReactElement[] = [\n${routeEntries.join('\n')}\n];`
		: `export const resourceRoutes: ReactElement[] = [];`;

	return emittedFile(
		'src/routes.generated.tsx',
		{ kind: 'registry' },
		`${imports.join('\n')}

/** Every static route emitted for per-route HTML stubs and verification. */
export const STATIC_ROUTES: readonly string[] = ${tsLiteral(staticRoutes)};
${details ? `\n${details}\n` : ''}
${routesExport}
`,
	);
}

export const emitter: Emitter = {
	name: 'vite',
	pruneRoots: ['src/resources'],
	derivedPaths: [],
	sdkInputTypes: 'src/graphql/sdk/app/orm/input-types.ts',
	route: (ir) => `/${routeSegment(ir)}`,
	emit(model) {
		const relationLabels = relationLabelsOf(model);
		return [
			appConfigModule(model),
			scopesModule(model),
			registryModule(model),
			dashboardPageModule(model, 'src/pages/dashboard.tsx', { useClient: false }),
			routesModule(model),
			...model.resources.map((ir) => resourceModule(ir, relationLabels)),
		];
	},
};
