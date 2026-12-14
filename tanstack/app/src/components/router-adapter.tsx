import * as React from 'react';
import { useRouter, useRouterState } from '@tanstack/react-router';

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
	return (
		<a
			href={href}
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
					isExternalHref(href)
				) {
					return;
				}
				event.preventDefault();
				void router.navigate({ href });
			}}
			{...props}
		/>
	);
}

export function useAppNavigate() {
	const router = useRouter();
	return React.useMemo(
		() => ({
			push: (href: string) => void router.navigate({ href }),
			replace: (href: string) => void router.navigate({ href, replace: true }),
		}),
		[router],
	);
}

export function useAppPathname(): string {
	return useRouterState({ select: (state) => state.location.pathname });
}

export function useAppSearchParams(): URLSearchParams {
	const searchStr = useRouterState({ select: (state) => state.location.searchStr });
	return React.useMemo(() => new URLSearchParams(searchStr), [searchStr]);
}
