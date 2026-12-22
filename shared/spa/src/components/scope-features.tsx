'use client';

// The membership-scope features the AppSpec opted into (src/config/scopes.ts):
// the workspace switcher, the access pages, entity panels and the user's
// pending invitations. With none of them, this file renders nothing extra and
// the app talks to no endpoint it didn't before.

import * as React from 'react';
import { useQueryClient } from '@tanstack/react-query';

import { PendingInvites } from '@/blocks/scope-access/pending-invites';
import { ScopeAccessProvider } from '@/blocks/scope-access/scope-access-provider';
import { useWorkspaceOrNull, WorkspaceProvider, WorkspaceSwitcher } from '@/blocks/scope-access/workspace';
import { activeWorkspaceId, setWorkspaceUser, subscribeWorkspace } from '@/blocks/scope-access/workspace-store';
import { scopeFeatures } from '@/config/scopes';
import { TokenManager } from '@/lib/auth/token-manager';
import { useSession } from '@/lib/auth/session';
import { switchOrgHref } from '@/lib/org-path';
import { setScopeResolver } from '@/lib/resources/scope';
import { runtimeConfig } from '@/lib/runtime/config';
import { orgRouted, useAppNavigate, useAppOrgId, useAppPathname } from '@/components/router-adapter';

const usesScopes = Boolean(scopeFeatures.workspace) || scopeFeatures.access.length > 0 || scopeFeatures.invitations;

const accessToken = () => TokenManager.read().token?.accessToken ?? null;

/**
 * Records keyed to the workspace scope follow the active workspace: the
 * organization the URL names (`/<orgId>/…`), which the switcher changes by
 * navigating. The resolver goes in before the pages under it mount: React
 * runs a child's effects before its parent's, so a page's first list would
 * otherwise load with no workspace applied. When the workspace moves, the
 * pages mount again and every query refetches, so a page that read the
 * workspace once while it rendered (a custom page's query key) reads the new one.
 */
function WorkspaceBinding({
	scope,
	userId,
	children,
}: {
	scope: string;
	userId: string | null;
	children: React.ReactNode;
}) {
	const queryClient = useQueryClient();
	const nav = useAppNavigate();
	const routeOrgId = useAppOrgId();
	const pathname = useAppPathname();
	const [bound, setBound] = React.useState(false);
	const storedId = React.useSyncExternalStore(
		subscribeWorkspace,
		() => activeWorkspaceId(scope),
		() => null,
	);
	const activeId = orgRouted ? routeOrgId : storedId;
	// Read when a query runs, which is after the pages under a new workspace mounted.
	const activeRef = React.useRef(activeId);
	activeRef.current = activeId;
	const pathRef = React.useRef(pathname);
	pathRef.current = pathname;

	React.useEffect(() => {
		setWorkspaceUser(userId);
		setScopeResolver((wanted) => (wanted === scope ? activeRef.current : null));
		setBound(true);
		return () => setScopeResolver(null);
	}, [scope, userId]);

	const previous = React.useRef(activeId);
	React.useEffect(() => {
		if (previous.current === activeId) return;
		previous.current = activeId;
		void queryClient.invalidateQueries();
	}, [activeId, queryClient]);

	const onSelect = React.useCallback((id: string) => nav.push(switchOrgHref(id, pathRef.current)), [nav]);
	return (
		<WorkspaceProvider scope={scope} {...(orgRouted ? { activeId, onSelect } : {})}>
			{bound ? <React.Fragment key={activeId ?? 'none'}>{children}</React.Fragment> : null}
		</WorkspaceProvider>
	);
}

/** Gives the scope blocks the app's endpoints and session. */
export function ScopeHostProvider({ children }: { children: React.ReactNode }) {
	const session = useSession();
	const host = {
		endpoints: {
			admin: runtimeConfig.adminEndpoint,
			auth: runtimeConfig.authEndpoint,
			data: runtimeConfig.appEndpoint,
		},
		userId: session.userId,
		getAccessToken: accessToken,
	};
	return <ScopeAccessProvider host={host}>{children}</ScopeAccessProvider>;
}

/** The scope features the AppSpec uses, around the signed-in app. */
export function ScopeFeaturesProvider({ children }: { children: React.ReactNode }) {
	const session = useSession();
	if (!usesScopes) return <>{children}</>;
	return (
		<ScopeHostProvider>
			{scopeFeatures.workspace ? (
				<WorkspaceBinding scope={scopeFeatures.workspace} userId={session.userId}>
					{children}
				</WorkspaceBinding>
			) : (
				children
			)}
		</ScopeHostProvider>
	);
}

/** The sidebar's workspace switcher, when the AppSpec has one. */
export function ScopeWorkspaceSwitcher({ collapsed }: { collapsed: boolean }) {
	if (!scopeFeatures.workspace || collapsed) return null;
	return (
		<div className='px-2 pb-2'>
			<WorkspaceSwitcher />
		</div>
	);
}

/** The invitations waiting for the user, on the dashboard; accepting one refreshes the data it opens. */
export function ScopeInvitations() {
	const queryClient = useQueryClient();
	if (!scopeFeatures.invitations) return null;
	return <InvitationsWithWorkspace onAccepted={() => void queryClient.invalidateQueries({ queryKey: ['resource-kit'] })} />;
}

function InvitationsWithWorkspace({ onAccepted }: { onAccepted: () => void }) {
	const workspace = useWorkspaceOrNull();
	return (
		<PendingInvites
			onAccepted={() => {
				workspace?.reload();
				onAccepted();
			}}
		/>
	);
}
