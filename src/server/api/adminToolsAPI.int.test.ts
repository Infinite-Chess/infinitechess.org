// src/server/api/adminToolsAPI.int.test.ts

/**
 * Integration tests for the admin panel's email ban: refused on the email of a member the admin
 * doesn't outrank, while any admin can lift one.
 */

import type { Role } from '../types.js';

import { describe, it, expect, beforeAll } from 'vitest';

import { testRequest } from '../../tests/testRequest.js';
import integrationUtils from '../../tests/integrationUtils.js';

import roles from '../auth/roles.js';
import databaseInit from '../database/databaseInit.js';
import memberManager from '../database/memberManager.js';
import databaseTables from '../database/databaseTables.js';
import blacklistManager from '../database/blacklistManager.js';

/** The acting admin's session. */
let cookie: string;

/** Adds a member with the given roles, returning their email. */
function addMember(username: string, memberRoles: Role[] = []): string {
	const email = `${username}@example.com`;
	const user_id = memberManager.add(username, email, 'hash');
	for (const role of memberRoles) roles.add(user_id, role);
	return email;
}

/** Bans or unbans an email as the admin, returning the response's status. */
async function postEmail(action: 'ban' | 'unban', email: string): Promise<number> {
	const response = await testRequest().post(`/api/admin/emails/${action}`).set('Cookie', cookie).send({ email }); // prettier-ignore
	return response.status;
}

describe('Admin email bans', () => {
	beforeAll(async () => {
		databaseInit.buildSchema();
		databaseTables.clear();
		({ cookie } = await integrationUtils.createAndLoginUser(['admin']));
	});

	it('refuses to ban the email of a member of equal or higher role, however it is cased', async () => {
		for (const email of [addMember('Equal', ['admin']), addMember('Higher', ['owner'])]) {
			expect(await postEmail('ban', email.toUpperCase())).toBe(403);
			expect(blacklistManager.isBlacklisted(email)).toBe(false);
		}
	});

	it("bans a lower member's email, and one no account uses", async () => {
		for (const email of [addMember('Lower'), 'unused@example.com']) {
			expect(await postEmail('ban', email)).toBe(200);
			expect(blacklistManager.isBlacklisted(email)).toBe(true);
		}
	});

	it('lifts the blacklisting of a higher member whose email bounced', async () => {
		const email = addMember('Bounced', ['owner']);
		blacklistManager.add(email, 'bounce');
		expect(await postEmail('unban', email)).toBe(200);
		expect(blacklistManager.isBlacklisted(email)).toBe(false);
	});
});
