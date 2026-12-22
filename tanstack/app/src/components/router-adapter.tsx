import * as React from 'react';
import { useRouter, useRouterState } from '@tanstack/react-router';

import { scopeFeatures } from '@/config/scopes';
import { orgHref, splitOrgPath } from '@/lib/org-path';

/** Whether the URL names the active organization (`/<orgId>/…`): apps with a workspace switcher. */
export const orgRouted = scopeFeatures.workspace !== null;

const orgOf = (pathname: string) => (orgRouted ? splitOrgPath(pathname).orgId : null);

function isExternalHref(href: string): boolean {
	return /^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(href) || href.startsWith('//');
}

export function RouterLink({
	href,
	onClick,
	target,
	...props
}: Omit<React.ComponentProps<'a'>, 'href'> & { href: string }) {
	const router = useRouter();
	const to = orgHref(href, useAppOrgId());
	return (
		<a
			href={to}
			target={target}
			onClick={(event) => {
				onClick?.(event);
				if (
					event.defaultPrevented ||
					event.button !== 0 ||
					event.metaKey ||
					event.altKey ||
					event.ctrlKey ||
					event.shiftKey ||
					(target && target !== '_self') ||
					isExternalHref(to)
				) {
					return;
				}
				event.preventDefault();
				void router.navigate({ href: to });
			}}
			{...props}
		/>
	);
}

export function useAppNavigate() {
	const router = useRouter();
	return React.useMemo(
		() => ({
			push: (href: string) => void router.navigate({ href: orgHref(href, orgOf(router.state.location.pathname)) }),
			replace: (href: string) =>
				void router.navigate({ href: orgHref(href, orgOf(router.state.location.pathname)), replace: true }),
		}),
		[router],
	);
}

/** The path under the organization: `/deals/view/` at `/<orgId>/deals/view/`. */
export function useAppPathname(): string {
	return useRouterState({
		select: (state) => (orgRouted ? splitOrgPath(state.location.pathname).path : state.location.pathname),
	});
}

/** The organization the URL names; null outside one or in an app without a workspace switcher. */
export function useAppOrgId(): string | null {
	return useRouterState({ select: (state) => orgOf(state.location.pathname) });
}

export function useAppSearchParams(): URLSearchParams {
	const searchStr = useRouterState({ select: (state) => state.location.searchStr });
	return React.useMemo(() => new URLSearchParams(searchStr), [searchStr]);
}
