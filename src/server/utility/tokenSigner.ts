// src/server/utility/tokenSigner.ts

/**
 * Signs refresh tokens, and checks that one is ours and unexpired. A token doesn't contain which
 * member it belongs to: the `refresh_tokens` table stores that.
 */

import jwt from 'jsonwebtoken';
import crypto from 'crypto';

import timeutil from '../../shared/util/timeutil.js';

import env from '../config/env.js';

// Constants -------------------------------------------------------------------

/** The lifetime of a standard session refresh token, if never renewed. */
const DEFAULT_SESSION_EXPIRY_MS = timeutil.toMillis(48, 'hours');
// const DEFAULT_SESSION_EXPIRY_MS = timeutil.toMillis(20, 'seconds'); // For testing purposes.

/**
 * The lifetime of an extended session refresh token,
 * when "keep me logged in" is checked, if never renewed.
 */
const EXTENDED_SESSION_EXPIRY_MS = timeutil.toMillis(180, 'days'); // ~6 months

// Signing Tokens --------------------------------------------------------------

/**
 * Signs and generates a refresh token.
 * The refresh token is long-lived (hours-days) and should be stored in an httpOnly cookie (not accessible via JS).
 * @param expiryMillis - How long, in milliseconds, the token should remain valid.
 * @throws If the token fails to sign.
 */
function sign(expiryMillis: number): string {
	const refreshTokenExpirySecs = expiryMillis / 1000;
	return jwt.sign({}, env.REFRESH_TOKEN_SECRET, {
		// Longer-lived than access tokens, and stored in an httpOnly cookie
		expiresIn: refreshTokenExpirySecs,
		// All that tells apart two tokens signed within the same second.
		jwtid: crypto.randomUUID(),
	});
}

// Verifying Tokens ------------------------------------------------------------

/** Whether a refresh token is one we signed, and hasn't expired. */
function isValid(token: string): boolean {
	try {
		jwt.verify(token, env.REFRESH_TOKEN_SECRET);
		return true;
	} catch {
		// Verification failed. Not logged: every cause is expected — an expired token
		// (commonly a backgrounded/sleeping tab reusing a stale token), or a malformed/tampered
		// token (typically bots & scanners probing endpoints with junk bearer tokens).
		return false;
	}
}

// Exports ---------------------------------------------------------------------

export default {
	// Constants
	DEFAULT_SESSION_EXPIRY_MS,
	EXTENDED_SESSION_EXPIRY_MS,
	// Signing Tokens
	sign,
	// Verifying Tokens
	isValid,
};
