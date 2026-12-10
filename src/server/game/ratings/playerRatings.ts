// src/server/game/ratings/playerRatings.ts

/**
 * A member's rating on a leaderboard as the rest of the server reads it: their stored row with its
 * deviation decayed up to now, or the default a newcomer starts from. Also keeps every stored
 * rating deviation decaying while idle.
 */

import type { Rating } from '../../../shared/chess/util/metadatautil.js';
import type { Leaderboard } from '../../../shared/chess/variants/leaderboardregistry.js';
import type { StoredRating } from '../../utility/ratingCalculation.js';

import jsutil from '../../../shared/util/jsutil.js';

import logEvents from '../../utility/logEvents.js';
import ratingCalculation from '../../utility/ratingCalculation.js';
import leaderboardsManager from '../../database/leaderboardsManager.js';

// Types -----------------------------------------------------------------------

/** A member's current rating on a leaderboard. */
export type CurrentRating = {
	elo: number;
	rating_deviation: number;
};

// Reading ---------------------------------------------------------------------

/**
 * A member's displayed rating on a leaderboard, or a newcomer's if they aren't on it.
 * @throws If a database error occurs.
 */
function get(user_id: number, leaderboard_id: Leaderboard): Rating {
	const current = getCurrent(user_id, leaderboard_id);
	return ratingCalculation.toRating(current.elo, current.rating_deviation);
}

/**
 * A member's current rating on a leaderboard, or the default a newcomer starts from.
 * @throws If a database error occurs.
 */
function getCurrent(user_id: number, leaderboard_id: Leaderboard): CurrentRating {
	const stored = leaderboardsManager.getPlayerRating(user_id, leaderboard_id);
	if (stored === undefined) {
		return {
			elo: ratingCalculation.DEFAULT_LEADERBOARD_ELO,
			rating_deviation: ratingCalculation.DEFAULT_LEADERBOARD_RD,
		};
	}
	return toCurrent(stored);
}

/** A stored rating as it reads at `now`: its deviation grown by the idle time since it last changed. */
function toCurrent(rating: StoredRating, now = Date.now()): CurrentRating {
	return {
		elo: rating.elo,
		rating_deviation: ratingCalculation.getTrueRD(rating.rating_deviation, rating.rd_last_update_date, now), // prettier-ignore
	};
}

// Rating Deviation Decay ------------------------------------------------------

/** Calls {@link decayAll} every {@link ratingCalculation.RD_UPDATE_FREQUENCY} milliseconds. */
function startPeriodicDecay(): void {
	setInterval(() => decayAll(), ratingCalculation.RD_UPDATE_FREQUENCY);
}

/** Grows every stored rating deviation by the idle time since its last update. */
function decayAll(): void {
	try {
		const decayed = leaderboardsManager.getAll().map((entry) => ({ ...entry, ...toCurrent(entry) })); // prettier-ignore
		leaderboardsManager.setPlayerRatings(decayed);
		logEvents.addAndPrint(
			`Updated all rating deviations in leaderboard table.`,
			'leaderboardLog',
		);
	} catch (error: unknown) {
		const detail = jsutil.getErrorStack(error);
		logEvents.addAndPrint(
			`Error updating all rating deviations in leaderboard table: ${detail}`,
			'errLog',
		);
	}
}

// Exports ---------------------------------------------------------------------

export default {
	// Reading
	get,
	getCurrent,
	toCurrent,
	// Rating Deviation Decay
	startPeriodicDecay,
};
