// src/server/game/cheatdetection/cheatDetection.ts

/**
 * Engine-assistance detection: stores every finished rated game's interaction data, assesses its
 * moves on the engine worker one game at a time, re-scores both players, opening a case on any
 * whose score crosses the case line, and prunes move evidence too old to count.
 *
 * The entry point and the queue. `moveEvidence.ts` judges each move, `analysisMatcher.ts`
 * collects analysis matches during the game, `bettingScore.ts` scores a player's games, and
 * `caseReview.ts` derives a case for its review.
 */

import type { Player } from '../../../shared/chess/util/typeutil.js';
import type { ServerGame } from '../gamemanager/serverGameTypes.js';
import type { CheatAssessmentsRecord } from '../../database/cheatAssessmentsManager.js';

import jsutil from '../../../shared/util/jsutil.js';
import timeutil from '../../../shared/util/timeutil.js';

import db from '../../database/database.js';
import logEvents from '../../utility/logEvents.js';
import caseReport from './caseReport.js';
import gameReplay from './gameReplay.js';
import moveEvidence from './moveEvidence.js';
import bettingScore from './bettingScore.js';
import gamesManager from '../../database/gamesManager.js';
import playerEvidence from './playerEvidence.js';
import engineAnalysis from './engineAnalysis.js';
import cheatCasesManager from '../../database/cheatCasesManager.js';
import playerGamesManager from '../../database/playerGamesManager.js';
import cheatAssessmentsManager from '../../database/cheatAssessmentsManager.js';
import cheatInteractionsManager from '../../database/cheatInteractionsManager.js';

// Constants -------------------------------------------------------------------

/** How often move evidence too old to count is pruned. */
const PRUNE_INTERVAL_MS = timeutil.toMillis(24, 'hours');

// State -----------------------------------------------------------------------

/** Games waiting for the engine worker, in the order they finished. */
const queue: number[] = [];
/** Whether {@link drain} is working through {@link queue}. */
let draining = false;

// Queue -----------------------------------------------------------------------

/** Re-queues the games a restart left queued, and starts the daily evidence prune. Call once at startup. */
function start(): void {
	pruneEvidence();
	setInterval(() => pruneEvidence(), PRUNE_INTERVAL_MS);
	try {
		queue.push(...cheatAssessmentsManager.getQueuedGameIds());
	} catch {
		return; // Already logged. New games still queue as they finish.
	}
	void drain();
}

/**
 * Stores a finalized game's interaction data and queues it for assessment, if it's one detection
 * judges: rated, played out and logged.
 */
function onFinalized(servergame: ServerGame): void {
	if (!servergame.match.rated || servergame.gameConclusion!.victor === undefined) return;
	const game_id = servergame.match.id;
	try {
		if (!gamesManager.isLogged(game_id)) return; // Its logging failed, which the logger already reported.
		const players = playerGamesManager.getOfGame(game_id, ['user_id', 'player_number']);
		const user_ids = players.map((p) => p.user_id);
		const interactions = players.map(({ user_id, player_number }) => {
			const interaction = JSON.stringify(servergame.match.playerData[player_number as Player]!.interaction); // prettier-ignore
			return { game_id, user_id, interaction };
		});
		// Together, so every assessment has its interaction row to be read back with.
		db.transaction(() => {
			cheatAssessmentsManager.queueGame(game_id, user_ids, Date.now());
			cheatInteractionsManager.recordGame(interactions);
		})();
	} catch {
		return; // Already logged.
	}
	queue.push(game_id);
	void drain();
}

/**
 * Assesses queued games one at a time, so the engine worker is never asked for two at once,
 * then stops the worker until the next game.
 */
async function drain(): Promise<void> {
	if (draining) return;
	draining = true;
	while (queue.length > 0) {
		const game_id = queue.shift()!;
		try {
			await assessGame(game_id);
		} catch (error) {
			if (error instanceof engineAnalysis.EngineLoadError) {
				// The build is broken until a redeploy restarts the server, whose start re-queues these.
				void logEvents.addAndPrint(`Cheat assessment paused, the engine can't load: ${error.message}`, 'errLog'); // prettier-ignore
				queue.length = 0;
				break;
			}
			void logEvents.addAndPrint(`Cheat assessment of game ${game_id} failed: ${jsutil.getErrorMessage(error)}`, 'errLog'); // prettier-ignore
			try {
				cheatAssessmentsManager.markFailed(game_id, Date.now());
			} catch {
				// Already logged. Still queued, so the next restart retries it.
			}
		}
	}
	engineAnalysis.stop();
	draining = false;
}

// Assessment ------------------------------------------------------------------

/**
 * Analyses a game, records each player's evidence from it, then re-scores both, even if the
 * engine couldn't analyse it: its interaction data still counts.
 * @throws If a database error occurs, the engine worker can't load, dies or wedges,
 * or a score isn't a finite number.
 */
async function assessGame(game_id: number): Promise<void> {
	const game = gamesManager.getData(game_id, ['icn', 'move_count']);
	if (!game) return; // Deleted while queued: its rows went with it.
	const players = playerGamesManager.getOfGame(game_id, ['user_id', 'player_number']);
	const reply = await engineAnalysis.analyse({ gameId: game_id, icn: game.icn }, game.move_count);

	const updated_at = Date.now();
	const records: CheatAssessmentsRecord[] = players.map(({ user_id, player_number }) => {
		if (reply.outcome !== 'analysed') return { game_id, user_id, updated_at, outcome: reply.outcome, evidence: null }; // prettier-ignore
		const parity = gameReplay.parityOf(game.icn, player_number);
		const evidence = moveEvidence.gather(reply.positions, reply.moves, parity);
		return {
			game_id,
			user_id,
			updated_at,
			outcome: 'analysed',
			evidence: JSON.stringify(evidence),
		};
	});
	if (reply.outcome === 'failed') void logEvents.addAndPrint(`Engine could not analyse game ${game_id}: ${reply.reason}`, 'errLog'); // prettier-ignore
	cheatAssessmentsManager.recordGame(records);

	for (const { user_id } of players) reviewPlayer(user_id);
}

/**
 * Re-scores a player over the games counting toward their score, opening a case and alerting
 * the admins if it crosses the line.
 * @throws If a database error occurs, or the score isn't a finite number.
 */
function reviewPlayer(user_id: number): void {
	const cases = cheatCasesManager.getOfUser(user_id);
	if (cases.some((c) => c.closed_at === null)) return; // Its evidence waits for a verdict.
	const now = Date.now();
	const games = playerEvidence.read(user_id, playerEvidence.windowStart(cases, now), now);
	const logScore = bettingScore.bestRun(games.map((game) => game.score)).logScore;
	// Load-bearing: a NaN score compares false against the line, so the player could never be flagged.
	if (!Number.isFinite(logScore)) throw Error(`User (${user_id})'s score is ${logScore}`);
	if (logScore < bettingScore.CASE_LOG_SCORE) return;
	const case_id = cheatCasesManager.open(user_id, now);
	caseReport.reportOpened(case_id);
}

// Pruning ---------------------------------------------------------------------

/** Deletes move evidence too old to count, except an open case's. Interaction data is kept. */
function pruneEvidence(): void {
	try {
		const deleted = cheatAssessmentsManager.removeAssessedBefore(Date.now() - bettingScore.MAX_EVIDENCE_AGE_MS); // prettier-ignore
		if (deleted > 0) void logEvents.addAndPrint(`Cleanup: Deleted ${deleted} expired cheat assessments.`, 'cleanupLog'); // prettier-ignore
	} catch {
		// Already logged. The next day's prune catches up.
	}
}

// Exports ---------------------------------------------------------------------

export default { start, onFinalized };
