// scripts/cheatdetection/engine-pass.ts

/**
 * Runs one engine pass over one corpus game, writing its records to the data directory whole or not
 * at all. run-passes.ts runs every pass over every game.
 *
 *   detector   the production engine worker itself, on every position
 *   cheater    a cheater's engine: MultiPV 3 at 800,000 nodes
 *   level6     the site's level-6 bot's move (250 ms each)
 *   offline    the detector's search of each position after a substituted move that
 *              build-corpus.ts listed as pending
 *
 * Every pass is node-limited except level6, which is time-limited: heavy machine use while it
 * runs can weaken its moves.
 *
 * Usage: npx tsx scripts/cheatdetection/engine-pass.ts <pass> <gameId> --snapshot=<path> --data=<dir>
 */

import type { GameRow } from './lib/snapshot.js';
import type { PositionAnalysis } from '../../src/server/game/cheatdetection/cheatDetectionTypes.js';
import type { DetectorRecord, OffLineRecord, Pass, PicksRecord } from './lib/corpus.js';

import icnmoves from '../../src/shared/chess/logic/icn/icnmoves.js';

import gameReplay from '../../src/server/game/cheatdetection/gameReplay.js';

import corpus from './lib/corpus.js';
import snapshot from './lib/snapshot.js';
import settings from './lib/settings.js';
import researchengine from './lib/researchengine.js';
import detectorworker from './lib/detectorworker.js';

// Constants -------------------------------------------------------------------

/** A cheater's engine: deeper than the detector, and differently configured, as a real one would be. */
const CHEATER_SEARCH = { multiPv: 3, nodes: 800_000 };
const LEVEL = 6;
const LEVEL_MS = 250;

// Passes ----------------------------------------------------------------------

/**
 * The detector pass: the production worker's analysis of every position of the game.
 * @throws If the engine failed on it.
 */
async function detectorPass(row: GameRow): Promise<DetectorRecord[]> {
	const worker = await detectorworker.start();
	const reply = await detectorworker.analyse(worker, { gameId: row.game_id, icn: row.icn });
	await worker.terminate();
	if (reply.outcome === 'failed') throw Error(reply.reason);
	return [{ gameId: row.game_id, reply }];
}

/** The cheater or level6 pass: the engine's choices at every ply a player moves from. */
async function picksPass(pass: 'cheater' | 'level6', row: GameRow): Promise<PicksRecord[]> {
	const game = await gameReplay.loadAtStart(row.icn);
	const moves = game.longformat.moves ?? [];
	const { turnOrder } = game.longformat.gameRules;
	const session = new researchengine.Session();
	const plies: PicksRecord['plies'] = moves.map((_, ply) => {
		const icn = gameReplay.engineIcn(game, moves.slice(0, ply));
		if (pass === 'level6') return researchengine.levelMove(icn, turnOrder[ply % turnOrder.length]!, LEVEL, LEVEL_MS) ?? null; // prettier-ignore
		return session.search(icn, CHEATER_SEARCH.multiPv, CHEATER_SEARCH.nodes)?.lines ?? null;
	});
	session.free();
	return [{ gameId: row.game_id, plies }];
}

/** The offline pass: the game's records so far, plus the detector's search of each of its pending positions. */
async function offlinePass(row: GameRow): Promise<OffLineRecord[]> {
	const game = await gameReplay.loadAtStart(row.icn);
	const moves = game.longformat.moves ?? [];
	const session = new researchengine.Session();
	const searches = corpus.loadPending().filter((pending) => pending.gameId === row.game_id).map(({ ply, move }): OffLineRecord => {
		const icn = gameReplay.engineIcn(game, [...moves.slice(0, ply), icnmoves.parseTokenMove(move)]);
		const searched = session.search(icn, settings.SEARCH.multiPv, settings.SEARCH.positionNodes);
		// Only what judging a move outside the lines reads: legal moves, check, and the top line's score.
		const position: PositionAnalysis = searched
			? { legal: searched.legal, inCheck: searched.inCheck, repeated: false, lines: searched.lines.slice(0, 1).map((l) => ({ ...l, captures: false, checks: false })), topByDepth: [] }
			: { refused: true };
		return { key: corpus.afterKey(row.game_id, ply, move), position };
	}); // prettier-ignore
	session.free();
	return [...corpus.readRecords<OffLineRecord>(corpus.passFile('offline', row.game_id)), ...searches]; // prettier-ignore
}

/** One game's records from a pass. */
async function run(pass: Pass, row: GameRow): Promise<object[]> {
	if (pass === 'detector') return detectorPass(row); // Its worker loads its own engine.
	await researchengine.load(settings.SEARCH.hashMb);
	return pass === 'offline' ? offlinePass(row) : picksPass(pass, row);
}

// Main ------------------------------------------------------------------------

const [name, gameId] = settings.positional();
const pass = corpus.PASSES.find((p) => p === name);
if (!pass || !gameId) throw Error(`Usage: engine-pass.ts <${corpus.PASSES.join('|')}> <gameId>`);
const row = snapshot.game(Number(gameId));
corpus.write(corpus.passFile(pass, row.game_id), await run(pass, row));
