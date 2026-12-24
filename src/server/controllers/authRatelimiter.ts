// src/server/controllers/authRatelimiter.ts

/**
 * The script rate limits login/authentication attempts by a combination of the claimed
 * identifier — a username or an email — and the client's IP address.
 */

import type { Request, Response } from 'express';

import timeutil from '../../shared/util/timeutil.js';
import interpolate from '../../shared/util/interpolate.js';

import ip from '../utility/ip.js';
import logEvents from '../utility/logEvents.js';

// Types -----------------------------------------------------------------------

/** The recent login attempts of one identifier-IP combination. */
type AttemptRecord = {
	/** Attempts since the last cooldown ended. */
	attempts: number;
	cooldownSecs: number;
	/** Epoch ms of the last attempt let through. */
	lastAttemptAt: number;
	deletionTimer?: NodeJS.Timeout;
};

// Constants -------------------------------------------------------------------

/** Consecutive login attempts allowed before a temporary lockout. */
const MAX_LOGIN_ATTEMPTS = 3;
/** How much longer each lockout is than the one before it. */
const LOGIN_COOLDOWN_INCREMENTOR_SECS = 5;
/** How long after the last attempt a record is forgotten. */
const RECORD_LIFETIME_MS = timeutil.toMillis(5, 'minutes');

// State -----------------------------------------------------------------------

/** Every recent attempt record, by its {@link getKey} key. */
const attemptRecords = new Map<string, AttemptRecord>();

// Functions -------------------------------------------------------------------

/**
 * The key a login attempt is counted under: the claimed identifier and the client's IP.
 * @param identifier - The claimed username or email, already shape-checked.
 */
function getKey(req: Request, identifier: string): string {
	// The IP is server-derived and always last, so no crafted
	// identifier can forge the key of another client.
	return `${identifier}:${ip.get(req)}`;
}

/**
 * Counts a login attempt, unless the key is locked out, which this answers.
 * @returns Whether the attempt is allowed.
 */
function limitLogin(req: Request, res: Response, key: string): boolean {
	const now = Date.now();
	const record = attemptRecords.get(key) ?? { attempts: 0, cooldownSecs: 0, lastAttemptAt: now };
	attemptRecords.set(key, record);
	restartDeletionTimer(key, record);

	if (record.attempts >= MAX_LOGIN_ATTEMPTS) {
		const remainingSecs = record.cooldownSecs - (now - record.lastAttemptAt) / 1000;
		if (remainingSecs > 0) {
			const n = Math.ceil(remainingSecs);
			const authT = req.t.responses.auth;
			const template = n === 1 ? authT.login_retry_in_one : authT.login_retry_in_other;
			res.status(401).json({ message: interpolate.interpolate(template, { n }) });
			return false;
		}
		record.attempts = 0; // The cooldown is over.
	}

	record.attempts++;
	record.lastAttemptAt = now;
	return true;
}

/** Restarts the countdown to forgetting a record. */
function restartDeletionTimer(key: string, record: AttemptRecord): void {
	clearTimeout(record.deletionTimer);
	record.deletionTimer = setTimeout(() => attemptRecords.delete(key), RECORD_LIFETIME_MS);
}

/**
 * Locks the key out if its attempts have run out.
 * @param identityLabel - Who the log names as locked. Shape-checked, so safe to log verbatim.
 */
function onIncorrectPassword(key: string, identityLabel: string): void {
	const record = attemptRecords.get(key);
	// Forgotten already if another request entered the right password while this one was checked.
	if (record === undefined || record.attempts < MAX_LOGIN_ATTEMPTS) return;
	record.cooldownSecs += LOGIN_COOLDOWN_INCREMENTOR_SECS;
	logEvents.addAndPrint(
		`${identityLabel} got login locked for ${record.cooldownSecs} seconds`,
		'loginAttempts',
	);
}

/** Forgets the key's attempts. */
function onCorrectPassword(key: string): void {
	clearTimeout(attemptRecords.get(key)?.deletionTimer);
	attemptRecords.delete(key);
}

// Exports ---------------------------------------------------------------------

export default { getKey, limitLogin, onIncorrectPassword, onCorrectPassword };
