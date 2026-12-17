// Invitation registration rules shared across Next.js, Vite and TanStack templates.
//
// The database's sign_up mutation claims app invitations only (scope = 'app').
// Organization and entity invitations (e.g. 'org', 'data_room', 'entity') wait
// in the account and are accepted through PendingInvites once the email is
// verified and the person signs in.
//
// Imports nothing that needs bundler aliases, so the node test runner exercises
// the same code the composed templates ship.

type SearchParamsLike = Pick<URLSearchParams, 'get'>;
type SerializableSearchParamsLike = Pick<URLSearchParams, 'get' | 'toString'>;

/** Builds the "Already have an account? Sign in" link from `/register`'s query. */
export function registerSignInHref(params: SerializableSearchParamsLike): string {
	const email = params.get('email')?.trim() ?? '';
	const inviteToken = params.get('invite_token')?.trim() ?? '';
	const query = params.toString();
	const signInParams = new URLSearchParams();
	if (email) signInParams.set('email', email);
	if (inviteToken && query) signInParams.set('next', `/register?${query}`);
	const search = signInParams.toString();
	return search ? `/sign-in?${search}` : '/sign-in';
}

/**
 * Runs `/register`'s sign-up request according to the invitation's `type`:
 * - `type === 'app'`: claim at sign-up with no silent fallback on `INVITE_NOT_FOUND`.
 * - any other explicit `type` (`org`, `data_room`, `entity`, ...): omit the token
 *   from `sign_up` so non-app invites never trigger `INVITE_NOT_FOUND`.
 * - absent `type`: legacy link without a scope tag — try claiming once and fall
 *   back to a plain sign-up only on `INVITE_NOT_FOUND`.
 */
export async function runInviteSignUp<TError extends { extensions?: Record<string, unknown> }>(
	params: SearchParamsLike,
	values: { email: string; password: string },
	sendSignUp: (input: { email: string; password: string; inviteToken?: string }) => Promise<
		{ ok: true } | { ok: false; errors: readonly TError[] }
	>,
): Promise<{ ok: true; inviteClaimed: boolean } | { ok: false; errors: readonly TError[] }> {
	const token = params.get('invite_token')?.trim();
	const type = params.get('type')?.trim().toLowerCase();
	if (!token || (type && type !== 'app')) {
		const result = await sendSignUp(values);
		return result.ok ? { ok: true, inviteClaimed: false } : result;
	}
	const first = await sendSignUp({ ...values, inviteToken: token });
	if (first.ok) return { ok: true, inviteClaimed: true };
	if (!type && first.errors.some((error) => error.extensions?.code === 'INVITE_NOT_FOUND')) {
		const fallback = await sendSignUp(values);
		return fallback.ok ? { ok: true, inviteClaimed: false } : fallback;
	}
	return first;
}
