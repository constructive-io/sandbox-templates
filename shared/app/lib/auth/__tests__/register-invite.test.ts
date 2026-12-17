import assert from 'node:assert/strict';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { after, before, describe, it } from 'node:test';

import { graphqlRequest } from '../../graphql/request.ts';
import { nextPath } from '../next-path.ts';
import {
	readRegisterInviteParams,
	registerInvitation,
	registerSignInHref,
	resolveSignUpInvite,
	runSignUp,
	type SignUpResult,
} from '../register-invite.ts';

describe('register invitation parameter parsing and strategy', () => {
	it('parses email, invite_token, and normalized type from URLSearchParams', () => {
		assert.deepEqual(
			readRegisterInviteParams(new URLSearchParams('invite_token=tok-1&email=bob@example.com&type=data_room')),
			{ email: 'bob@example.com', inviteToken: 'tok-1', inviteType: 'data_room' },
		);
		assert.deepEqual(
			readRegisterInviteParams(new URLSearchParams('invite_token= tok-2 &type= APP ')),
			{ email: '', inviteToken: 'tok-2', inviteType: 'app' },
		);
		assert.deepEqual(
			readRegisterInviteParams(new URLSearchParams('invite_token=&type=')),
			{ email: '', inviteToken: undefined, inviteType: undefined },
		);
	});

	it('selects strict app claim only for type=app, omits token for non-app types, and keeps legacy fallback when type is absent', () => {
		assert.deepEqual(resolveSignUpInvite('tok', 'app'), { mode: 'app', inviteToken: 'tok' });
		assert.deepEqual(resolveSignUpInvite('tok', 'APP'), { mode: 'app', inviteToken: 'tok' });
		assert.deepEqual(resolveSignUpInvite('tok', 'data_room'), { mode: 'none' });
		assert.deepEqual(resolveSignUpInvite('tok', 'org'), { mode: 'none' });
		assert.deepEqual(resolveSignUpInvite('tok', 'entity'), { mode: 'none' });
		assert.deepEqual(resolveSignUpInvite('tok', undefined), { mode: 'legacy', inviteToken: 'tok' });
		assert.deepEqual(resolveSignUpInvite('tok', ''), { mode: 'legacy', inviteToken: 'tok' });
		assert.deepEqual(resolveSignUpInvite(undefined, 'app'), { mode: 'none' });
		assert.deepEqual(resolveSignUpInvite('   ', 'app'), { mode: 'none' });
	});

	it('builds a sign-in link that survives nextPath() when an invite_token is present', () => {
		const params = new URLSearchParams('invite_token=room-tok&email=bob@example.com&type=data_room');
		const href = registerSignInHref(params);
		const parsed = new URL(href, 'http://app.localhost');
		assert.equal(parsed.pathname, '/sign-in');
		assert.equal(parsed.searchParams.get('email'), 'bob@example.com');
		assert.equal(
			nextPath(parsed.searchParams.get('next'), 'http://app.localhost'),
			'/register?invite_token=room-tok&email=bob%40example.com&type=data_room',
		);

		assert.equal(registerSignInHref(new URLSearchParams()), '/sign-in');
		assert.equal(registerSignInHref(new URLSearchParams('email=bob@example.com')), '/sign-in?email=bob%40example.com');
	});
});

describe('registerInvitation over a real auth GraphQL HTTP stub', () => {
	const VALID_APP_TOKEN = 'app-valid-tok';
	const SIGN_UP = 'mutation SignUp($input: SignUpInput!) { signUp(input: $input) { clientMutationId } }';
	const SIGN_IN = 'mutation SignIn($input: SignInInput!) { signIn(input: $input) { result { accessToken } } }';

	let server: http.Server;
	let endpoint: string;
	const calls: Array<{ op: string; input: Record<string, unknown>; outcome: string }> = [];
	const verifiedEmails = new Set<string>();
	let requireInvite = false;

	before(async () => {
		server = http.createServer((req, res) => {
			let raw = '';
			req.on('data', (chunk) => (raw += chunk));
			req.on('end', () => {
				const { query, variables } = JSON.parse(raw) as { query: string; variables?: { input?: Record<string, unknown> } };
				const op = /mutation\s+(\w+)/.exec(query)?.[1] ?? 'Unknown';
				const input = variables?.input ?? {};
				res.writeHead(200, { 'Content-Type': 'application/json' });

				if (op === 'SignUp') {
					const email = String(input.email ?? '');
					if (requireInvite && !input.inviteToken) {
						calls.push({ op, input, outcome: 'SIGN_UP_REQUIRES_INVITE' });
						res.end(JSON.stringify({ errors: [{ message: 'SIGN_UP_REQUIRES_INVITE', extensions: { code: 'SIGN_UP_REQUIRES_INVITE' } }] }));
						return;
					}
					if (input.inviteToken !== undefined) {
						if (input.inviteToken === 'wrong-email-tok') {
							calls.push({ op, input, outcome: 'INVITE_EMAIL_NOT_FOUND' });
							res.end(JSON.stringify({ errors: [{ message: 'INVITE_EMAIL_NOT_FOUND', extensions: { code: 'INVITE_EMAIL_NOT_FOUND' } }] }));
							return;
						}
						if (input.inviteToken !== VALID_APP_TOKEN) {
							calls.push({ op, input, outcome: 'INVITE_NOT_FOUND' });
							res.end(JSON.stringify({ errors: [{ message: 'INVITE_NOT_FOUND', extensions: { code: 'INVITE_NOT_FOUND' } }] }));
							return;
						}
						verifiedEmails.add(email);
					}
					calls.push({ op, input, outcome: 'OK' });
					res.end(JSON.stringify({ data: { signUp: { clientMutationId: null } } }));
					return;
				}

				if (op === 'SignIn') {
					const email = String(input.email ?? '');
					if (!verifiedEmails.has(email)) {
						calls.push({ op, input, outcome: 'EMAIL_NOT_VERIFIED' });
						res.end(JSON.stringify({ errors: [{ message: 'EMAIL_NOT_VERIFIED', extensions: { code: 'EMAIL_NOT_VERIFIED' } }] }));
						return;
					}
					calls.push({ op, input, outcome: 'OK' });
					res.end(JSON.stringify({ data: { signIn: { result: { accessToken: 'tok' } } } }));
					return;
				}

				res.end(JSON.stringify({ data: null }));
			});
		});
		await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
		endpoint = `http://127.0.0.1:${(server.address() as AddressInfo).port}/graphql`;
	});

	after(async () => {
		await new Promise<void>((resolve, reject) => server.close((err) => (err ? reject(err) : resolve())));
	});

	function makeActions() {
		const signUp = async (input: {
			email: string;
			password: string;
			inviteToken?: string;
			inviteType?: string;
		}): Promise<SignUpResult> => {
			const result = await runSignUp((vars) => graphqlRequest(endpoint, SIGN_UP, { input: vars }, { auth: false }), input);
			if (!result.ok) {
				const code = String(result.errors[0]?.extensions?.code ?? '');
				return { ok: false, message: code || 'Sign-up failed.' };
			}
			return { ok: true, inviteClaimed: result.inviteClaimed };
		};
		const signIn = async (input: { email: string; password: string; rememberMe: boolean }) => {
			const result = await graphqlRequest(endpoint, SIGN_IN, { input }, { auth: false });
			return { ok: result.ok };
		};
		return { signUp, signIn };
	}

	it('sends a single plain SignUp without token or doomed SignIn for room, org, and entity invites', async () => {
		for (const inviteType of ['data_room', 'org', 'entity']) {
			calls.length = 0;
			verifiedEmails.clear();
			requireInvite = false;

			const params = new URLSearchParams(`invite_token=scoped-tok&email=bob@example.com&type=${inviteType}`);
			const { result, joined } = await registerInvitation(params, { email: 'bob@example.com', password: 'Password123!' }, makeActions());

			assert.deepEqual(result, { ok: true, inviteClaimed: false });
			assert.equal(joined, false);
			assert.equal(calls.length, 1, `expected exactly 1 HTTP request for type=${inviteType}`);
			assert.equal(calls[0]?.op, 'SignUp');
			assert.equal('inviteToken' in calls[0]!.input, false, 'non-app invite must not send inviteToken to signUp');
			assert.equal(calls[0]?.outcome, 'OK');
		}
	});

	it('claims a valid type=app invitation at sign-up and signs in immediately', async () => {
		calls.length = 0;
		verifiedEmails.clear();
		requireInvite = false;

		const params = new URLSearchParams(`invite_token=${VALID_APP_TOKEN}&email=alice@example.com&type=app`);
		const { result, joined } = await registerInvitation(params, { email: 'alice@example.com', password: 'Password123!' }, makeActions());

		assert.deepEqual(result, { ok: true, inviteClaimed: true });
		assert.equal(joined, true);
		assert.deepEqual(
			calls.map((c) => [c.op, c.input.inviteToken, c.outcome]),
			[
				['SignUp', VALID_APP_TOKEN, 'OK'],
				['SignIn', undefined, 'OK'],
			],
		);
	});

	it('surfaces INVITE_NOT_FOUND for an expired/invalid type=app invite without silently falling back', async () => {
		calls.length = 0;
		verifiedEmails.clear();
		requireInvite = false;

		const params = new URLSearchParams('invite_token=app-expired-tok&email=dave@example.com&type=app');
		const { result, joined } = await registerInvitation(params, { email: 'dave@example.com', password: 'Password123!' }, makeActions());

		assert.deepEqual(result, { ok: false, message: 'INVITE_NOT_FOUND' });
		assert.equal(joined, false);
		assert.equal(calls.length, 1, 'must not retry without token or call signIn on expired app invite');
		assert.equal(calls[0]?.op, 'SignUp');
		assert.equal(calls[0]?.input.inviteToken, 'app-expired-tok');
		assert.equal(calls[0]?.outcome, 'INVITE_NOT_FOUND');
	});

	it('preserves the legacy fallback when ?type= is absent, skipping doomed signIn after falling back', async () => {
		calls.length = 0;
		verifiedEmails.clear();
		requireInvite = false;

		const params = new URLSearchParams('invite_token=legacy-room-tok&email=erin@example.com');
		const { result, joined } = await registerInvitation(params, { email: 'erin@example.com', password: 'Password123!' }, makeActions());

		assert.deepEqual(result, { ok: true, inviteClaimed: false });
		assert.equal(joined, false);
		assert.deepEqual(
			calls.map((c) => [c.op, c.input.inviteToken, c.outcome]),
			[
				['SignUp', 'legacy-room-tok', 'INVITE_NOT_FOUND'],
				['SignUp', undefined, 'OK'],
			],
		);
	});

	it('signs in immediately when a legacy link without ?type= carries a valid app token', async () => {
		calls.length = 0;
		verifiedEmails.clear();
		requireInvite = false;

		const params = new URLSearchParams(`invite_token=${VALID_APP_TOKEN}&email=frank@example.com`);
		const { result, joined } = await registerInvitation(params, { email: 'frank@example.com', password: 'Password123!' }, makeActions());

		assert.deepEqual(result, { ok: true, inviteClaimed: true });
		assert.equal(joined, true);
		assert.deepEqual(
			calls.map((c) => [c.op, c.input.inviteToken, c.outcome]),
			[
				['SignUp', VALID_APP_TOKEN, 'OK'],
				['SignIn', undefined, 'OK'],
			],
		);
	});

	it('does not fall back on non-INVITE_NOT_FOUND errors (e.g. INVITE_EMAIL_NOT_FOUND) even on legacy links', async () => {
		calls.length = 0;
		verifiedEmails.clear();
		requireInvite = false;

		const params = new URLSearchParams('invite_token=wrong-email-tok&email=grace@example.com');
		const { result, joined } = await registerInvitation(params, { email: 'grace@example.com', password: 'Password123!' }, makeActions());

		assert.deepEqual(result, { ok: false, message: 'INVITE_EMAIL_NOT_FOUND' });
		assert.equal(joined, false);
		assert.equal(calls.length, 1);
	});

	it('surfaces SIGN_UP_REQUIRES_INVITE cleanly on invite-only apps for non-app invites', async () => {
		calls.length = 0;
		verifiedEmails.clear();
		requireInvite = true;

		const params = new URLSearchParams('invite_token=room-tok&email=heidi@example.com&type=data_room');
		const { result, joined } = await registerInvitation(params, { email: 'heidi@example.com', password: 'Password123!' }, makeActions());

		assert.deepEqual(result, { ok: false, message: 'SIGN_UP_REQUIRES_INVITE' });
		assert.equal(joined, false);
		assert.equal(calls.length, 1);
	});

	it('does not call signIn when /register is submitted without an invite_token', async () => {
		calls.length = 0;
		verifiedEmails.clear();
		requireInvite = false;

		const params = new URLSearchParams('email=ivan@example.com');
		const { result, joined } = await registerInvitation(params, { email: 'ivan@example.com', password: 'Password123!' }, makeActions());

		assert.deepEqual(result, { ok: true, inviteClaimed: false });
		assert.equal(joined, false);
		assert.equal(calls.length, 1);
		assert.equal(calls[0]?.op, 'SignUp');
	});
});
