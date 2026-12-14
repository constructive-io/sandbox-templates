// Vite + TanStack Router emitter: resource configs, the registry, dashboard,
// app config, and a type-safe TanStack Router route tree extension
// (`src/routes.generated.tsx`) plus `STATIC_ROUTES` for per-route HTML export.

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

function resourceRouteBlocks(ir: ResourceIR, panels: ScopeFeatures['panels'][string] | undefined): string {
	const seg = routeSegment(ir);
	const listName = componentName(ir, 'ListRoute');
	const detailName = componentName(ir, 'DetailRoute');
	const detailViewName = componentName(ir, 'DetailView');
	const record = panels
		? `<RecordDetail resource={${quote(ir.name)}} id={id}>
				<EntityPanels scope={${quote(panels.scope)}} entityId={id} show={${tsLiteral(panels.show)}} />
			</RecordDetail>`
		: `<RecordDetail resource={${quote(ir.name)}} id={id} />`;

	return `\tconst ${listName} = createRoute({
		getParentRoute: () => parentRoute,
		path: ${quote(`/${seg}`)},
		component: function ${componentName(ir, 'Page')}() {
			return <ResourcePage resource={${quote(ir.name)}} />;
		},
	});
	const ${detailName} = createRoute({
		getParentRoute: () => parentRoute,
		path: ${quote(`/${seg}/view`)},
		validateSearch: (search: Record<string, unknown>): { id?: string } => ({
			id: typeof search.id === 'string' && search.id ? search.id : undefined,
		}),
		component: function ${detailViewName}() {
			const { id } = ${detailName}.useSearch();
			if (!id) return <Navigate to={${quote(`/${seg}`)}} replace />;
			return ${record};
		},
	});`;
}

function routesModule(model: AppModel): EmittedFile {
	const hasResources = model.resources.length > 0;
	const hasPanels = model.resources.some((ir) => Boolean(model.scopes.panels[ir.name]));
	const staticRoutes = staticRoutePathsOf(model);

	const imports = hasResources
		? [
				`import { type AnyRoute, createRoute, Navigate } from '@tanstack/react-router';`,
				'',
				hasPanels ? `import { EntityPanels } from '@/components/entity-panels';` : null,
				`import { RecordDetail, ResourcePage } from '@/components/ui/resource-kit';`,
			].filter((line): line is string => line !== null)
		: [`import type { AnyRoute } from '@tanstack/react-router';`];

	const blocks = model.resources.map((ir) => resourceRouteBlocks(ir, model.scopes.panels[ir.name])).join('\n');
	const routeVars = model.resources.flatMap((ir) => [
		componentName(ir, 'ListRoute'),
		componentName(ir, 'DetailRoute'),
	]);

	const factoryBody = hasResources
		? `${blocks}\n\treturn [${routeVars.join(', ')}];`
		: `\treturn [];`;

	return emittedFile(
		'src/routes.generated.tsx',
		{ kind: 'registry' },
		`${imports.join('\n')}

/** Every static route emitted for per-route HTML stubs and verification. */
export const STATIC_ROUTES: readonly string[] = ${tsLiteral(staticRoutes)};

export function createResourceRoutes(${hasResources ? 'parentRoute' : '_parentRoute'}: AnyRoute): AnyRoute[] {
${factoryBody}
}
`,
	);
}

export const emitter: Emitter = {
	name: 'tanstack',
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
