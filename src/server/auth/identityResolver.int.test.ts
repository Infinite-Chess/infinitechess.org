// src/server/auth/identityResolver.int.test.ts

/**
 * Integration test that a member whose role is taken away loses it at once, even if signed in.
 */

import { describe, it, expect, beforeAll } from 'vitest';

import { testRequest } from '../../tests/testRequest.js';
import integrationUtils from '../../tests/integrationUtils.js';

import databaseInit from '../database/databaseInit.js';
import memberManager from '../database/memberManager.js';
import databaseTables from '../database/databaseTables.js';

/** Asks for an admin-only endpoint with a session, returning the response's status. */
async function previewEmail(cookie: string): Promise<number> {
	const response = await testRequest().post('/api/admin/emails/preview').set('Cookie', cookie).send({ email: 'a@example.com' }); // prettier-ignore
	return response.status;
}

describe('identityResolver', () => {
	beforeAll(() => {
		databaseInit.buildSchema();
		databaseTables.clear();
	});

	it("ends an existing session's admin access once the role is taken away", async () => {
		const { user_id, cookie } = await integrationUtils.createAndLoginUser(['admin']);
		expect(await previewEmail(cookie)).toBe(200);
		memberManager.updateColumns(user_id, { roles: null });
		expect(await previewEmail(cookie)).toBe(404);
	});
});
