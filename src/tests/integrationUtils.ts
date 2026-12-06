// src/tests/integrationUtils.ts

/**
 * Shared setup for integration tests: signed-in test members, each with a fresh account.
 */

import type { Role } from '../server/types.js';

import { testRequest } from './testRequest.js';

import roles from '../server/controllers/roles.js';
import accountSeeder from '../server/controllers/accountSeeder.js';

// State -----------------------------------------------------------------------

/** Counter to ensure unique usernames for each test user */
let userCounter = 0;

// Functions -------------------------------------------------------------------

/**
 * Creates a new test user, logs them in, and returns their id, username and session cookie.
 * @param memberRoles - Given before login, since roles ride in the session.
 */
async function createAndLoginUser(memberRoles: Role[] = []): Promise<{
	user_id: number;
	username: string;
	cookie: string;
}> {
	userCounter++;
	const username = `ChessMaster${userCounter}`;
	const user_id = await accountSeeder.generate({
		username,
		email: `${username}@example.com`,
		password: 'Password123!',
	});
	for (const role of memberRoles) roles.add(user_id, role);

	const response = await testRequest()
		.post('/api/auth')
		.send({ username, password: 'Password123!' });

	// Extract the session cookies
	const cookies = response.headers['set-cookie'] as unknown as string[]; // set-cookie is actually an array
	const jwt = cookies.find((c) => c.startsWith('jwt='));
	const memberInfo = cookies.find((c) => c.startsWith('memberInfo='));

	if (!jwt || !memberInfo) throw new Error('Missing login cookies');

	// Return both combined
	return {
		user_id,
		username,
		cookie: [jwt, memberInfo].filter(Boolean).join(';'),
	};
}

// Exports ---------------------------------------------------------------------

export default {
	createAndLoginUser,
};
