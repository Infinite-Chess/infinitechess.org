// scripts/cheatdetection/run-passes.ts

/**
 * Runs everything the retune's fitting reads: the rating deviations, every engine pass over every
 * corpus game, and the corpus they build. Each game is its own process. One that fails or hangs is
 * retried once, then reported after everything else is done.
 *
 * Resumable: rerun to continue, losing only the games in progress. A data directory holds one
 * engine build's results, and continuing it with another build or search code throws.
 *
 * Usage: npx tsx scripts/cheatdetection/run-passes.ts --snapshot=<path> --data=<dir> [--processes=N] [--games=<id,…>]
 * (`--games` rehearses on a few games, in a --data of their own.)
 */

import type { ChildProcess } from 'node:child_process';
import type { Pass } from './lib/corpus.js';

import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';

import timeutil from '../../src/shared/util/timeutil.js';
import icnconverter from '../../src/shared/chess/logic/icn/icnconverter.js';

import corpus from './lib/corpus.js';
import settings from './lib/settings.js';
import snapshot from './lib/snapshot.js';

// Types -----------------------------------------------------------------------

/** One game of a pass, and how much there is of it. */
interface Job {
	gameId: number;
	positions: number;
}

// Constants -------------------------------------------------------------------

const PROCESSES = Number(settings.flag('processes') ?? Math.max(1, os.availableParallelism() - 1));
/** The time-limited level-6 pass runs few enough at once that each gets a fast core to itself. */
const LEVEL6_PROCESSES = Math.min(4, PROCESSES);
const ATTEMPTS = 2;
/** Time allowed per position before a game counts as hung: ~9× the slowest pass's usual. */
const POSITION_TIME_LIMIT_MS = timeutil.toMillis(1, 'minutes');
const STARTUP_TIME_LIMIT_MS = timeutil.toMillis(5, 'minutes');
const PROGRESS_INTERVAL_MS = timeutil.toMillis(10, 'minutes');

const SCRIPTS = 'scripts/cheatdetection';
/** The engine, and the code that searches with it. Other shared chess code can change a pass's results too, but isn't covered. */
const SEARCH_SOURCES = [
	path.join(settings.ENGINE_PKG, 'apeiron.js'),
	path.join(settings.ENGINE_PKG, 'apeiron_bg.wasm'),
	`${SCRIPTS}/engine-pass.ts`,
	`${SCRIPTS}/lib/researchengine.ts`,
	'src/server/game/cheatdetection/engineAnalysisWorker.ts',
	'src/server/game/cheatdetection/gameReplay.ts',
	'src/shared/chess/logic/icn/engineicn.ts',
];

// State -----------------------------------------------------------------------

/** The scripts running now, which must not outlive this one. */
const children = new Set<ChildProcess>();

// Fingerprint -----------------------------------------------------------------

/** Identifies the engine build and the code searching with it. */
function fingerprint(): string {
	const hash = createHash('sha256').update(JSON.stringify(settings.SEARCH));
	for (const source of SEARCH_SOURCES) hash.update(readFileSync(source));
	return hash.digest('hex');
}

/**
 * Claims the data directory for this engine build and search code.
 * @throws If it holds another's results.
 */
function claimDataDirectory(): void {
	const stamp = corpus.file('fingerprint.txt');
	if (!existsSync(stamp)) {
		if (corpus.PASSES.some((pass) => corpus.readRecords(`${pass}-`).length > 0)) throw Error(`${settings.dataDir()} holds results of an unknown engine build: pass a new --data.`); // prettier-ignore
		writeFileSync(stamp, fingerprint());
	}
	checkFingerprint();
}

/** @throws If the engine build or search code isn't the one the data directory was started with. */
function checkFingerprint(): void {
	if (readFileSync(corpus.file('fingerprint.txt'), 'utf8') !== fingerprint()) throw Error(`The engine build or search code differs from what ${settings.dataDir()} was started with: restore it, or pass a new --data.`); // prettier-ignore
}

// Scripts ---------------------------------------------------------------------

/**
 * Runs a sibling script to its end, with this one's flags.
 * @throws If it fails, with its output, or outlasts `timeLimitMs`.
 */
function run(script: string, args: string[], timeLimitMs?: number): Promise<void> {
	const flags = process.argv.slice(2).filter((arg) => arg.startsWith('--'));
	const child = spawn(process.execPath, [...process.execArgv, `${SCRIPTS}/${script}.ts`, ...args, ...flags], { timeout: timeLimitMs, killSignal: 'SIGKILL' }); // prettier-ignore
	children.add(child);
	let output = '';
	child.stdout.on('data', (chunk) => (output += chunk));
	child.stderr.on('data', (chunk) => (output += chunk));
	return new Promise((resolve, reject) => {
		child.on('close', (code, signal) => {
			children.delete(child);
			if (code === 0) resolve();
			else reject(Error(`${script} ${args.join(' ')} ${signal ? `was killed (${signal})` : 'failed'}: ${output.trim()}`)); // prettier-ignore
		});
	});
}

// Passes ----------------------------------------------------------------------

/** Runs a pass over `jobs`, longest first so none is left running alone at the end. */
async function runPass(pass: Pass, jobs: Job[], processes: number): Promise<void> {
	const queue = [...jobs].sort((a, b) => b.positions - a.positions);
	const total = queue.reduce((sum, job) => sum + job.positions, 0);
	const start = Date.now();
	let done = 0;
	log(`${pass}: ${queue.length} games, ${total} positions`);
	const progress = setInterval(() => {
		const left = done ? ((Date.now() - start) * (total - done)) / done : undefined;
		log(`${pass}: ${Math.round((100 * done) / total)}%${left === undefined ? '' : `, about ${hours(left)} left`}`); // prettier-ignore
	}, PROGRESS_INTERVAL_MS);

	const work = async (): Promise<void> => {
		for (let job = queue.shift(); job; job = queue.shift()) {
			await runGame(pass, job);
			done += job.positions;
		}
	};
	await Promise.all(Array.from({ length: processes }, () => work()));
	clearInterval(progress);
	log(`${pass}: done in ${hours(Date.now() - start)}`);
}

/** Runs a pass over one game, retrying a failure. */
async function runGame(pass: Pass, { gameId, positions }: Job): Promise<void> {
	for (let attempt = 1; attempt <= ATTEMPTS; attempt++) {
		checkFingerprint();
		try {
			await run('engine-pass', [pass, String(gameId)], STARTUP_TIME_LIMIT_MS + positions * POSITION_TIME_LIMIT_MS); // prettier-ignore
			return;
		} catch (e) {
			log(`Attempt ${attempt} of ${ATTEMPTS}: ${(e as Error).message}`);
		}
	}
}

/** The games a pass hasn't covered yet. */
function remaining(pass: Pass, jobs: Job[]): Job[] {
	return jobs.filter((job) => !existsSync(corpus.file(corpus.passFile(pass, job.gameId))));
}

/** The games with moves pending off-line analysis, as build-corpus.ts just listed them. */
function pendingJobs(): Job[] {
	const byGame = Map.groupBy(corpus.loadPending(), (move) => move.gameId);
	return [...byGame].map(([gameId, moves]) => ({ gameId, positions: moves.length }));
}

// Logging ---------------------------------------------------------------------

/** Logs a line, stamped with the time. */
function log(message: string): void {
	console.log(`${new Date().toLocaleTimeString()}  ${message}`);
}

/** Formats a duration in hours. */
function hours(ms: number): string {
	return `${(ms / timeutil.toMillis(1, 'hours')).toFixed(1)} h`;
}

// Main ------------------------------------------------------------------------

process.on('exit', () => children.forEach((child) => child.kill('SIGKILL')));
for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const) process.on(signal, () => process.exit(1)); // prettier-ignore

claimDataDirectory();
const only = settings.flag('games')?.split(',').map(Number);
const games = snapshot.corpus().filter((row) => !only || only.includes(row.game_id)).map((row): Job => ({
	gameId: row.game_id,
	positions: (icnconverter.ShortToLong_Format(row.icn).moves?.length ?? 0) + 1,
})); // prettier-ignore
if (games.length === 0) throw Error('The corpus has none of those games.');

await run('reconstruct-rd', []);
await runPass('detector', remaining('detector', games), PROCESSES);
await runPass('cheater', remaining('cheater', games), PROCESSES);
await runPass('level6', remaining('level6', games), LEVEL6_PROCESSES);
await run('build-corpus', ['--all-lines']);
await runPass('offline', pendingJobs(), PROCESSES);
await run('build-corpus', ['--all-lines']);

const unfinished = corpus.PASSES.flatMap((pass) => (pass === 'offline' ? pendingJobs() : remaining(pass, games)).map((job) => `${pass} ${job.gameId}`)); // prettier-ignore
if (unfinished.length > 0) throw Error(`Every other game is done, but not: ${unfinished.join(', ')}. Rerun to retry them.`); // prettier-ignore
log(`Every pass is complete: ${games.length} games in ${settings.dataDir()}`);
