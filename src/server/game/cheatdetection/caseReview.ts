// src/server/game/cheatdetection/caseReview.ts

/**
 * Derives everything an engine-assistance case is reviewed by, from the stored evidence: the
 * games it spans, which of them it opened on, its score then and now, each split into its terms,
 * and every scored move and analysis match. Nothing of it is stored: retuning the model re-scores
 * every case.
 */

import type { Player } from '../../../shared/chess/util/typeutil.js';
import type { BestRun } from './bettingScore.js';
import type { ScoredGame } from './playerEvidence.js';
import type { MoveEvidence } from './moveEvidence.js';
import type { CheatCasesRecord } from '../../database/cheatCasesManager.js';

import gameurl from '../../../shared/chess/util/gameurl.js';
import timeutil from '../../../shared/util/timeutil.js';
import icnconverter from '../../../shared/chess/logic/icn/icnconverter.js';

import bettingScore from './bettingScore.js';
import gamesManager from '../../database/gamesManager.js';
import memberManager from '../../database/memberManager.js';
import playerEvidence from './playerEvidence.js';
import cheatCasesManager from '../../database/cheatCasesManager.js';
import playerGamesManager from '../../database/playerGamesManager.js';

// Types -----------------------------------------------------------------------

/** A case, with everything it's reviewed by. */
export interface CaseView {
	record: CheatCasesRecord;
	/** Undefined once their account is deleted. */
	username: string | undefined;
	/** Every game counting toward it, oldest first, up to its verdict or now. */
	games: CaseGame[];
	/** The score when it opened, over the games assessed by then. */
	atOpening: BestRun;
	/** The score now, or at its verdict, over all its games. */
	now: BestRun;
	/** The index of the first game of its run: where the detector judges the cheating began. */
	runStart: number;
	/** The player's other cases, oldest first. */
	otherCases: CheatCasesRecord[];
}

/** One game of a case. */
interface CaseGame extends ScoredGame {
	/** Whether it was assessed by the time the case opened. */
	beforeOpening: boolean;
	/** Epoch ms it was played. */
	playedAt: number;
	/** 1 a win, 0.5 a draw, 0 a loss. */
	result: number;
	opponent: string | undefined;
	/** The game's page, from the player's side. */
	url: string;
	/** Its moves' score alone, the four bets averaged. */
	movesLogScore: number;
	moves: CaseMove[];
}

/** One scored move of a case's game. */
interface CaseMove extends MoveEvidence {
	/** The move played, as its compact ICN token. */
	token: string;
	/** Its log likelihood ratio in the case's strongest bet. */
	logRatio: number;
}

// Building --------------------------------------------------------------------

/**
 * The full view of a case.
 * @throws If a database error occurs.
 */
function build(record: CheatCasesRecord): CaseView {
	const cases = cheatCasesManager.getOfUser(record.user_id);
	const earlier = cases.filter((c) => c.closed_at !== null && c.closed_at < record.opened_at);
	const until = record.closed_at ?? Date.now();
	const scored = playerEvidence.read(record.user_id, playerEvidence.windowStart(earlier, record.opened_at), until); // prettier-ignore

	const opened = scored.filter((game) => game.assessedAt <= record.opened_at);
	const atOpening = bettingScore.bestRun(opened.map((game) => game.score));
	const now = bettingScore.bestRun(scored.map((game) => game.score));
	const runStart = Math.min(atOpening.start, now.start);
	const bet = strongestBet(scored.slice(runStart));

	return {
		record,
		username: memberManager.getDataByCriteria(['username'], 'user_id', record.user_id)
			?.username,
		games: scored.map((game) => toCaseGame(game, record, bet)),
		atOpening,
		now,
		runStart,
		otherCases: cases.filter((c) => c.case_id !== record.case_id),
	};
}

/** The index of the cheat fraction whose bet the games' moves favor most. */
function strongestBet(games: ScoredGame[]): number {
	const sums = bettingScore.MODEL.cheatFractions.map((_, i) => games.reduce((sum, game) => sum + game.score.moves[i]!, 0)); // prettier-ignore
	return sums.indexOf(Math.max(...sums));
}

/**
 * One scored game, with the game record's details.
 * @param bet - The cheat fraction whose log ratio each move is shown by.
 * @throws If a database error occurs.
 */
function toCaseGame(game: ScoredGame, record: CheatCasesRecord, bet: number): CaseGame {
	// Assessed games always have their record: deleting one deletes its assessment.
	const stored = gamesManager.getData(game.game_id, ['date', 'icn'])!;
	const seats = playerGamesManager.getOfGame(game.game_id, ['user_id', 'score']);
	const own = seats.find((seat) => seat.user_id === record.user_id)!;
	const opponent_id = seats.find((seat) => seat.user_id !== record.user_id)!.user_id;
	const tokens = (icnconverter.ShortToLong_Format(stored.icn).moves ?? []).map((move) => move.token); // prettier-ignore
	return {
		...game,
		beforeOpening: game.assessedAt <= record.opened_at,
		playedAt: timeutil.sqliteToTimestamp(stored.date),
		result: own.score!, // Assessed games are never aborted.
		opponent: memberManager.getDataByCriteria(['username'], 'user_id', opponent_id)?.username,
		url: gameurl.getGameUrl(game.game_id, game.player_number as Player),
		movesLogScore: bettingScore.averageLogRatio(game.score.moves),
		moves: game.evidence.map((move) => ({
			...move,
			token: tokens[move.ply]!,
			logRatio: bettingScore.moveLogRatios(move, bettingScore.MODEL, game.ceiling)[bet]!,
		})),
	};
}

// Exports ---------------------------------------------------------------------

export default { build };
