// src/server/utility/ratingCalculation.ts

/**
 * Implementation of the Glicko-1 algorithm: the rating and rating-deviation changes
 * arising from a ranked game, how a deviation grows again over an idle rating period,
 * and when a deviation is low enough for its rating to be shown as confident.
 */

import type { Rating } from '../../shared/chess/util/metadatautil.js';

import timeutil from '../../shared/util/timeutil.js';
import { PlayerGroup, Player, players as p } from '../../shared/chess/util/typeutil.js';

// Types -----------------------------------------------------------------------

/** Type containing all relevant rating calculation quantities for a specific player */
type PlayerRatingData = {
	elo_at_game: number;
	/** Decayed up to the game, by {@link getTrueRD}. */
	rating_deviation_at_game: number;
	elo_after_game?: number;
	rating_deviation_after_game?: number;
	elo_change_from_game?: number;
};

/** A dictionary type with Players as keys, containing PlayerRatingData for each player */
export type RatingData = PlayerGroup<PlayerRatingData>;

/** A player's rating between games, as a leaderboard row holds it. */
export type StoredRating = {
	elo: number;
	rating_deviation: number;
	/** When the deviation last changed, as SQLite; null for a newcomer's. */
	rd_last_update_date: string | null;
};

// Constants -------------------------------------------------------------------

/** Default elo for a player not contained in a leaderboard. We use the same default across the leaderboards, to avoid confusion. */
const DEFAULT_LEADERBOARD_ELO = 1500.0;

/** Minimum elo for a player on a leaderboard. */
const MINIMUM_LEADERBOARD_ELO = 400.0;

/** Default rating deviation, used for Glicko-1 */
const DEFAULT_LEADERBOARD_RD = 350.0;

/**
 * Minimum rating deviation, used for Glicko-1
 *
 * 50 => ~+-8 elo change per game played.
 * 50 RD can be reached by playing 7-8 games per day.
 *
 * See: https://discord.com/channels/1114425729569017918/1260310049889189908/1373014556254670970
 */
const MINIMUM_LEADERBOARD_RD = 50.0;

/** The stored rating of a player not yet on a leaderboard. */
const NEWCOMER_RATING: StoredRating = {
	elo: DEFAULT_LEADERBOARD_ELO,
	rating_deviation: DEFAULT_LEADERBOARD_RD,
	rd_last_update_date: null,
};

/** Rating deviations above this are considered to be too uncertain and the user is excluded from leaderboards */
const UNCERTAIN_LEADERBOARD_RD = 220.0; // Requires 3 games to be placed on the leaderboard.

/** Constant c, used for Glicko-1 */
const c = 70;

/** Constant q, used for Glicko-1 */
const q = 0.00575646273;

/** Duration of a glicko-1 rating period, in milliseconds */
const RATING_PERIOD_DURATION = timeutil.toMillis(15, 'days');

/** Frequency of automatic RD update in database, in milliseconds */
const RD_UPDATE_FREQUENCY = timeutil.toMillis(24, 'hours');
// const RD_UPDATE_FREQUENCY = timeutil.toMillis(30, 'seconds'); // Testing

// Functions -------------------------------------------------------------------

/** The displayed {@link Rating} of a stored elo and rating deviation. */
function toRating(elo: number, rating_deviation: number): Rating {
	return { value: elo, confident: isRatingConfident(rating_deviation) };
}

/** Derives whether a stored rating deviation is low enough for the rating to be displayed as confident. */
function isRatingConfident(rating_deviation: number): boolean {
	return rating_deviation <= UNCERTAIN_LEADERBOARD_RD;
}

/**
 * Computes the effective rating deviation after idle decay, as for Glicko-1 algorithm.
 * @param now - The epoch ms to decay the deviation up to.
 */
function getTrueRD(
	rating_deviation: number,
	rd_last_update_date: string | null,
	now = Date.now(),
): number {
	if (rd_last_update_date === null) return rating_deviation;
	else {
		const last_rated_game_timestamp = timeutil.sqliteToTimestamp(rd_last_update_date);

		// fraction of elapsed time over length of a standard rating period -> noninteger in general
		const rating_periods_elapsed = Math.max(
			0,
			(now - last_rated_game_timestamp) / RATING_PERIOD_DURATION,
		);

		return Math.max(
			MINIMUM_LEADERBOARD_RD,
			Math.min(
				DEFAULT_LEADERBOARD_RD,
				Math.sqrt(rating_deviation ** 2 + rating_periods_elapsed * c ** 2),
			),
		);
	}
}

/** Function g of Glicko-1 algorithm */
function g(RD: number): number {
	return 1 / Math.sqrt(1 + (3 * q ** 2 * RD ** 2) / Math.PI ** 2);
}

/** Function E of Glicko-1 algorithm: expected outcome of game */
function E(r: number, r_opp: number, RD_opp: number): number {
	return 1 / (1 + 10 ** ((-g(RD_opp) * (r - r_opp)) / 400));
}

/** Function d^2 of Glicko-1 algorithm */
function d_squared(r: number, r_opp: number, RD_opp: number): number {
	const Es = E(r, r_opp, RD_opp);
	return 1 / (q ** 2 * g(RD_opp) ** 2 * Es * (1 - Es));
}

/** A player's new Glicko-1 rating, from a game's outcome, their rating r and RD, and the opponent's r_opp and RD_opp. */
function new_rating(
	outcome: 0 | 0.5 | 1,
	r: number,
	RD: number,
	r_opp: number,
	RD_opp: number,
): number {
	return Math.max(
		MINIMUM_LEADERBOARD_ELO,
		// prettier-ignore
		r + ( q / ( 1 / RD ** 2 + 1 / d_squared(r, r_opp, RD_opp) ) ) * g(RD_opp) * (outcome - E(r, r_opp, RD_opp)),
	);
}

/** A player's new Glicko-1 rating deviation, from their rating r and RD, and the opponent's r_opp and RD_opp. */
function new_RD(r: number, RD: number, r_opp: number, RD_opp: number): number {
	return Math.max(
		MINIMUM_LEADERBOARD_RD,
		// prettier-ignore
		Math.sqrt(1 / (1 / RD ** 2 + 1 / d_squared(r, r_opp, RD_opp))),
	);
}

/**
 * Takes ratingdata object as an input, with entries: elo_at_game and rating_deviation_at_game.
 * Computes rating data changes and returns ratingdata object by overwriting entries: elo_after_game, rating_deviation_after_game and elo_change_from_game.
 * MUTATING. Modifies original ratingdata object.
 */
function computeChanges(ratingdata: RatingData, victor: Player | null): RatingData {
	// Currently, only rating calculations for 2-player games with White vs Black are supported
	const playerCount = Object.keys(ratingdata).length;
	if (playerCount !== 2) throw Error('Rating changes are only supported in two player games!');
	if (ratingdata[p.WHITE] === undefined || ratingdata[p.BLACK] === undefined)
		throw Error("Missing White or Black's rating data!");

	const r1 = ratingdata[p.WHITE]!.elo_at_game;
	const r2 = ratingdata[p.BLACK]!.elo_at_game;
	const RD1 = ratingdata[p.WHITE]!.rating_deviation_at_game;
	const RD2 = ratingdata[p.BLACK]!.rating_deviation_at_game;
	const outcome_white = victor === p.WHITE ? 1 : victor === p.BLACK ? 0 : 0.5;
	const outcome_black = victor === p.WHITE ? 0 : victor === p.BLACK ? 1 : 0.5;

	ratingdata[p.WHITE]!.elo_after_game = new_rating(outcome_white, r1, RD1, r2, RD2);
	ratingdata[p.WHITE]!.rating_deviation_after_game = new_RD(r1, RD1, r2, RD2);
	ratingdata[p.WHITE]!.elo_change_from_game = ratingdata[p.WHITE]!.elo_after_game! - r1;

	ratingdata[p.BLACK]!.elo_after_game = new_rating(outcome_black, r2, RD2, r1, RD1);
	ratingdata[p.BLACK]!.rating_deviation_after_game = new_RD(r2, RD2, r1, RD1);
	ratingdata[p.BLACK]!.elo_change_from_game = ratingdata[p.BLACK]!.elo_after_game! - r2;

	return ratingdata;
}

/**
 * A game's ratings, from its players' stored ones: each goes in with their deviation grown
 * up to the game's end, and a game that changes ratings adds the changes.
 * @param ended - Epoch ms the game ended.
 * @param victor - Its winner, null for a draw, or undefined if it changes no ratings.
 */
function rateGame(
	going: PlayerGroup<StoredRating>,
	ended: number,
	victor: Player | null | undefined,
): RatingData {
	const ratingData: RatingData = {};
	for (const [player, rating] of Object.entries(going)) {
		ratingData[Number(player) as Player] = {
			elo_at_game: rating.elo,
			rating_deviation_at_game: getTrueRD(rating.rating_deviation, rating.rd_last_update_date, ended), // prettier-ignore
		};
	}
	return victor === undefined ? ratingData : computeChanges(ratingData, victor);
}

/** A player's stored rating after a game that changed it, by {@link rateGame}. */
function storedRatingAfter(data: PlayerRatingData, ended: number): StoredRating {
	return {
		elo: data.elo_after_game!,
		rating_deviation: data.rating_deviation_after_game!,
		rd_last_update_date: timeutil.timestampToSqlite(ended),
	};
}

// Exports ---------------------------------------------------------------------

export default {
	// Constants
	DEFAULT_LEADERBOARD_ELO,
	DEFAULT_LEADERBOARD_RD,
	NEWCOMER_RATING,
	UNCERTAIN_LEADERBOARD_RD,
	RD_UPDATE_FREQUENCY,
	// Functions
	toRating,
	getTrueRD,
	rateGame,
	storedRatingAfter,
};
