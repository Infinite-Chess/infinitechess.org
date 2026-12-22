// src/server/database/blacklistManager.ts

/**
 * This script handles queries to the email_blacklist table: addresses we no longer send to,
 * because mail to them hard-bounced or an admin banned them.
 */

import db from './database.js';
import logEvents from '../utility/logEvents.js';

// Types -----------------------------------------------------------------------

/** Why an email is blacklisted, stored in the email_blacklist table. */
type BlacklistReason =
	| 'bounce' // Mail to it permanently bounced
	| 'banned'; // Banned by an admin

// Functions -------------------------------------------------------------------

/**
 * Adds an email to the blacklist, if it isn't already.
 * @param email - The email to blacklist. It will automatically be lowercased.
 * @returns Whether it was added: false if it was already blacklisted.
 * @throws If a database error occurs.
 */
function add(email: string, reason: BlacklistReason): boolean {
	// Uses INSERT OR IGNORE so it doesn't crash if the email is already blacklisted.
	const { changes } = db.call(
		() =>
			db.run(`INSERT OR IGNORE INTO email_blacklist (email, reason) VALUES (?, ?)`, [
				// Stored lowercase: emails are case-insensitive, and we never keep mixed-case ones.
				email.toLowerCase(),
				reason,
			]),
		'Database error when blacklisting an email',
	);
	if (changes === 0) return false;
	logEvents.add(
		`Added ${logEvents.escapeUntrusted(email)} to blacklist for reason: ${reason}`,
		'blacklistLog',
	);
	return true;
}

/**
 * Removes an email from the blacklist, if it exists.
 * @param email - The email to remove from the blacklist. Case-insensitive.
 * @returns Whether it was removed: false if it wasn't blacklisted.
 * @throws If a database error occurs.
 */
function remove(email: string): boolean {
	const { changes } = db.call(
		() => db.run(`DELETE FROM email_blacklist WHERE email = ?`, [email.toLowerCase()]), // Lowercased to match the stored (lowercase) rows.
		'Database error when removing an email from the blacklist',
	);
	if (changes === 0) return false;
	logEvents.add(`Removed ${logEvents.escapeUntrusted(email)} from blacklist`, 'blacklistLog');
	return true;
}

/**
 * Why an email is blacklisted, or undefined if it isn't.
 * @param email - The email to check. Case-insensitive.
 * @throws If a database error occurs.
 */
function getReason(email: string): BlacklistReason | undefined {
	const query = 'SELECT reason FROM email_blacklist WHERE email = ?';
	const row = db.call(
		() => db.get<{ reason: BlacklistReason }>(query, [email.toLowerCase()]), // Lowercased to match the stored (lowercase) rows
		"Database error when reading an email's blacklist reason",
	);
	return row?.reason;
}

/**
 * Checks if an email is in the blacklist.
 * @param email - The email to check. Case-insensitive.
 * @throws If a database error occurs.
 */
function isBlacklisted(email: string): boolean {
	return getReason(email) !== undefined;
}

// Exports ---------------------------------------------------------------------

export default { add, remove, getReason, isBlacklisted };
