// Where to go after signing in: a same-site path from `?next=`, or the dashboard.
//
// Browsers read `\` as `/` and drop tabs and newlines inside URLs, so
// `/\evil.example`, `/%5Cevil.example` and `/\t/evil.example` can all leave the
// site. A value is kept only when it has neither (raw or percent-decoded) and
// resolves to this origin.

const UNSAFE = /[\\\u0000-\u001f\u007f]/;
const AUTH_ROUTES = new Set([
	'/sign-in',
	'/sign-up',
	'/login',
	'/register',
	'/forgot-password',
	'/reset-password',
	'/check-email',
	'/verify-email',
]);

export function nextPath(value: string | null | undefined, origin = globalThis.location?.origin ?? 'http://localhost'): string {
	if (!value || !value.startsWith('/') || value.startsWith('//') || UNSAFE.test(value)) return '/';
	let url: URL;
	try {
		url = new URL(value, origin);
	} catch {
		return '/';
	}
	if (url.origin !== new URL(origin).origin || !url.pathname.startsWith('/') || url.pathname.startsWith('//')) return '/';
	let decodedPath: string;
	try {
		decodedPath = decodeURIComponent(url.pathname);
	} catch {
		return '/';
	}
	if (UNSAFE.test(decodedPath) || decodedPath.startsWith('//')) return '/';
	const cleanPath = (decodedPath.replace(/\/+$/, '') || '/').toLowerCase();
	if (AUTH_ROUTES.has(cleanPath)) {
		// An existing user signing in from an invitation link returns to `/register`
		// to accept pending invitations; a bare `/register` still goes to `/`.
		if ((url.pathname === '/register' || url.pathname === '/register/') && url.searchParams.get('invite_token')?.trim()) {
			return `${url.pathname}${url.search}${url.hash}`;
		}
		return '/';
	}
	return `${url.pathname}${url.search}${url.hash}`;
}
