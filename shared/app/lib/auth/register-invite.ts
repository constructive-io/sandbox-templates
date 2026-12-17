// Invitation registration rules shared across Next.js, Vite and TanStack templates.
//
// The database's sign_up mutation claims app invitations only (scope = 'app').
// Organization and entity invitations (e.g. 'org', 'data_room', 'entity') wait
// in the account and are accepted through PendingInvites once the email is
// verified and the person signs in.
//
// Imports nothing that needs bundler aliases, so the node test runner exercises
// the same code the composed templates ship.

export type RegisterInviteParams = {
	email: string;
	inviteToken?: string;
	inviteType?: string;
};

export type SignUpInviteStrategy =
	| { mode: 'none' }
	| { mode: 'app'; inviteToken: string }
	| { mode: 'legacy'; inviteToken: string };

export type SignUpResult = { ok: true; inviteClaimed: boolean } | { ok: false; message: string };

type SearchParamsLike = Pick<URLSearchParams, 'get'>;
type SerializableSearchParamsLike = Pick<URLSearchParams, 'get' | 'toString'>;

export function readRegisterInviteParams(params: SearchParamsLike): RegisterInviteParams {
	const email = params.get('email') ?? '';
	const inviteToken = params.get('invite_token')?.trim() || undefined;
	const inviteType = params.get('type')?.trim().toLowerCase() || undefined;
	return { email, inviteToken, inviteType };
}

/** Builds the "Already have an account? Sign in" link from `/register`'s query. */
export function registerSignInHref(params: SerializableSearchParamsLike): string {
	const { email, inviteToken } = readRegisterInviteParams(params);
	const query = params.toString();
	const signInParams = new URLSearchParams();
	if (email) signInParams.set('email', email);
	if (inviteToken && query) signInParams.set('next', `/register?${query}`);
	const search = signInParams.toString();
	return search ? `/sign-in?${search}` : '/sign-in';
}

/**
 * Decides how `signUp` should handle an invitation token from `/register`:
 * - `type === 'app'`: claim at sign-up with no silent fallback on `INVITE_NOT_FOUND`.
 * - any other explicit `type` (`org`, `data_room`, `entity`, ...): omit the token
 *   from `sign_up` so non-app invites don't trigger `INVITE_NOT_FOUND`.
 * - absent `type`: legacy link without a scope tag — try claiming once and fall
 *   back to a plain sign-up only on `INVITE_NOT_FOUND`.
 */
export function resolveSignUpInvite(inviteToken?: string, inviteType?: string): SignUpInviteStrategy {
	const token = inviteToken?.trim();
	if (!token) return { mode: 'none' };
	const type = inviteType?.trim().toLowerCase();
	if (!type) return { mode: 'legacy', inviteToken: token };
	if (type === 'app') return { mode: 'app', inviteToken: token };
	return { mode: 'none' };
}

export async function runSignUp<TError extends { extensions?: Record<string, unknown> }>(
	send: (input: { email: string; password: string; inviteToken?: string }) => Promise<
		{ ok: true } | { ok: false; errors: readonly TError[] }
	>,
	input: { email: string; password: string; inviteToken?: string; inviteType?: string },
): Promise<{ ok: true; inviteClaimed: boolean } | { ok: false; errors: readonly TError[] }> {
	const strategy = resolveSignUpInvite(input.inviteToken, input.inviteType);
	const account = { email: input.email, password: input.password };
	if (strategy.mode === 'none') {
		const result = await send(account);
		return result.ok ? { ok: true, inviteClaimed: false } : result;
	}
	const first = await send({ ...account, inviteToken: strategy.inviteToken });
	if (first.ok) return { ok: true, inviteClaimed: true };
	if (
		strategy.mode === 'legacy' &&
		first.errors.some((error) => error.extensions?.code === 'INVITE_NOT_FOUND')
	) {
		const fallback = await send(account);
		return fallback.ok ? { ok: true, inviteClaimed: false } : fallback;
	}
	return first;
}

export async function registerInvitation(
	params: SearchParamsLike,
	values: { email: string; password: string },
	actions: {
		signUp: (input: {
			email: string;
			password: string;
			inviteToken?: string;
			inviteType?: string;
		}) => Promise<SignUpResult>;
		signIn: (input: { email: string; password: string; rememberMe: boolean }) => Promise<{ ok: boolean }>;
	},
): Promise<{ result: SignUpResult; joined: boolean }> {
	const { inviteToken, inviteType } = readRegisterInviteParams(params);
	const result = await actions.signUp({ ...values, inviteToken, inviteType });
	// Only an app invitation claimed during sign-up confirms the address at once;
	// non-app invitations (org, data_room, ...) wait for email verification first.
	const joined =
		result.ok && result.inviteClaimed
			? (await actions.signIn({ ...values, rememberMe: false })).ok
			: false;
	return { result, joined };
}
