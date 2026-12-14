// Next.js App Router emitter: resource configs, the registry, list/detail
// routes, the dashboard and the app config. Everything else in the shell is
// hand-written; these files are the part that follows the database.
//
// The app is a static export, so no route has a dynamic segment: a record page
// is the static route `/<resource>/view/` and reads its id from `?id=`.

import type { ScopeFeatures } from '../app-spec.ts';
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
	usesScopes,
} from './_shared.ts';

export { routeSegment, usesScopes };

function listPage(ir: ResourceIR): EmittedFile {
	return emittedFile(
		`src/app/(app)/${routeSegment(ir)}/page.tsx`,
		{ kind: 'page', resource: ir.name },
		`import { ResourcePage } from '@/components/ui/resource-kit';

export default function ${componentName(ir, 'Page')}() {
	return <ResourcePage resource={${quote(ir.name)}} />;
}
`,
	);
}

function detailPage(ir: ResourceIR, panels: ScopeFeatures['panels'][string] | undefined): EmittedFile {
	// An entity's record page also shows its members and files, inside the page's frame.
	const record = panels
		? `<RecordDetail resource={${quote(ir.name)}} id={id}>
			<EntityPanels scope={${quote(panels.scope)}} entityId={id} show={${tsLiteral(panels.show)}} />
		</RecordDetail>`
		: `<RecordDetail resource={${quote(ir.name)}} id={id} />`;
	return emittedFile(
		`src/app/(app)/${routeSegment(ir)}/view/page.tsx`,
		{ kind: 'page', resource: ir.name },
		`'use client';

import { Suspense } from 'react';
import { redirect, useSearchParams } from 'next/navigation';

${panels ? "import { EntityPanels } from '@/components/entity-panels';\n" : ''}import { RecordDetail } from '@/components/ui/resource-kit';

function ${componentName(ir, 'Record')}() {
	const id = useSearchParams().get('id');
	if (!id) redirect(${quote(`/${routeSegment(ir)}`)});
	return ${record};
}

export default function ${componentName(ir, 'DetailPage')}() {
	return (
		<Suspense>
			<${componentName(ir, 'Record')} />
		</Suspense>
	);
}
`,
	);
}

export const emitter: Emitter = {
	name: 'nextjs',
	pruneRoots: ['src/resources', 'src/app/(app)'],
	// Route types and the page validator Next writes for dev and build; stale after a route is removed.
	derivedPaths: ['.next/types', '.next/dev/types'],
	sdkInputTypes: 'src/graphql/sdk/app/orm/input-types.ts',
	route: (ir) => `/${routeSegment(ir)}`,
	emit(model) {
		const relationLabels = relationLabelsOf(model);
		return [
			appConfigModule(model),
			scopesModule(model),
			registryModule(model),
			dashboardPageModule(model, 'src/app/(app)/page.tsx', { useClient: true }),
			...model.resources.flatMap((ir) => [
				resourceModule(ir, relationLabels),
				listPage(ir),
				detailPage(ir, model.scopes.panels[ir.name]),
			]),
		];
	},
};
