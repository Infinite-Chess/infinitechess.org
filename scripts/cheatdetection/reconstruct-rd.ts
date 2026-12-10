// scripts/cheatdetection/reconstruct-rd.ts

/**
 * Reconstructs every player's rating deviation going into every rated game, which prod's
 * player_games doesn't store, by replaying them in finishing order through the site's own Glicko-1
 * code. Checks the replay against the stored ratings, and writes { "<gameId>/<userId>": rd } to
 * rd.json.
 *
 * Usage: npx tsx scripts/cheatdetection/reconstruct-rd.ts --snapshot=<path>
 */

import type { GameRow } from './lib/snapshot.js';
import type { PlayerGroup } from '../../src/shared/chess/util/typeutil.js';
import type { StoredRating } from '../../src/server/utility/ratingCalculation.js';

import { writeFileSync } from 'node:fs';

import timeutil from '../../src/shared/util/timeutil.js';

import ratingCalculation from '../../src/server/utility/ratingCalculation.js';

import corpus from './lib/corpus.js';
import snapshot from './lib/snapshot.js';

// Constants -------------------------------------------------------------------

/** A newcomer's rating. */
const NEWCOMER: StoredRating = {
	elo: ratingCalculation.DEFAULT_LEADERBOARD_ELO,
	rating_deviation: ratingCalculation.DEFAULT_LEADERBOARD_RD,
	rd_last_update_date: null,
};

// Replay ----------------------------------------------------------------------

/** When a game finished, epoch ms. */
function finish(game: GameRow): number {
	return timeutil.sqliteToTimestamp(game.date) + (game.time_duration_millis ?? 0);
}

const games = snapshot.ratedGames().sort((a, b) => finish(a) - finish(b));
const ratings = new Map<string, StoredRating>();
const rds: Record<string, number> = {};
let checked = 0;
let maxError = 0;
for (const game of games) {
	const players = snapshot.players(game.game_id);
	if (players.length !== 2) continue;
	const keyOf = (userId: number): string => `${userId}/${game.leaderboard_id}`;
	const going: PlayerGroup<StoredRating> = {};
	for (const p of players) going[p.player_number] = ratings.get(keyOf(p.user_id)) ?? NEWCOMER; // prettier-ignore
	const decided = players.every((p) => p.score !== null);
	const victor = decided ? (players.find((p) => p.score === 1)?.player_number ?? null) : undefined; // prettier-ignore
	// As the game was logged: at its end.
	const ratingData = ratingCalculation.rateGame(going, finish(game), victor);

	for (const p of players) {
		const data = ratingData[p.player_number]!;
		rds[`${game.game_id}/${p.user_id}`] = data.rating_deviation_at_game;
		if (!decided) continue;
		if (p.elo_change_from_game !== null) {
			maxError = Math.max(
				maxError,
				Math.abs(p.elo_change_from_game - data.elo_change_from_game!),
			);
			checked++;
		}
		ratings.set(keyOf(p.user_id), ratingCalculation.storedRatingAfter(data, finish(game)));
	}
}

writeFileSync(corpus.file('rd.json'), JSON.stringify(rds));
console.log(`${games.length} rated games replayed; ${checked} stored rating changes reproduced within ${maxError.toFixed(4)}`); // prettier-ignore
