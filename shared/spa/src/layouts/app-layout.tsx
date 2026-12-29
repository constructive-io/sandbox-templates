import * as React from 'react';
import { PageContextScope } from '@constructive-io/data/page-context';

import { useWorkspaceOrNull } from '@/blocks/scope-access/workspace';
import { activeWorkspaceId, setWorkspaceUser } from '@/blocks/scope-access/workspace-store';
import { useSession } from '@/lib/auth/session';
import { AUTH_PATHS } from '@/lib/org-path';
import { runtimeDatabaseId } from '@/lib/runtime/config';
import { ResourceKitProvider } from '@/components/ui/resource-kit';
import { AppShell } from '@/components/app-shell';
import { ApprovalGate } from '@/components/approval-gate';
import { AppErrorBoundary } from '@/components/error-boundary';
import { useResourceRouter } from '@/components/resource-router';
import { orgRouted, useAppNavigate, useAppOrgId, useAppPathname } from '@/components/router-adapter';
import { ScopeFeaturesProvider } from '@/components/scope-features';
import { scopeFeatures } from '@/config/scopes';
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

/** Everything under the app layout needs a session; without one, go sign in and come back. */
export function AppLayout({ children }: { children: React.ReactNode }) {
	const session = useSession();
	const router = useAppNavigate();
	const pathname = useAppPathname() || '/';
	const orgId = useAppOrgId();
	const resourceRouter = useResourceRouter();

	React.useEffect(() => {
		if (session.status !== 'anonymous') return;
		const clean = pathname.replace(/(.)\/$/, '$1');
		// TanStack Router updates location state before unmounting the outgoing layout during transitions.
		if (AUTH_PATHS.has(clean)) return;
		// The whole path, so signing in returns to the same organization.
		const back = `${window.location.pathname.replace(/(.)\/$/, '$1')}${window.location.search}`;
		router.replace(back === '/' ? '/sign-in' : `/sign-in?next=${encodeURIComponent(back)}`);
	}, [session.status, pathname, router]);

	// In an app with a workspace switcher, a page opened without an organization in its URL
	// (`/`, an old `/deals` link) opens under the last one the user had, else their personal workspace.
	const needsOrg = orgRouted && orgId === null;
	const userId = session.status === 'authenticated' ? session.userId : null;
	React.useEffect(() => {
		if (!needsOrg || !userId || !scopeFeatures.workspace) return;
		setWorkspaceUser(userId);
		const target = activeWorkspaceId(scopeFeatures.workspace) ?? userId;
		router.replace(`/${target}${pathname}${window.location.search}`);
	}, [needsOrg, userId, pathname, router]);

	if (session.status !== 'authenticated' || needsOrg) return <div className='h-dvh bg-background' />;

	return (
		<ApprovalGate>
			<ScopeFeaturesProvider>
				<PageContextBoundary>
					<ResourceKitProvider router={resourceRouter} resources={resources} icons={resourceIcons}>
						<AppShell>
							<AppErrorBoundary>{children}</AppErrorBoundary>
						</AppShell>
					</ResourceKitProvider>
				</PageContextBoundary>
			</ScopeFeaturesProvider>
		</ApprovalGate>
	);
}
