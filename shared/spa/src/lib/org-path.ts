// An app with a workspace switcher names the active organization in its URL:
// `/<orgId>/deals`, `/<orgId>/deals/view/?id=…`. Pages, the shell and the
// generated routes keep writing app paths (`/deals`); the router adapter adds
// the organization to every link and strips it from the pathname pages read.

/** Signed-out and hand-off routes, which belong to no organization. */
export const AUTH_PATHS: ReadonlySet<string> = new Set([
	'/sign-in',
	'/sign-up',
	'/login',
	'/check-email',
	'/verify-email',
	'/forgot-password',
	'/reset-password',
	'/register',
]);

// Organizations and personal workspaces are users rows, so their ids are UUIDs;
// no app route segment is one.
const ORG_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** `/<orgId>/deals/view/` → `{ orgId, path: '/deals/view/' }`; a path without an organization keeps it null. */
export function splitOrgPath(pathname: string): { orgId: string | null; path: string } {
	const match = /^\/([^/?#]+)(.*)$/.exec(pathname);
	if (!match || !ORG_ID.test(match[1])) return { orgId: null, path: pathname };
	return { orgId: match[1], path: match[2] && match[2].startsWith('/') ? match[2] : `/${match[2] ?? ''}` };
}

/** The href of an app path under `orgId`; auth routes, other sites and hrefs that name an organization stay as written. */
export function orgHref(href: string, orgId: string | null): string {
	if (!orgId || !href.startsWith('/') || href.startsWith('//')) return href;
	const path = href.split(/[?#]/, 1)[0].replace(/(.)\/$/, '$1');
	if (AUTH_PATHS.has(path) || splitOrgPath(href).orgId) return href;
	return `/${orgId}${href}`;
}

/** Where switching to another organization lands: the same section of the app, not a record of the old one. */
export function switchOrgHref(orgId: string, path: string): string {
	const section = /^\/[^/?#]+/.exec(path)?.[0] ?? '';
	return `/${orgId}${section}/`;
}
