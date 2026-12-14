import * as React from 'react';

import { useSession } from '@/lib/auth/session';
import { ResourceKitProvider } from '@/components/ui/resource-kit';
import { AppShell } from '@/components/app-shell';
import { ApprovalGate } from '@/components/approval-gate';
import { AppErrorBoundary } from '@/components/error-boundary';
import { useResourceRouter } from '@/components/resource-router';
import { useAppNavigate, useAppPathname } from '@/components/router-adapter';
import { ScopeFeaturesProvider } from '@/components/scope-features';
import { resourceIcons, resources } from '@/resources';

/** Everything under the app layout needs a session; without one, go sign in and come back. */
export function AppLayout({ children }: { children: React.ReactNode }) {
	const session = useSession();
	const router = useAppNavigate();
	const pathname = useAppPathname() || '/';
	const resourceRouter = useResourceRouter();

	React.useEffect(() => {
		if (session.status !== 'anonymous') return;
		const clean = pathname.replace(/(.)\/$/, '$1');
		const back = `${clean}${window.location.search}`;
		router.replace(back === '/' ? '/sign-in' : `/sign-in?next=${encodeURIComponent(back)}`);
	}, [session.status, pathname, router]);

	if (session.status !== 'authenticated') return <div className='h-dvh bg-background' />;

	return (
		<ApprovalGate>
			<ScopeFeaturesProvider>
				<ResourceKitProvider router={resourceRouter} resources={resources} icons={resourceIcons}>
					<AppShell>
						<AppErrorBoundary>{children}</AppErrorBoundary>
					</AppShell>
				</ResourceKitProvider>
			</ScopeFeaturesProvider>
		</ApprovalGate>
	);
}
