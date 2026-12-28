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
	/** How much its moves changed that score: the sum of their {@link CaseMove.logRatio}. */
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
	/** How much it changed the case's natural-log score. See {@link weighMoves}. */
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
	const scores = scored.map((game) => game.score);
	return {
		games: scored.map((game, i) => toCaseGame(game, record, scores.slice(0, i))),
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

/**
 * One scored game, with the game record's details.
 * @param earlier - The scores of the games before it, oldest first.
 * @throws If a database error occurs.
 */
function toCaseGame(game: ScoredGame, record: OpenCase, earlier: GameScore[]): CaseGame {
	// Assessed games always have their record: deleting one deletes its assessment.
	const stored = gamesManager.getData(game.game_id, ['date', 'icn'])!;
	const seats = playerGamesManager.getOfGame(game.game_id, ['user_id', 'score']);
	const own = seats.find((seat) => seat.user_id === record.user_id)!;
	const tokens = (icnconverter.ShortToLong_Format(stored.icn).moves ?? []).map((move) => move.token); // prettier-ignore
	const weights = weighMoves(game, earlier);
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
		scoreAfter: bettingScore.bestRun([...earlier, game.score]).logScore,
		movesLogScore: weights.reduce((sum, weight) => sum + weight, 0),
		moves: game.evidence.map((move, i) => ({
			...move,
			token: tokens[move.ply]!,
			logRatio: weights[i]!,
			goodGroup: bettingScore.goodMoveGroup(move.difficulty.goodMoves),
		})),
	};
}

/**
 * How much each of a game's scored moves changed the natural-log score, replayed in order on top of
 * the `earlier` games and the game's own matches. With what those matches changed, they add up to
 * exactly how much the game did. 0 while the score stays at its floor of 0.
 */
function weighMoves(game: ScoredGame, earlier: GameScore[]): number[] {
	const played = bettingScore.MODEL.cheatFractions.map(() => 0);
	const games = [...earlier, { ...game.score, moves: played }];
	let score = bettingScore.bestRun(games).logScore;
	return game.evidence.map((move) => {
		const ratios = bettingScore.moveLogRatios(move, bettingScore.MODEL, game.ceiling);
		ratios.forEach((ratio, i) => (played[i]! += ratio));
		const before = score;
		score = bettingScore.bestRun(games).logScore;
		return score - before;
	});
}

/** A game's analysis matches, each with its weight and whether the game counts it. */
function toCaseMatches(game: ScoredGame): CaseMatch[] {
	const strongest = bettingScore.strongestMatch(game.interaction.matches)?.match;
	return game.interaction.matches.map(
		(match): CaseMatch => ({
			...match,
			logWeight: bettingScore.countedLogWeight(match),
			isStrongest: match === strongest,
		}),
	);
}

// Exports ---------------------------------------------------------------------

export default { build };
