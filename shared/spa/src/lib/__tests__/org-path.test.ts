import assert from 'node:assert/strict';
import { test } from 'node:test';

import { orgHref, splitOrgPath, switchOrgHref } from '../org-path.ts';

const ORG = '0b9c3a4e-5f61-4c2d-9e8f-1a2b3c4d5e6f';

test('the organization is the first path segment, and pages read the path under it', () => {
	assert.deepEqual(splitOrgPath(`/${ORG}/deals/view/`), { orgId: ORG, path: '/deals/view/' });
	assert.deepEqual(splitOrgPath(`/${ORG}`), { orgId: ORG, path: '/' });
	assert.deepEqual(splitOrgPath(`/${ORG}/`), { orgId: ORG, path: '/' });
	// A route segment is never mistaken for an organization.
	assert.deepEqual(splitOrgPath('/deals/view/'), { orgId: null, path: '/deals/view/' });
	assert.deepEqual(splitOrgPath('/'), { orgId: null, path: '/' });
});

test('app links stay under the active organization; sign-in and other sites do not', () => {
	assert.equal(orgHref('/', ORG), `/${ORG}/`);
	assert.equal(orgHref('/deals/view/?id=7', ORG), `/${ORG}/deals/view/?id=7`);
	assert.equal(orgHref('/sign-in?next=%2Fdeals', ORG), '/sign-in?next=%2Fdeals');
	assert.equal(orgHref('/register/', ORG), '/register/');
	assert.equal(orgHref('https://example.com/a', ORG), 'https://example.com/a');
	assert.equal(orgHref('//example.com/a', ORG), '//example.com/a');
	// A link that already names an organization (the switcher's) is not nested in the current one.
	const other = '6f5e4d3c-2b1a-4f8e-9d2c-4e3a9c0b1f2a';
	assert.equal(orgHref(`/${other}/deals/`, ORG), `/${other}/deals/`);
	// Outside an organization (signed out, or the app has no switcher), links stay as written.
	assert.equal(orgHref('/deals', null), '/deals');
});

test('switching organizations keeps the section and drops the record', () => {
	assert.equal(switchOrgHref(ORG, '/deals/view/'), `/${ORG}/deals/`);
	assert.equal(switchOrgHref(ORG, '/'), `/${ORG}/`);
	assert.equal(switchOrgHref(ORG, '/access'), `/${ORG}/access/`);
});
