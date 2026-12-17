import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { nextPath } from '../next-path.ts';

const ORIGIN = 'http://localhost:3011';

describe('nextPath', () => {
	it('keeps a same-site path with its query and hash', () => {
		assert.equal(nextPath('/shifts/42?tab=volunteers#notes', ORIGIN), '/shifts/42?tab=volunteers#notes');
	});

	it('sends every off-site trick to the dashboard', () => {
		const bypasses = [
			'//evil.example',
			'/\\evil.example',
			'/%5Cevil.example',
			'/%5cevil.example',
			'/\t/evil.example',
			'/\n/evil.example',
			'/%09/evil.example',
			'/%2F%2Fevil.example',
			'/register/..//evil.example?invite_token=tok',
			'/.//evil.example',
			'/a/%2e%2e//evil.example',
			'/%5cevil.example?x=%',
			'/%2f/evil.example?x=%',
			'/%ZZ/evil.example',
			'https://evil.example',
			'javascript:alert(1)',
			'evil.example',
			'',
			null,
		];
		for (const value of bypasses) assert.equal(nextPath(value, ORIGIN), '/', JSON.stringify(value));
	});

	it('never traps sign-in by redirecting back to an auth page', () => {
		for (const value of [
			'/sign-in',
			'/sign-in/',
			'/sign-in//',
			'/sign-in?next=%2Fsign-in',
			'/sign-up',
			'/login',
			'/register',
			'/register/',
			'/register//',
			'/REGISTER',
			'/%72egister',
			'/REGISTER?invite_token=tok',
			'/%72egister?invite_token=tok',
			'/register//?invite_token=tok',
			'/register?email=bob%40example.com',
			'/register?invite_token=',
			'/register?invite_token=%20%20',
		]) {
			assert.equal(nextPath(value, ORIGIN), '/', JSON.stringify(value));
		}
	});

	it('keeps /register when an invitation link carries an invite_token', () => {
		const invite = '/register?invite_token=room-tok-123&email=bob%40example.com&type=data_room';
		assert.equal(nextPath(invite, ORIGIN), invite);
		const trailing = '/register/?invite_token=org-tok-123&type=org';
		assert.equal(nextPath(trailing, ORIGIN), trailing);
	});

	it('still rejects off-site tricks that carry an invite_token', () => {
		for (const value of [
			'//evil.example/register?invite_token=tok',
			'/\\evil.example/register?invite_token=tok',
			'https://evil.example/register?invite_token=tok',
		]) {
			assert.equal(nextPath(value, ORIGIN), '/', JSON.stringify(value));
		}
	});
});
