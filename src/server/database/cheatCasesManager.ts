// src/server/database/cheatCasesManager.ts

/**
 * This script handles queries to the cheat_cases table: every case engine-assistance detection
 * opened on a player, and once an admin decides it, the verdict and the review it was decided on.
 * Kept permanently: verdicts are the detector's only confirmed labels.
 */

import db from './database.js';

// Types -----------------------------------------------------------------------

/** What an admin decided a case was. */
export type CaseVerdict = (typeof CASE_VERDICTS)[number];

/** One case, open or closed. */
export type CheatCasesRecord = OpenCase | ClosedCase;

/** What every case has. */
interface CaseBase {
	case_id: number;
	user_id: number;
	opened_at: number;
}

/** A case awaiting its verdict. */
export interface OpenCase extends CaseBase {
	closed_at: null;
	verdict: null;
	closed_by: null;
	review: null;
}

/** A decided case. */
export interface ClosedCase extends CaseBase {
	closed_at: number;
	verdict: CaseVerdict;
	closed_by: number;
	/** JSON CaseReview: the case as its verdict saw it. */
	review: string;
}

// Constants -------------------------------------------------------------------

/**
 * Every verdict. `warned` and `banned` both confirm engine use; `dismissed` is a false alarm.
 * Stored in cheat_cases.verdict.
 */
const CASE_VERDICTS = ['dismissed', 'warned', 'banned'] as const;

// Methods ---------------------------------------------------------------------

/**
 * Opens a case on the player.
 * @returns The new case's id.
 * @throws If a database error occurs, including if they already have an open case.
 */
function open(user_id: number, opened_at: number): number {
	const query = 'INSERT INTO cheat_cases (user_id, opened_at) VALUES (?, ?)';
	return db.call(
		() => Number(db.run(query, [user_id, opened_at]).lastInsertRowid),
		`Error opening a cheat case on user (${user_id})`,
	);
}

/**
 * Closes an open case with a verdict.
 * @param review - JSON CaseReview: the case as the verdict saw it.
 * @returns Whether it was still open: false if another admin closed it first.
 * @throws If a database error occurs.
 */
function close(
	case_id: number,
	verdict: CaseVerdict,
	closed_by: number,
	closed_at: number,
	review: string,
): boolean {
	const query = 'UPDATE cheat_cases SET closed_at = ?, verdict = ?, closed_by = ?, review = ? WHERE case_id = ? AND closed_at IS NULL'; // prettier-ignore
	return db.call(
		() => db.run(query, [closed_at, verdict, closed_by, review, case_id]).changes > 0,
		`Error closing cheat case ${case_id}`,
	);
}

/**
 * One case.
 * @throws If a database error occurs.
 */
function get(case_id: number): CheatCasesRecord | undefined {
	return db.call(
		() => db.get<CheatCasesRecord>('SELECT * FROM cheat_cases WHERE case_id = ?', [case_id]),
		`Error getting cheat case ${case_id}`,
	);
}

/**
 * Every open case, oldest first.
 * @throws If a database error occurs.
 */
function getOpen(): CheatCasesRecord[] {
	return db.call(
		() => db.all<CheatCasesRecord>('SELECT * FROM cheat_cases WHERE closed_at IS NULL ORDER BY opened_at'), // prettier-ignore
		'Error getting the open cheat cases',
	);
}

/**
 * The most recently closed cases, newest first.
 * @throws If a database error occurs.
 */
function getRecentlyClosed(limit: number): ClosedCase[] {
	return db.call(
		() => db.all<ClosedCase>('SELECT * FROM cheat_cases WHERE closed_at IS NOT NULL ORDER BY closed_at DESC LIMIT ?', [limit]), // prettier-ignore
		'Error getting the recently closed cheat cases',
	);
}

/**
 * Every case of a player, oldest first.
 * @throws If a database error occurs.
 */
function getOfUser(user_id: number): CheatCasesRecord[] {
	return db.call(
		() => db.all<CheatCasesRecord>('SELECT * FROM cheat_cases WHERE user_id = ? ORDER BY opened_at', [user_id]), // prettier-ignore
		`Error getting the cheat cases of user (${user_id})`,
	);
}

// Exports ---------------------------------------------------------------------

export default { CASE_VERDICTS, open, close, get, getOpen, getRecentlyClosed, getOfUser };
