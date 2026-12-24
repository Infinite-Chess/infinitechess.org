// src/server/api/leaderboardAPI.ts

/**
 * Serves the ranked entries of a leaderboard to the client's leaderboard/profile script.
 */

import type { Request, Response } from 'express';
import type { Leaderboard } from '../../shared/chess/variants/leaderboardregistry.js';

import playerRatings from '../game/ratings/playerRatings.js';
import memberManager from '../database/memberManager.js';
import ratingCalculation from '../utility/ratingCalculation.js';
import leaderboardsManager from '../database/leaderboardsManager.js';

// Constants -------------------------------------------------------------------

/** Number of players returned when the request omits the `n_players` query param. */
const DEFAULT_N_PLAYERS = 50;

/** Maximum number of players allowed to be requested in a single request. */
const MAX_N_PLAYERS_REQUEST_CAP = 100;

// Functions -------------------------------------------------------------------

/**
 * `GET /api/leaderboards/:leaderboard_id/top` — returns the top N (`n_players`) players from
 * `start_rank`, plus the requester's own rank when `include_requester_rank` is set.
 */
function getData(req: Request, res: Response): void {
	/** ID of leaderboard to be fetched (lives in the path b/c it identifies the resource) */
	const leaderboard_id = Number(req.params['leaderboard_id']) as Leaderboard;

	/** Highest rank of player to fetch from leaderboard. 1-based; defaults to the top (rank 1). */
	const start_rank = req.query['start_rank'] !== undefined ? Number(req.query['start_rank']) : 1;

	/** Number of players to fetch from leaderboard. Page size; defaults to DEFAULT_N_PLAYERS. */
	const n_players =
		req.query['n_players'] !== undefined ? Number(req.query['n_players']) : DEFAULT_N_PLAYERS;

	/** Whether the server should also look for and return the rank of the user making the request */
	const include_requester_rank = req.query['include_requester_rank'] === 'true';

	if (
		!Number.isSafeInteger(leaderboard_id) ||
		!isPositiveInteger(start_rank) ||
		!isPositiveInteger(n_players)
	) {
		res.status(400).json({ message: 'Request incorrectly formatted.' });
		return;
	}
	if (n_players > MAX_N_PLAYERS_REQUEST_CAP) {
		res.status(400).json({ message: 'Too many leaderboard positions requested at once.' });
		return;
	}

	/** The user whose own rank is returned, if one was asked for. */
	const requester_id =
		include_requester_rank && req.memberInfo?.signedIn ? req.memberInfo.user_id : undefined;

	try {
		const top_players = leaderboardsManager.getTopPlayers(leaderboard_id, start_rank, n_players, ratingCalculation.UNCERTAIN_LEADERBOARD_RD); // prettier-ignore

		// Fetch every username on this page in ONE query.
		const usernameByUserID = getUsernamesByUserID(top_players.map((player) => player.user_id));
		const leaderboardData = top_players.map((player) => ({
			// Always defined: a leaderboard row cascades away with its member.
			username: usernameByUserID.get(player.user_id)!,
			elo: String(Math.round(player.elo)),
		}));

		const index_in_page = top_players.findIndex((player) => player.user_id === requester_id);
		const rank_string =
			requester_id === undefined
				? undefined
				: index_in_page !== -1
					? `#${start_rank + index_in_page}`
					: getRankString(requester_id, leaderboard_id);

		res.json({ leaderboardData, requesterData: { rank_string } });
	} catch {
		// already logged
		res.status(500).json({
			message: req.t.responses.errors.server_error,
		});
	}
}

/** Whether a number is a whole one from 1 up. */
function isPositiveInteger(value: number): boolean {
	return Number.isSafeInteger(value) && value >= 1;
}

/** Looks up the usernames of many members at once, keyed by their user_id. */
function getUsernamesByUserID(user_ids: number[]): Map<number, string> {
	const records = memberManager.getMultipleDataByCriteria(
		['user_id', 'username'],
		'user_id',
		user_ids,
	);
	return new Map(records.map((record) => [record.user_id, record.username]));
}

/** A member's displayed rank, e.g. `#42`, or `?` if they are unranked. */
function getRankString(user_id: number, leaderboard_id: Leaderboard): string {
	const rank = leaderboardsManager.getPlayerRank(user_id, leaderboard_id, ratingCalculation.UNCERTAIN_LEADERBOARD_RD); // prettier-ignore
	if (rank === undefined) return '?';

	// If the display elo contains a ?, then the rank should also contain a ?
	return playerRatings.get(user_id, leaderboard_id).confident ? `#${rank}` : `#${rank}?`;
}

// Exports ---------------------------------------------------------------------

export default { getData };
