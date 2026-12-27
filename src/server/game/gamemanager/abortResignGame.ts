// src/server/game/gamemanager/abortResignGame.ts

/**
 * Handles the `abort`, `resign` and `engineresign` game actions: a player ending a live
 * game of their own accord, once the number of moves played says they may.
 *
 * Legality checks only — the ending itself is `gameLifecycle.ts`'s conclude().
 * Ending a game against an absent opponent lives in `claimDisconnect.ts`.
 */

import type { Player } from '../../../shared/chess/util/typeutil.js';
import type { ServerGame } from './serverGameTypes.js';

import moveutil from '../../../shared/chess/logic/moveutil.js';
import typeutil from '../../../shared/chess/util/typeutil.js';
import gamefileutility from '../../../shared/chess/logic/gamefileutility.js';

import logEvents from '../../utility/logEvents.js';
import gameUtility from './gameUtility.js';
import gameLifecycle from './gameLifecycle.js';

// Functions -------------------------------------------------------------------

/** Called when a client tries to abort a game. */
function abort(servergame: ServerGame): void {
	if (gamefileutility.isGameOver(servergame)) return;
	// Lenient if the last move is what made it resignable, as they
	// may have clicked abort just before that move reached them.
	if (
		moveutil.isGameResignable(servergame) &&
		!gameUtility.isGameBorderlineResignable(servergame)
	) {
		logEvents.addAndPrint(
			`Player tried to abort game ${servergame.match.id} when it's no longer abortable! Ignoring..`,
			'hackLog',
		);
		return;
	}

	gameLifecycle.conclude(servergame, { condition: 'aborted' });
}

/** Called when a client tries to resign a game. */
function resign(servergame: ServerGame, ourRole: Player): void {
	if (gamefileutility.isGameOver(servergame)) return;
	if (!moveutil.isGameResignable(servergame)) {
		logEvents.addAndPrint(
			`Player tried to resign game ${servergame.match.id} when it's not resignable yet! Ignoring..`,
			'hackLog',
		);
		return;
	}

	const opponentColor = typeutil.invertPlayer(ourRole);
	gameLifecycle.conclude(servergame, { victor: opponentColor, condition: 'resignation' });
}

/**
 * Called when a client reports that the engine opponent resigned.
 * Aborts the game instead if too few moves have been played for it to be resignable.
 */
function resignEngine(servergame: ServerGame): void {
	const engineParticipant = servergame.match.engineParticipant;
	if (!engineParticipant) return; // Not an engine game

	if (moveutil.isGameResignable(servergame)) resign(servergame, engineParticipant.color);
	else abort(servergame);
}

// Exports ---------------------------------------------------------------------

export default {
	abort,
	resign,
	resignEngine,
};
