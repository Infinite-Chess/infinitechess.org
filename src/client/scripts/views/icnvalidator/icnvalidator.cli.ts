// src/client/scripts/views/icnvalidator/icnvalidator.cli.ts

/**
 * The ICN validator as a command, for testing changes to legal-move, check, checkmate or
 * game-end logic. It checks, on every core:
 * - A games json, with the movegen check, and a fingerprint to compare before and after.
 * - Made-up boards, against answers worked out independently. Any wrong one is a bug.
 *
 * Usage: npm run validate-icn -- <games.json> [--conclusions]
 *
 * --conclusions skips comparing legal moves, leaving how each game and board ends: enough for
 * a change to game-end logic alone, in a fraction of the time. Without it, the movegen check
 * needs the engine package in src/client/pkg/apeiron/pkg/: the release any build downloads,
 * or a local engine build (docs/systems/ENGINE.md).
 */

import type { WrongBoard } from './boardcheck.js';
import type { MovegenWasmModule } from './movegencheck.js';
import type { ChunkResults, ValidationRequest } from './icnvalidatorprotocol.js';

import fs from 'node:fs';
import os from 'node:os';
import { fork } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import jsutil from '../../../../shared/util/jsutil.js';

import chunks from './chunks.js';
import boardcheck from './boardcheck.js';
import chunkvalidator from './chunkvalidator.js';
import { SPRTGamesSchema } from './icnvalidatorprotocol.js';

// Types -----------------------------------------------------------------------

/** What the parent sends a child process. */
interface ChildRequest {
	games: ValidationRequest['games'];
	/** The numbers of the made-up boards to check, from `first` up to, but not including, `end`. */
	boards: { first: number; end: number };
	conclusionsOnly: boolean;
}

/** What a child process found. */
interface ChildResults {
	results: ChunkResults;
	wrongBoards: WrongBoard[];
}

/** What a child process sends back to the parent. */
type ChildResponse = ({ type: 'done' } & ChildResults) | { type: 'initerror'; message: string };

// Constants -------------------------------------------------------------------

/** The engine package the movegen check runs against. */
const ENGINE_DIR = new URL('../../../pkg/apeiron/pkg/', import.meta.url);

/** How many made-up boards are checked. Enough to reach a rare bug dozens of times. */
const BOARD_COUNT = 250_000;

/** The most wrong boards printed, since one bug can make thousands wrong. */
const MAX_BOARDS_PRINTED = 10;

// Parent Process --------------------------------------------------------------

/** Splits the games and made-up boards across one child process per core, then prints their merged results. */
async function runParent(args: string[]): Promise<void> {
	const [gamesPath, flag] = args;
	if (gamesPath === undefined || (flag !== undefined && flag !== '--conclusions'))
		throw Error('Usage: npm run validate-icn -- <games.json> [--conclusions]');
	const conclusionsOnly = flag === '--conclusions';
	const games = SPRTGamesSchema.parse(JSON.parse(fs.readFileSync(gamesPath, 'utf8')));
	const processCount = os.availableParallelism();
	const gameChunks = chunks.split(games, processCount);

	console.log(`Validating ${games.length} games on ${processCount} processes...`);
	const startTime = performance.now();
	const results = chunks.createResults();
	const wrongBoards: WrongBoard[] = [];
	const requests = Array.from({ length: processCount }, (_, i) =>
		runChild({
			games: gameChunks[i] ?? [],
			boards: {
				first: Math.floor((BOARD_COUNT * i) / processCount),
				end: Math.floor((BOARD_COUNT * (i + 1)) / processCount),
			},
			conclusionsOnly,
		}),
	);
	for (const child of await Promise.all(requests)) {
		chunks.mergeResults(results, child.results);
		wrongBoards.push(...child.wrongBoards);
	}
	printResults(results, games.length, conclusionsOnly);
	printWrongBoards(wrongBoards);
	console.log(`Finished in ${((performance.now() - startTime) / 1000).toFixed(0)} s`);
	if (results.successfulCount < games.length || wrongBoards.length > 0) process.exitCode = 1;
}

/** Validates one share of the work in a child process, resolving with what it found. */
function runChild(request: ChildRequest): Promise<ChildResults> {
	return new Promise((resolve, reject) => {
		const child = fork(fileURLToPath(import.meta.url));
		child.on('message', (response: ChildResponse) => {
			if (response.type === 'done') resolve(response);
			else reject(Error(response.message));
		});
		child.on('exit', (code) => {
			if (code !== 0) reject(Error(`A child process exited with code ${code}`));
		});
		child.send(request);
	});
}

/** Prints every failed game, the tallies, and the fingerprint, labelled by its kind. */
function printResults(results: ChunkResults, total: number, conclusionsOnly: boolean): void {
	results.errors.sort((a, b) => a.gameIndex - b.gameIndex);
	for (const { gameIndex, variant, phase, error } of results.errors) {
		console.log(`Game #${gameIndex} (${variant ?? 'unknown variant'}) ${phase}: ${error}`);
	}
	console.log(`
${results.successfulCount} / ${total} games passed
Failures: ICN ${results.icnconverterErrors} | formulator ${results.formulatorErrors} | illegal move ${results.illegalMoveErrors} | movegen ${results.movegenMismatchErrors} | termination ${results.terminationMismatchErrors}
Fingerprint${conclusionsOnly ? ' (conclusions only)' : ''}: ${results.fingerprint}`);
}

/** Prints how many made-up boards were wrong, and the shortest of them, ready to paste. */
function printWrongBoards(wrongBoards: WrongBoard[]): void {
	console.log(`Made-up boards: ${BOARD_COUNT} checked, ${wrongBoards.length} wrong`);
	wrongBoards.sort((a, b) => a.board.icn.length - b.board.icn.length);
	for (const { board, problem } of wrongBoards.slice(0, MAX_BOARDS_PRINTED)) {
		const modifier = board.slideLimit === undefined ? '' : ` (Slide Limit ${board.slideLimit})`;
		console.log(`The site ${problem}${modifier}: ${board.icn}`);
	}
}

// Child Process ---------------------------------------------------------------

/**
 * Loads the engine if needed, validates the games and made-up boards the parent sends, and
 * replies with what it found.
 */
function runChildProcess(reply: (response: ChildResponse) => void): void {
	process.once('message', async ({ games, boards, conclusionsOnly }: ChildRequest) => {
		let wasm: MovegenWasmModule | undefined;
		try {
			if (!conclusionsOnly) wasm = await loadEngine();
		} catch (error) {
			reply({ type: 'initerror', message: jsutil.getErrorMessage(error) });
			return;
		}
		const fingerprint = conclusionsOnly ? 'conclusions' : 'full';
		const results = await chunkvalidator.validate(games, { wasm, fingerprint }, () => {});
		const wrongBoards = boardcheck.check(boards.first, boards.end, conclusionsOnly);
		reply({ type: 'done', results, wrongBoards });
	});
}

/** Loads the engine package from its files, single-threaded. */
async function loadEngine(): Promise<MovegenWasmModule> {
	if (!fs.existsSync(ENGINE_DIR))
		throw Error('No engine package at src/client/pkg/apeiron/pkg/. Download it with `npm run setup:engine`.'); // prettier-ignore
	Object.assign(globalThis, { name: 'main' }); // wasm-bindgen-rayon's worker helper reads the worker global `name` on import
	const wasm = (await import(new URL('apeiron.js', ENGINE_DIR).href)) as MovegenWasmModule;
	await wasm.default({ module_or_path: fs.readFileSync(new URL('apeiron_bg.wasm', ENGINE_DIR)) });
	return wasm;
}

// Entry -----------------------------------------------------------------------

const sendToParent = process.send?.bind(process);
// Disconnects only once the reply is sent: disconnecting first can drop a large one, leaving the parent waiting.
if (sendToParent)
	runChildProcess((response) => sendToParent(response, undefined, undefined, () => process.disconnect())); // prettier-ignore
else await runParent(process.argv.slice(2));
