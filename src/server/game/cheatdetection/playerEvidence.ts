// src/server/game/cheatdetection/playerEvidence.ts

/**
 * Reads a player's stored evidence back as scored games, for the detector and the case review
 * alike: which games count, from the last 6 months or since their last closed case, and each
 * game's score against the rating they held going into it.
 */

import type { GameScore } from './bettingScore.js';
import type { Interaction } from './cheatDetectionTypes.js';
import type { MoveEvidence } from './moveEvidence.js';
import type { CheatCasesRecord } from '../../database/cheatCasesManager.js';
import type { AssessedEvidence } from '../../database/cheatAssessmentsManager.js';

import bettingScore from './bettingScore.js';
import cheatAssessmentsManager from '../../database/cheatAssessmentsManager.js';

// Types -----------------------------------------------------------------------

/** One assessed game of the player's, parsed and scored. */
export interface ScoredGame {
	game_id: number;
	/** When it was assessed, epoch ms: the order games count in. */
	assessedAt: number;
	player_number: number;
	evidence: MoveEvidence[];
	interaction: Interaction;
	/** Their rating and its deviation going into it. */
	elo_at_game: number;
	rating_deviation_at_game: number;
	/** Their skill ceiling going into it. */
	ceiling: number;
	score: GameScore;
}

// Reading ---------------------------------------------------------------------

/**
 * When a player's evidence counting up to `until` begins: 6 months before it, or just after
 * their last closed case, whichever is later. A verdict ends the evidence it judged.
 * @param cases - Every case of the player's.
 */
function windowStart(cases: CheatCasesRecord[], until: number): number {
	const lastClosed = Math.max(...cases.map((c) => c.closed_at ?? -Infinity));
	return Math.max(until - bettingScore.MAX_EVIDENCE_AGE_MS, lastClosed + 1);
}

/**
 * A player's games assessed from `since` to `until` (epoch ms), oldest first, scored, less those
 * voided before `until`.
 * @throws If a database error occurs.
 */
function read(user_id: number, since: number, until: number): ScoredGame[] {
	return cheatAssessmentsManager
		.getEvidence(user_id, since, until)
		.map((row) => toScoredGame(row));
}

/** One stored row, parsed and scored. */
function toScoredGame(row: AssessedEvidence): ScoredGame {
	const evidence: MoveEvidence[] = row.evidence === null ? [] : JSON.parse(row.evidence);
	const interaction: Interaction = JSON.parse(row.interaction);
	// Each game is judged against the rating the player held going into it.
	const ceiling = bettingScore.skillCeiling(bettingScore.MODEL, row.elo_at_game, row.rating_deviation_at_game); // prettier-ignore
	const moves = bettingScore.gameLogRatios(evidence, bettingScore.MODEL, ceiling);
	return {
		game_id: row.game_id,
		assessedAt: row.updated_at,
		player_number: row.player_number,
		evidence,
		interaction,
		elo_at_game: row.elo_at_game,
		rating_deviation_at_game: row.rating_deviation_at_game,
		ceiling,
		score: bettingScore.gameScore(moves, interaction),
	};
}

// Exports ---------------------------------------------------------------------

export default { windowStart, read };
