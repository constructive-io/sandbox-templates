import * as React from 'react';

import { nextPath } from '@/lib/auth/next-path';
import { useSession } from '@/lib/auth/session';
import { AuthLayout } from '@/components/ui/auth-pages';
import { RouterLink, useAppNavigate, useAppPathname } from '@/components/router-adapter';
import { appConfig } from '@/config/app';

const SIGNED_OUT_ONLY = new Set(['/sign-in', '/sign-up']);

export function AuthGroupLayout({ children }: { children: React.ReactNode }) {
	const session = useSession();
	const router = useAppNavigate();
	const pathname = (useAppPathname() || '').replace(/(.)\/$/, '$1');

	React.useEffect(() => {
		if (session.status === 'authenticated' && SIGNED_OUT_ONLY.has(pathname)) {
			router.replace(nextPath(new URLSearchParams(window.location.search).get('next')));
		}
	}, [session.status, pathname, router]);

	return (
		<AuthLayout
			brand={{ name: appConfig.name, href: '/' }}
			footer={appConfig.tagline || undefined}
			linkComponent={RouterLink}
		>
			{children}
		</AuthLayout>
	);
}
