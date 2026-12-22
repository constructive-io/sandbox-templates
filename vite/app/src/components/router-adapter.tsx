import * as React from 'react';
import { Link, useLocation, useNavigate, useSearchParams } from 'react-router';

import { scopeFeatures } from '@/config/scopes';
import { orgHref, splitOrgPath } from '@/lib/org-path';

/** Whether the URL names the active organization (`/<orgId>/…`): apps with a workspace switcher. */
export const orgRouted = scopeFeatures.workspace !== null;

const orgOf = (pathname: string) => (orgRouted ? splitOrgPath(pathname).orgId : null);

export function RouterLink({ href, ...props }: Omit<React.ComponentProps<'a'>, 'href'> & { href: string }) {
	return <Link to={orgHref(href, useAppOrgId())} {...props} />;
}

export function useAppNavigate() {
	const navigate = useNavigate();
	const orgId = useAppOrgId();
	return React.useMemo(
		() => ({
			push: (href: string) => void navigate(orgHref(href, orgId)),
			replace: (href: string) => void navigate(orgHref(href, orgId), { replace: true }),
		}),
		[navigate, orgId],
	);
}

/** The path under the organization: `/deals/view/` at `/<orgId>/deals/view/`. */
export function useAppPathname(): string {
	const { pathname } = useLocation();
	return orgRouted ? splitOrgPath(pathname).path : pathname;
}

/** The organization the URL names; null outside one or in an app without a workspace switcher. */
export function useAppOrgId(): string | null {
	return orgOf(useLocation().pathname);
}

export function useAppSearchParams(): URLSearchParams {
	const [params] = useSearchParams();
	return params;
}
