// src/server/database/gamesManager.ts

/**
 * This script handles queries to the games table.
 */

import uuid from '../../shared/util/uuid.js';
import timeutil from '../../shared/util/timeutil.js';
import jsonutil from '../../shared/util/jsonutil.js';

import db from './database.js';

// Types -----------------------------------------------------------------------

/** Structure of a complete games record. */
export interface GamesRecord {
	game_id: number;
	date: string;
	base_time_seconds: number | null;
	increment_seconds: number | null;
	/**
	 * Preset variant code, or null for a
	 * custom-position game (position lives in the ICN).
	 */
	variant: string | null;
	/** 0 => false  1 => true */
	rated: 0 | 1;
	leaderboard_id: number | null;
	/** 0 => false  1 => true */
	private: 0 | 1;
	result: string;
	termination: string;
	move_count: number;
	time_duration_millis: number | null;
	/**
	 * Contains the moves list and clock timestamps,
	 * and if the variant is null (custom), the position as well.
	 */
	icn: string;
	/** Slide Limit modifier: max squares a sliding piece may travel. Null if the modifier is inactive. */
	mod_slide_limit: number | null;
	/** Epoch ms a confirmed case voided the game, or null if it never was. */
	voided_at: number | null;
}

type GamesColumn = keyof GamesRecord;

// Constants -------------------------------------------------------------------

/**
 * 62**4: Limit of unique game ids with 4-digit base-62 game ids! EXCLUSIVE.
 * Matches `memberManager`'s user-id cap, but nothing depends on the two being equal.
 */
const GAME_ID_UPPER_CAP: number = 14_776_336;

// Methods ---------------------------------------------------------------------

/**
 * Decodes a base62 game-id string (as it appears in `/game/:id`) into its numeric id.
 * @returns The numeric id, or `undefined` if the string is malformed, out of range, or
 * non-canonical (e.g. leading zeros) — ensuring each game has exactly one valid URL.
 */
function decodeID(idStr: string): number | undefined {
	let decoded: number;
	try {
		decoded = uuid.base62ToBase10(idStr);
	} catch {
		return undefined; // Invalid base62 characters
	}
	if (decoded >= GAME_ID_UPPER_CAP) return undefined; // Out of range
	// Prevents '000f6Ke' from being treated as game id 'f6Ke'
	if (uuid.base10ToBase62(decoded) !== idStr) return undefined; // Non-canonical encoding
	return decoded;
}

/**
 * Generates a game_id unique to all other game ids in the games table.
 * @returns - A unique game_id.
 * @throws If a database error occurs.
 */
function genUniqueID(): number {
	let id: number;
	do {
		id = Math.floor(Math.random() * GAME_ID_UPPER_CAP);
	} while (isLogged(id));
	return id;
}

/**
 * Whether a game of given id has a permanent record.
 * @throws If a database error occurs.
 */
function isLogged(game_id: number): boolean {
	const query = 'SELECT EXISTS(SELECT 1 FROM games WHERE game_id = ?) AS found';
	const row = db.call(
		() => db.get<{ found: 0 | 1 }>(query, [game_id]),
		`Error checking whether game_id "${game_id}" has a record`,
	);
	return Boolean(row?.found);
}

/**
 * Fetches specified columns of a single game from the games table based on game_id
 * @param game_id - The game_id of the game
 * @param columns - The columns to retrieve (e.g., ['game_id', 'date', 'rated']).
 * @returns An object containing the requested columns, or undefined if no match is found.
 * A miss is an expected outcome (e.g. games aborted before any moves are not stored).
 * @throws If invalid arguments are provided, or if a database error occurs.
 */
function getData<K extends GamesColumn>(
	game_id: number,
	columns: K[],
): Pick<GamesRecord, K> | undefined {
	return db.call(() => {
		db.assertColumnsValid(columns, 'games');

		const query = `SELECT ${columns.join(', ')} FROM games WHERE game_id = ?`;
		return db.get<Pick<GamesRecord, K>>(query, [game_id]);
	}, `Error when getting game data of game_id ${game_id}`);
}

/**
 * Fetches specified columns of multiple games from the games table based on list of game_ids.
 * @param game_id_list - A list of game_ids
 * @param columns - The columns to retrieve (e.g., ['game_id', 'date', 'rated']).
 * @returns An array of objects with the requested columns.
 * @throws If invalid arguments are provided, if any game is missing, or if a database error occurs.
 */
function getMultipleData<K extends GamesColumn>(
	game_id_list: number[],
	columns: K[],
): Pick<GamesRecord, K>[] {
	return db.call(
		() => {
			db.assertColumnsValid(columns, 'games');

			const placeholders = game_id_list.map(() => '?').join(', ');
			const query = `SELECT ${columns.join(', ')} FROM games WHERE game_id IN (${placeholders})`;
			const rows = db.all<Pick<GamesRecord, K>>(query, game_id_list);
			if (rows.length < game_id_list.length)
				throw new Error(`At least one missing game in games table for game_ids: ${jsonutil.ensureJSONString(game_id_list)}.`); // prettier-ignore
			return rows;
		},
		`Error when getting game data of game_ids ${jsonutil.ensureJSONString(game_id_list)}`,
	);
}

/** When a logged game ended, epoch ms. One logged before durations were recorded reads as ending when it started. */
function getEndTime(game: Pick<GamesRecord, 'date' | 'time_duration_millis'>): number {
	return timeutil.sqliteToTimestamp(game.date) + (game.time_duration_millis ?? 0);
}

// Writes ----------------------------------------------------------------------

// These intentionally skip `db.call`. Each runs inside its caller's transaction, whose failure is
// logged once where it rolls back: wrapping them would log the same error twice.

/**
 * Inserts one game record.
 * @throws If a database error occurs.
 */
function insert(record: GamesRecord): void {
	const query = `
		INSERT INTO games (
			game_id, date, base_time_seconds, increment_seconds, variant, rated,
			leaderboard_id, private, result, termination, move_count,
			time_duration_millis, icn, mod_slide_limit, voided_at
		) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
	`;
	db.run(query, [
		record.game_id, record.date, record.base_time_seconds, record.increment_seconds,
		record.variant, record.rated, record.leaderboard_id, record.private, record.result,
		record.termination, record.move_count, record.time_duration_millis, record.icn,
		record.mod_slide_limit, record.voided_at
	]); // prettier-ignore
}

/**
 * Updates specific columns of a logged game. Used when an
 * illegal-move report overturns an already-logged game's conclusion.
 * @param game_id - The game to update.
 * @param updates - Only the columns to change and their new values. `game_id` is not updatable.
 * @throws If invalid arguments are provided, or if a database error occurs.
 */
function update(game_id: number, updates: Partial<GamesRecord>): void {
	db.runRowUpdate({
		tableName: 'games',
		excludedColumns: ['game_id'],
		updates,
		errorContext: `updating game ${game_id}`,
		whereClause: 'game_id = ?',
		whereValues: [game_id],
	});
}

/**
 * Deletes a game row (cascades to player_games). Used when an illegal-move report overturns a
 * game down to zero moves — which is never stored, so the whole record is removed.
 * @param game_id - The game to delete.
 * @throws If a database error occurs.
 */
function remove(game_id: number): void {
	db.run('DELETE FROM games WHERE game_id = ?', [game_id]);
}

/**
 * Marks games voided as of `voided_at` (epoch ms).
 * @throws If a database error occurs.
 */
function markVoided(game_ids: number[], voided_at: number): void {
	const placeholders = game_ids.map(() => '?').join(', ');
	db.run(`UPDATE games SET voided_at = ? WHERE game_id IN (${placeholders})`, [voided_at, ...game_ids]); // prettier-ignore
}

// Exports ---------------------------------------------------------------------

export default {
	// Methods
	decodeID,
	genUniqueID,
	isLogged,
	getData,
	getMultipleData,
	getEndTime,
	// Writes
	insert,
	update,
	remove,
	markVoided,
};
