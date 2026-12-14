import * as React from 'react';
import { Link, useLocation, useNavigate, useSearchParams } from 'react-router';

export function RouterLink({ href, ...props }: Omit<React.ComponentProps<'a'>, 'href'> & { href: string }) {
	return <Link to={href} {...props} />;
}

export function useAppNavigate() {
	const navigate = useNavigate();
	return React.useMemo(
		() => ({
			push: (href: string) => void navigate(href),
			replace: (href: string) => void navigate(href, { replace: true }),
		}),
		[navigate],
	);
}

export function useAppPathname(): string {
	return useLocation().pathname;
}

export function useAppSearchParams(): URLSearchParams {
	const [params] = useSearchParams();
	return params;
}
