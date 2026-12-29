'use client';

import * as React from 'react';
import { PageContextScope } from '@constructive-io/data/page-context';
import { usePathname, useRouter } from 'next/navigation';

import { useWorkspaceOrNull } from '@/blocks/scope-access/workspace';
import { useSession } from '@/lib/auth/session';
import { runtimeDatabaseId } from '@/lib/runtime/config';
import { ResourceKitProvider } from '@/components/ui/resource-kit';
import { AppShell } from '@/components/app-shell';
import { ApprovalGate } from '@/components/approval-gate';
import { ScopeFeaturesProvider } from '@/components/scope-features';
import { useResourceRouter } from '@/components/resource-router';
import { resourceIcons, resources } from '@/resources';

/** The active organization, when the app has a workspace switcher on one; null for personal/no workspace. */
function PageContextBoundary({ children }: { children: React.ReactNode }) {
	const workspace = useWorkspaceOrNull();
	const active = workspace?.active;
	const orgId = active && !active.personal ? active.id : null;
	return (
		<PageContextScope api='app' databaseId={runtimeDatabaseId ?? undefined} orgId={orgId ?? undefined}>
			{children}
		</PageContextScope>
	);
}

/** Everything under (app) needs a session; without one, go sign in and come back. */
export default function AppLayout({ children }: { children: React.ReactNode }) {
	const session = useSession();
	const router = useRouter();
	const pathname = usePathname() ?? '/';
	const resourceRouter = useResourceRouter();

	React.useEffect(() => {
		if (session.status !== 'anonymous') return;
		// A record page's id is in the query, so the way back keeps it.
		const back = `${pathname}${window.location.search}`;
		router.replace(back === '/' ? '/sign-in' : `/sign-in?next=${encodeURIComponent(back)}`);
	}, [session.status, pathname, router]);

	if (session.status !== 'authenticated') return <div className='h-dvh bg-background' />;

	return (
		<ApprovalGate>
			<ScopeFeaturesProvider>
				<PageContextBoundary>
					<ResourceKitProvider router={resourceRouter} resources={resources} icons={resourceIcons}>
						<AppShell>{children}</AppShell>
					</ResourceKitProvider>
				</PageContextBoundary>
			</ScopeFeaturesProvider>
		</ApprovalGate>
	);
}
