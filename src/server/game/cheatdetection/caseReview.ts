// src/server/game/cheatdetection/caseReview.ts

/**
 * Builds everything an engine-assistance case is reviewed by. Its review, every number its page
 * shows, is derived from the stored evidence while the case is open and frozen by its verdict, so a
 * decided case shows what it was decided on.
 */

import type { Player } from '../../../shared/chess/util/typeutil.js';
import type { ScoredGame } from './playerEvidence.js';
import type { MoveEvidence } from './moveEvidence.js';
import type { AnalysisMatch } from './cheatDetectionTypes.js';
import type { BestRun, GameScore } from './bettingScore.js';
import type { CheatCasesRecord, OpenCase } from '../../database/cheatCasesManager.js';

import timeutil from '../../../shared/util/timeutil.js';
import icnconverter from '../../../shared/chess/logic/icn/icnconverter.js';

import bettingScore from './bettingScore.js';
import moveEvidence from './moveEvidence.js';
import gamesManager from '../../database/gamesManager.js';
import memberManager from '../../database/memberManager.js';
import engineAnalysis from './engineAnalysis.js';
import playerEvidence from './playerEvidence.js';
import cheatCasesManager from '../../database/cheatCasesManager.js';
import playerGamesManager from '../../database/playerGamesManager.js';

// Types -----------------------------------------------------------------------

/** A case, with everything it's reviewed by. */
export interface CaseView {
	record: CheatCasesRecord;
	/** Undefined once their account is deleted. */
	username: string | undefined;
	review: CaseReview;
	/** The player's other cases, oldest first. */
	otherCases: CheatCasesRecord[];
}

/**
 * A case's evidence and scores. Stored as JSON in cheat_cases once decided: changes to it or the
 * types inside it must keep old rows readable. cheatCasesAPI.int.test.ts renders a fixture of each
 * shape: add one per change.
 */
export interface CaseReview {
	/** Every game counting toward it, oldest first, up to its verdict or now. */
	games: CaseGame[];
	/** The score when it opened, over the games assessed by then. */
	atOpening: BestRun;
	/** The score now, or at its verdict, over all its games. */
	now: BestRun;
	/** The index of the first game of its run: where the detector judges the cheating began. */
	runStart: number;
	/** The natural log of the score that opens a case. */
	caseLogScore: number;
	detector: DetectorSettings;
}

/** The detector's settings as the review was derived. */
interface DetectorSettings {
	/** Win probability within which a move counts as good. */
	goodLoss: number;
	shallowDepth: number;
	deepFindDepth: number;
	/** How many lines the engine searches in each position. */
	lines: number;
	/** The good-move counts the models weigh alike, in order. */
	goodMoveGroups: readonly (readonly number[])[];
}

/** One game of a case. */
interface CaseGame {
	game_id: number;
	player_number: Player;
	/** Whether it was assessed by the time the case opened. */
	beforeOpening: boolean;
	/** Epoch ms it was played. */
	playedAt: number;
	/** 1 a win, 0.5 a draw, 0 a loss. */
	result: number;
	opponent_id: number;
	/** Their rating and its deviation going into it. */
	elo_at_game: number;
	rating_deviation_at_game: number;
	matches: CaseMatch[];
	score: GameScore;
	/** The case's natural-log score after it. */
	scoreAfter: number;
	/** Its moves' log ratio in the case's strongest bet: the sum of their {@link CaseMove.logRatio}. */
	movesLogScore: number;
	moves: CaseMove[];
}

/** One analysis match of a case's game. */
type CaseMatch = AnalysisMatch & {
	/** Its log weight, if it's tied by account or browser: network matches count only by density. */
	logWeight: number | undefined;
	/** Whether it's the match the game counts: its strongest by account or browser. */
	isStrongest: boolean;
};

/** One scored move of a case's game. */
interface CaseMove extends MoveEvidence {
	/** The move played, as its compact ICN token. */
	token: string;
	/** Its log likelihood ratio in the case's strongest bet. */
	logRatio: number;
	/** The index of the group of good-move counts its position falls in, as the models weigh them. */
	goodGroup: number;
}

// Building --------------------------------------------------------------------

/**
 * The full view of a case.
 * @throws If a database error occurs.
 */
function build(record: CheatCasesRecord): CaseView {
	const cases = cheatCasesManager.getOfUser(record.user_id);
	return {
		record,
		username: memberManager.getUsername(record.user_id),
		review: record.review === null ? derive(record, cases) : JSON.parse(record.review),
		otherCases: cases.filter((c) => c.case_id !== record.case_id),
	};
}

/**
 * An open case's review, from its player's stored evidence.
 * @param cases - Every case of the player's. The others are all closed: a player has one open at most.
 * @throws If a database error occurs.
 */
function derive(record: OpenCase, cases: CheatCasesRecord[]): CaseReview {
	const scored = playerEvidence.read(record.user_id, playerEvidence.windowStart(cases, record.opened_at)); // prettier-ignore
	const opened = scored.filter((game) => game.assessedAt <= record.opened_at);
	const atOpening = bettingScore.bestRun(opened.map((game) => game.score));
	const now = bettingScore.bestRun(scored.map((game) => game.score));
	const runStart = Math.min(atOpening.start, now.start);
	const bet = strongestBet(scored.slice(runStart));
	const scores = scored.map((game) => game.score);
	return {
		games: scored.map((game, i) => toCaseGame(game, record, bet, bettingScore.bestRun(scores.slice(0, i + 1)).logScore)), // prettier-ignore
		atOpening,
		now,
		runStart,
		caseLogScore: bettingScore.CASE_LOG_SCORE,
		detector: {
			goodLoss: moveEvidence.GOOD_LOSS,
			shallowDepth: moveEvidence.SHALLOW_DEPTH,
			deepFindDepth: moveEvidence.DEEP_FIND_DEPTH,
			lines: engineAnalysis.SEARCH.multiPv,
			goodMoveGroups: bettingScore.GOOD_MOVE_GROUPS,
		},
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
 * @param scoreAfter - The case's natural-log score after it.
 * @throws If a database error occurs.
 */
function toCaseGame(game: ScoredGame, record: OpenCase, bet: number, scoreAfter: number): CaseGame {
	// Assessed games always have their record: deleting one deletes its assessment.
	const stored = gamesManager.getData(game.game_id, ['date', 'icn'])!;
	const seats = playerGamesManager.getOfGame(game.game_id, ['user_id', 'score']);
	const own = seats.find((seat) => seat.user_id === record.user_id)!;
	const tokens = (icnconverter.ShortToLong_Format(stored.icn).moves ?? []).map((move) => move.token); // prettier-ignore
	return {
		game_id: game.game_id,
		player_number: game.player_number as Player,
		beforeOpening: game.assessedAt <= record.opened_at,
		playedAt: timeutil.sqliteToTimestamp(stored.date),
		result: own.score!, // Assessed games are never aborted.
		opponent_id: seats.find((seat) => seat.user_id !== record.user_id)!.user_id,
		elo_at_game: game.elo_at_game,
		rating_deviation_at_game: game.rating_deviation_at_game,
		matches: toCaseMatches(game),
		score: game.score,
		scoreAfter,
		movesLogScore: game.score.moves[bet]!,
		moves: game.evidence.map((move) => ({
			...move,
			token: tokens[move.ply]!,
			logRatio: bettingScore.moveLogRatios(move, bettingScore.MODEL, game.ceiling)[bet]!,
			goodGroup: bettingScore.goodMoveGroup(move.difficulty.goodMoves),
		})),
	};
}

/** A game's analysis matches, each with its weight and whether the game counts it. */
function toCaseMatches(game: ScoredGame): CaseMatch[] {
	const matches = game.interaction.matches.map(
		(match): CaseMatch => ({
			...match,
			logWeight:
				match.link === 'network'
					? undefined
					: Math.log(bettingScore.matchWeight(match.ply)),
			isStrongest: false,
		}),
	);
	// Of equally strong matches, the first stands for them.
	const strongest = matches.find((match) => match.logWeight === game.score.matchLogWeight);
	if (strongest) strongest.isStrongest = true;
	return matches;
}

// Exports ---------------------------------------------------------------------

export default { build };
