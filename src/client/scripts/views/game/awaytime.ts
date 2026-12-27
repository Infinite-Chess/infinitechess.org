// src/client/scripts/views/game/awaytime.ts

/**
 * Measures, for each of our moves in an online game, how the page lost us while we decided on that
 * move alone: how long it was unfocused or hidden during the opponent's turn and during ours, and
 * how long before the move we last came back. Sent with the move for engine-assistance detection:
 * consulting an engine in another tab or app leaves the page.
 */

import type { SubmitMoveMessage } from '../../../../shared/transport/serverbound.js';

import gamerules from '../../../../shared/chess/util/gamerules.js';

import gameslot from '../../game/chess/gameslot.js';
import { GameBus } from '../../board/GameBus.js';
import gamesession from '../../game/chess/gamesession.js';

// Types -----------------------------------------------------------------------

/** Whose turn time away counts toward. */
type Turn = 'opponent' | 'own';

/** The time away measured since our previous move. */
interface Measurement {
	/** Whose turn it counts toward now. */
	turn: Turn;
	/** How long the page was away, per turn, before {@link awaySince}. */
	awayMs: Record<Turn, number>;
	/** When the page lost us, while it still has. */
	awaySince: number | undefined;
	/** When the page last got us back. */
	returnedAt: number | undefined;
}

// State -----------------------------------------------------------------------

/** What's being measured, while we're playing. */
let measuring: Measurement | undefined;
/** Each of our moves' away time, by move index, so a resubmitted move carries the same. */
const byMove = new Map<number, SubmitMoveMessage['away']>();

// Events ----------------------------------------------------------------------

GameBus.addEventListener('game-loaded', () => {
	if (gamesession.getRole() === undefined) return; // Spectating.
	startMeasuring();
});
GameBus.addEventListener('moves-changed', () => onMovesChanged());
window.addEventListener('blur', onPresenceChange);
window.addEventListener('focus', onPresenceChange);
document.addEventListener('visibilitychange', onPresenceChange);

// Measuring -------------------------------------------------------------------

/** Starts measuring afresh, now. */
function startMeasuring(): void {
	measuring = {
		turn: getTurn(),
		awayMs: { opponent: 0, own: 0 },
		awaySince: isAway() ? performance.now() : undefined,
		returnedAt: undefined,
	};
}

/** Whose turn it is now. */
function getTurn(): Turn {
	return gamesession.isItOurTurn() ? 'own' : 'opponent';
}

/** A move was played or taken back. Records the time away of ours, then starts afresh. */
function onMovesChanged(): void {
	if (!measuring) return; // Not playing.
	const now = performance.now();
	bankAway(measuring, now);
	const { moves, gameRules } = gameslot.getGamefile()!;
	const lastIndex = moves.length - 1;
	const lastMover = gamerules.getColorThatPlayedMoveIndex(gameRules, lastIndex);
	if (lastMover === gamesession.getRole()) {
		byMove.set(lastIndex, summarize(measuring, now));
		startMeasuring();
	} else measuring.turn = getTurn();
}

/** The away time a move of ours made at `now` is sent with, or null if the page never lost us. */
function summarize(measurement: Measurement, now: number): SubmitMoveMessage['away'] {
	const { awayMs, awaySince, returnedAt } = measurement;
	if (awayMs.opponent + awayMs.own === 0) return null;
	const returnedMsBefore = awaySince !== undefined || returnedAt === undefined ? null : Math.round(now - returnedAt); // prettier-ignore
	return [Math.round(awayMs.opponent), Math.round(awayMs.own), returnedMsBefore];
}

/** Whether the page has lost us: it's hidden, or another window or app has focus. */
function isAway(): boolean {
	return document.hidden || !document.hasFocus();
}

/** The page lost or regained us. */
function onPresenceChange(): void {
	if (!measuring) return;
	const now = performance.now();
	if (isAway()) measuring.awaySince ??= now;
	else if (measuring.awaySince !== undefined) {
		bankAway(measuring, now);
		measuring.awaySince = undefined;
		measuring.returnedAt = now;
	}
}

/** Adds the ongoing time away, up to `now`, to the current turn's, continuing from `now`. */
function bankAway(measurement: Measurement, now: number): void {
	if (measurement.awaySince === undefined) return;
	measurement.awayMs[measurement.turn] += now - measurement.awaySince;
	measurement.awaySince = now;
}

/** The away time of our move at `moveIndex`, or null if the page never lost us, or it isn't ours. */
function getMove(moveIndex: number): SubmitMoveMessage['away'] {
	return byMove.get(moveIndex) ?? null;
}

// Exports ---------------------------------------------------------------------

export default { getMove };
