import assert from 'node:assert/strict';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { after, before, describe, it } from 'node:test';

import { graphqlRequest } from '../../graphql/request.ts';
import { nextPath } from '../next-path.ts';
import { registerSignInHref, runInviteSignUp } from '../register-invite.ts';

describe('registerSignInHref', () => {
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
	});

	it('trims email and omits empty parameters', () => {
		assert.equal(registerSignInHref(new URLSearchParams()), '/sign-in');
		assert.equal(registerSignInHref(new URLSearchParams('email=%20%20')), '/sign-in');
		assert.equal(registerSignInHref(new URLSearchParams('email=%20bob@example.com%20')), '/sign-in?email=bob%40example.com');
		assert.equal(
			registerSignInHref(new URLSearchParams('invite_token=tok&email=%20%20&type=org')),
			'/sign-in?next=%2Fregister%3Finvite_token%3Dtok%26email%3D%2B%2B%26type%3Dorg',
		);
	});
});

describe('runInviteSignUp over a real auth GraphQL HTTP stub', () => {
	const VALID_APP_TOKEN = 'app-valid-tok';
	const SIGN_UP = 'mutation SignUp($input: SignUpInput!) { signUp(input: $input) { clientMutationId } }';

	let server: http.Server;
	let endpoint: string;
	const calls: Array<{ input: Record<string, unknown>; outcome: string }> = [];
	let requireInvite = false;

	const sendSignUp = (input: { email: string; password: string; inviteToken?: string }) =>
		graphqlRequest(endpoint, SIGN_UP, { input }, { auth: false });

	before(async () => {
		server = http.createServer((req, res) => {
			let raw = '';
			req.on('data', (chunk) => (raw += chunk));
			req.on('end', () => {
				const { variables } = JSON.parse(raw) as { variables?: { input?: Record<string, unknown> } };
				const input = variables?.input ?? {};
				res.writeHead(200, { 'Content-Type': 'application/json' });

				if (requireInvite && !input.inviteToken) {
					calls.push({ input, outcome: 'SIGN_UP_REQUIRES_INVITE' });
					res.end(JSON.stringify({ errors: [{ message: 'SIGN_UP_REQUIRES_INVITE', extensions: { code: 'SIGN_UP_REQUIRES_INVITE' } }] }));
					return;
				}
				if (input.inviteToken !== undefined) {
					if (input.inviteToken === 'wrong-email-tok') {
						calls.push({ input, outcome: 'INVITE_EMAIL_NOT_FOUND' });
						res.end(JSON.stringify({ errors: [{ message: 'INVITE_EMAIL_NOT_FOUND', extensions: { code: 'INVITE_EMAIL_NOT_FOUND' } }] }));
						return;
					}
					if (input.inviteToken !== VALID_APP_TOKEN) {
						calls.push({ input, outcome: 'INVITE_NOT_FOUND' });
						res.end(JSON.stringify({ errors: [{ message: 'INVITE_NOT_FOUND', extensions: { code: 'INVITE_NOT_FOUND' } }] }));
						return;
					}
				}
				calls.push({ input, outcome: 'OK' });
				res.end(JSON.stringify({ data: { signUp: { clientMutationId: null } } }));
			});
		});
		await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
		endpoint = `http://127.0.0.1:${(server.address() as AddressInfo).port}/graphql`;
	});

	after(async () => {
		await new Promise<void>((resolve, reject) => server.close((err) => (err ? reject(err) : resolve())));
	});

	it('sends a single plain SignUp without token for room, org, and entity invites', async () => {
		for (const inviteType of ['data_room', 'org', 'entity']) {
			calls.length = 0;
			requireInvite = false;

			const params = new URLSearchParams(`invite_token=scoped-tok&email=bob@example.com&type=${inviteType}`);
			const result = await runInviteSignUp(params, { email: 'bob@example.com', password: 'Password123!' }, sendSignUp);

			assert.deepEqual(result, { ok: true, inviteClaimed: false });
			assert.equal(calls.length, 1, `expected 1 SignUp request for type=${inviteType}`);
			assert.equal('inviteToken' in calls[0]!.input, false);
			assert.equal(calls[0]?.outcome, 'OK');
		}
	});

	it('claims a valid type=app invitation at sign-up (normalizing case and whitespace)', async () => {
		for (const query of [
			`invite_token=${VALID_APP_TOKEN}&email=alice@example.com&type=app`,
			`invite_token=%20${VALID_APP_TOKEN}%20&email=alice@example.com&type=%20APP%20`,
		]) {
			calls.length = 0;
			requireInvite = false;

			const result = await runInviteSignUp(
				new URLSearchParams(query),
				{ email: 'alice@example.com', password: 'Password123!' },
				sendSignUp,
			);

			assert.deepEqual(result, { ok: true, inviteClaimed: true });
			assert.equal(calls.length, 1);
			assert.equal(calls[0]?.input.inviteToken, VALID_APP_TOKEN);
		}
	});

	it('returns INVITE_NOT_FOUND for an expired/invalid type=app invite without silently falling back', async () => {
		calls.length = 0;
		requireInvite = false;

		const params = new URLSearchParams('invite_token=app-expired-tok&email=dave@example.com&type=app');
		const result = await runInviteSignUp(params, { email: 'dave@example.com', password: 'Password123!' }, sendSignUp);

		assert.equal(result.ok, false);
		assert.equal(result.errors[0]?.extensions?.code, 'INVITE_NOT_FOUND');
		assert.equal(calls.length, 1);
		assert.equal(calls[0]?.input.inviteToken, 'app-expired-tok');
	});

	it('falls back once on INVITE_NOT_FOUND for legacy links without ?type= and marks inviteClaimed=false', async () => {
		calls.length = 0;
		requireInvite = false;

		const params = new URLSearchParams('invite_token=legacy-room-tok&email=erin@example.com');
		const result = await runInviteSignUp(params, { email: 'erin@example.com', password: 'Password123!' }, sendSignUp);

		assert.deepEqual(result, { ok: true, inviteClaimed: false });
		assert.deepEqual(
			calls.map((c) => [c.input.inviteToken, c.outcome]),
			[
				['legacy-room-tok', 'INVITE_NOT_FOUND'],
				[undefined, 'OK'],
			],
		);
	});

	it('marks inviteClaimed=true when a legacy link without ?type= carries a valid app token', async () => {
		calls.length = 0;
		requireInvite = false;

		const params = new URLSearchParams(`invite_token=${VALID_APP_TOKEN}&email=frank@example.com`);
		const result = await runInviteSignUp(params, { email: 'frank@example.com', password: 'Password123!' }, sendSignUp);

		assert.deepEqual(result, { ok: true, inviteClaimed: true });
		assert.equal(calls.length, 1);
		assert.equal(calls[0]?.input.inviteToken, VALID_APP_TOKEN);
	});

	it('does not fall back on non-INVITE_NOT_FOUND errors even on legacy links', async () => {
		calls.length = 0;
		requireInvite = false;

		const params = new URLSearchParams('invite_token=wrong-email-tok&email=grace@example.com');
		const result = await runInviteSignUp(params, { email: 'grace@example.com', password: 'Password123!' }, sendSignUp);

		assert.equal(result.ok, false);
		assert.equal(result.errors[0]?.extensions?.code, 'INVITE_EMAIL_NOT_FOUND');
		assert.equal(calls.length, 1);
	});

	it('surfaces SIGN_UP_REQUIRES_INVITE cleanly on invite-only apps for non-app invites', async () => {
		calls.length = 0;
		requireInvite = true;

		const params = new URLSearchParams('invite_token=room-tok&email=heidi@example.com&type=data_room');
		const result = await runInviteSignUp(params, { email: 'heidi@example.com', password: 'Password123!' }, sendSignUp);

		assert.equal(result.ok, false);
		assert.equal(result.errors[0]?.extensions?.code, 'SIGN_UP_REQUIRES_INVITE');
		assert.equal(calls.length, 1);
	});

	it('sends a plain SignUp when invite_token is missing or blank', async () => {
		for (const query of ['email=ivan@example.com', 'invite_token=%20%20&type=app']) {
			calls.length = 0;
			requireInvite = false;

			const result = await runInviteSignUp(
				new URLSearchParams(query),
				{ email: 'ivan@example.com', password: 'Password123!' },
				sendSignUp,
			);

			assert.deepEqual(result, { ok: true, inviteClaimed: false });
			assert.equal(calls.length, 1);
			assert.equal('inviteToken' in calls[0]!.input, false);
		}
	});
});
