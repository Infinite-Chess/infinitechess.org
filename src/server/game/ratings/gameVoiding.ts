// src/server/game/ratings/gameVoiding.ts

/**
 * Voids games, then rebuilds every rating they touched as though they were never played.
 *
 * Every game since the earliest voided one is replayed in finishing order, but only for the players
 * a voided game changed: its players, and from then on anyone who plays a rated game against one of
 * them. Everyone else's stored values stay exactly as logged. Each affected player starts from the
 * rating their first affected game stored going in, which nothing before it changed.
 */

import type { VariantCode } from '../../../shared/chess/util/variantcodes.js';
import type { Leaderboard } from '../../../shared/chess/variants/leaderboardregistry.js';
import type { StoredRating } from '../../utility/ratingCalculation.js';
import type { CurrentRating } from './playerRatings.js';
import type { PlayerGameReplayRow } from '../../database/playerGamesManager.js';
import type { Player, PlayerGroup } from '../../../shared/chess/util/typeutil.js';

import timeutil from '../../../shared/util/timeutil.js';
import leaderboardregistry from '../../../shared/chess/variants/leaderboardregistry.js';

import gamesManager from '../../database/gamesManager.js';
import playerRatings from './playerRatings.js';
import ratingCalculation from '../../utility/ratingCalculation.js';
import playerGamesManager from '../../database/playerGamesManager.js';
import leaderboardsManager from '../../database/leaderboardsManager.js';

// Types -----------------------------------------------------------------------

/** One game of the replay. */
interface ReplayGame {
	game_id: number;
	/** Epoch ms it ended. */
	ended: number;
	leaderboard_id: Leaderboard;
	/** Whether it changes its players' ratings: rated, decided, and not voided. */
	changesRatings: boolean;
	rows: PlayerGameReplayRow[];
}

/** A player whose rating a voided game changed, and their rating as the replay stands. */
interface AffectedPlayer {
	user_id: number;
	leaderboard_id: Leaderboard;
	rating: StoredRating;
}

/** A player's rating on a leaderboard before and after a rebuild. */
interface RebuiltRating {
	user_id: number;
	leaderboard_id: Leaderboard;
	before: CurrentRating;
	after: CurrentRating;
}

// Voiding ---------------------------------------------------------------------

/**
 * Voids games as of `voided_at` (epoch ms), and rebuilds every rating they touched.
 * @returns When the earliest of them started (SQLite), and each rebuilt player's rating, but a
 * deleted account's, which has none.
 * @throws If a database error occurs.
 */
function voidGames(
	game_ids: number[],
	voided_at: number,
): { from: string; rebuilt: RebuiltRating[] } {
	gamesManager.markVoided(game_ids, voided_at);
	// A game started before them can't involve anyone they affect by its end: nobody plays two at once.
	const from = gamesManager.getMultipleData(game_ids, ['date']).map((game) => game.date).sort()[0]!; // prettier-ignore
	const affected = replay(readGames(from), new Set(game_ids));
	return { from, rebuilt: writeLeaderboards([...affected.values()]) };
}

// Replay ----------------------------------------------------------------------

/**
 * Every game started at or after `from` (SQLite), in the order they finished.
 * @throws If a database error occurs.
 */
function readGames(from: string): ReplayGame[] {
	const games = new Map<number, ReplayGame>();
	for (const row of playerGamesManager.getOfGamesSince(from)) {
		let game = games.get(row.game_id);
		if (game === undefined) {
			game = {
				game_id: row.game_id,
				ended: gamesManager.getEndTime(row),
				leaderboard_id: leaderboardregistry.ratingSourceOf(row.variant === null ? { kind: 'custom' } : { kind: 'preset', code: row.variant as VariantCode }), // prettier-ignore
				changesRatings: row.rated === 1 && row.voided_at === null,
				rows: [],
			};
			games.set(row.game_id, game);
		}
		if (row.score === null) game.changesRatings = false; // Aborted
		game.rows.push(row);
	}
	return [...games.values()].sort((a, b) => a.ended - b.ended || a.game_id - b.game_id);
}

/**
 * Replays the games for every player the newly voided ones affect, rewriting each of their rows.
 * @returns Each affected player, with their rating after the last game.
 * @throws If a database error occurs.
 */
function replay(games: ReplayGame[], newlyVoided: Set<number>): Map<string, AffectedPlayer> {
	/** Keyed by `user_id:leaderboard_id`. */
	const affected = new Map<string, AffectedPlayer>();
	for (const game of games) {
		const keyOf = (row: PlayerGameReplayRow): string => `${row.user_id}:${game.leaderboard_id}`;
		const isNewlyVoided = newlyVoided.has(game.game_id);
		if (!isNewlyVoided && !game.rows.some((row) => affected.has(keyOf(row)))) continue;

		const going: PlayerGroup<StoredRating> = {};
		for (const row of game.rows) going[row.player_number as Player] = affected.get(keyOf(row))?.rating ?? storedRatingOf(row); // prettier-ignore
		const victor = game.changesRatings ? (game.rows.find((row) => row.score === 1)?.player_number ?? null) as Player | null : undefined; // prettier-ignore
		const ratingData = ratingCalculation.rateGame(going, game.ended, victor);

		for (const row of game.rows) {
			const key = keyOf(row);
			const wasAffected = affected.has(key);
			if (!wasAffected && !game.changesRatings && !isNewlyVoided) continue; // Their values stand.
			const data = ratingData[row.player_number as Player]!;
			playerGamesManager.update(row.game_id, row.player_number as Player, {
				elo_at_game: data.elo_at_game,
				elo_change_from_game: data.elo_change_from_game ?? null,
				rating_deviation_at_game: data.rating_deviation_at_game,
				rating_deviation_after_game: data.rating_deviation_after_game ?? null,
			});
			const affect = (rating: StoredRating): void => void affected.set(key, { user_id: row.user_id, leaderboard_id: game.leaderboard_id, rating }); // prettier-ignore
			if (game.changesRatings) affect(ratingCalculation.storedRatingAfter(data, game.ended));
			// First affected by this voided game: carried on from the rating it went in with.
			else if (!wasAffected) affect({ ...going[row.player_number as Player]!, rd_last_update_date: timeutil.timestampToSqlite(game.ended) }); // prettier-ignore
		}
	}
	return affected;
}

/**
 * The rating a row stored going into its game, already grown up to the game's end, so the
 * replay grows it no further.
 */
function storedRatingOf(row: PlayerGameReplayRow): StoredRating {
	return { elo: row.elo_at_game, rating_deviation: row.rating_deviation_at_game, rd_last_update_date: null }; // prettier-ignore
}

// Leaderboards ----------------------------------------------------------------

/**
 * Writes each affected player's rebuilt rating to their leaderboard, unless their account is gone.
 * @returns Each written player's rating before and after.
 * @throws If a database error occurs.
 */
function writeLeaderboards(affected: AffectedPlayer[]): RebuiltRating[] {
	const now = Date.now();
	const rebuilt: RebuiltRating[] = [];
	for (const { user_id, leaderboard_id, rating } of affected) {
		const stored = leaderboardsManager.getPlayerRating(user_id, leaderboard_id);
		if (stored === undefined) continue;
		rebuilt.push({ user_id, leaderboard_id, before: playerRatings.toCurrent(stored, now), after: playerRatings.toCurrent(rating, now) }); // prettier-ignore
	}
	leaderboardsManager.setPlayerRatings(rebuilt.map(({ user_id, leaderboard_id, after }) => ({ user_id, leaderboard_id, ...after }))); // prettier-ignore
	return rebuilt;
}

// Exports ---------------------------------------------------------------------

export default { voidGames };
