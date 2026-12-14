import * as React from 'react';

import type { ResourceRouter } from '@/components/ui/resource-kit';
import { RouterLink, useAppNavigate } from '@/components/router-adapter';
import { resourcePaths } from '@/resources';

export { RouterLink };

const listHref = (resource: string) => resourcePaths[resource] ?? `/${resource}`;

/** resource-kit's router over the active SPA router (React Router or TanStack Router). */
export function useResourceRouter(): ResourceRouter {
	const nav = useAppNavigate();
	return React.useMemo(
		() => ({
			Link: RouterLink,
			navigate: (href: string) => nav.push(href),
			listHref,
			detailHref: (resource: string, id: string) => `${listHref(resource)}/view/?id=${encodeURIComponent(id)}`,
		}),
		[nav],
	);
}
