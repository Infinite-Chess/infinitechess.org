// src/client/scripts/views/game/resyncer.ts

/**
 * Reconciles our board against the server's authoritative state — rewinding/forwarding moves until
 * they match, submitting any moves the server never saw, and applying the conclusion.
 *
 * Runs for every `gamestate` message that arrives while a board is loaded: the `subscribe` reply on a
 * live reconnect (socket reopened), or a live push (e.g. the game concluded the instant we moved).
 */

import type { Mesh } from '../../board/rendering/piecemodels.js';
import type { GameFile } from '../../../../shared/chess/logic/gamefile.js';
import type { GameStateFull } from '../../../../shared/transport/clientbound.js';
import type { MoveRecord, MoveTagged } from '../../../../shared/chess/logic/movepiece.js';
import type { MovePacket, GameConclusion } from '../../../../shared/chess/util/typeschemas.js';

import icnmoves from '../../../../shared/chess/logic/icn/icnmoves.js';
import gamerules from '../../../../shared/chess/util/gamerules.js';
import winconutil from '../../../../shared/chess/util/winconutil.js';
import movevalidation from '../../../../shared/chess/logic/movevalidation.js';

import gameslot from '../../game/chess/gameslot.js';
import premoves from '../../game/chess/premoves.js';
import selection from '../../game/chess/selection.js';
import onlinegame from './onlinegame.js';
import gamesession from '../../game/chess/gamesession.js';
import guigamemeta from '../../game/gui/guigamemeta.js';
import { GameBus } from '../../board/GameBus.js';
import movesequence from '../../game/chess/movesequence.js';
import guispectators from './gui/guispectators.js';
import movesendreceive from './movesendreceive.js';

// Functions -------------------------------------------------------------------

/**
 * Reconciles our board against a `gamestate` message — a live reconnect reply, or a push (e.g. the
 * game concluded the instant we moved). The game may not always be over.
 * @returns Whether we adopted the server's state. False if we refused it because it contained an
 * illegal opponent move, leaving our board deliberately short of the server's.
 */
function handleGameState(
	gamefile: GameFile,
	mesh: Mesh | undefined,
	message: GameStateFull,
): boolean {
	const claimedGameConclusion = message.gameConclusion;
	if (message.finalized) onlinegame.onFinalized();

	/**
	 * Make sure we are in sync with the final move list.
	 * We need to do this because sometimes the game can end before the
	 * server sees our move, but on our screen we have still played it.
	 */
	const adoptedMoves = synchronizeMovesList(gamefile, mesh, message.moves, claimedGameConclusion, message.forceSync ?? false); // prettier-ignore
	if (!adoptedMoves) return false;

	onlinegame.setParticipantState(message.participantState);

	// Adjust the timer whose turn it is depending on ping.
	movesendreceive.applyClockValues(gamefile, message.clockValues);

	// For online games, the server is boss, so if they say the game is over, conclude it here.
	if (claimedGameConclusion) gameslot.concludeGame();

	// A finalized rated game carries its deltas — show them.
	if (message.ratingChanges) guigamemeta.showRatingChanges(message.ratingChanges);

	guispectators.updateSpectatorCount(message.spectators);

	return true;
}

/**
 * Makes our game match the server's moves and conclusion, rewinding moves it lacks and forwarding
 * ones we lack. But if the game is still going, and all it lacks is moves of ours, submits those
 * instead. They can differ if either player moved while we were disconnected, or if we moved just
 * as the game ended. Often they already match.
 * @param claimedGameConclusion - How the game ended according to the server, if it's over.
 * @param forceSync - Whether to match the server exactly, never submitting moves it lacks.
 * @returns Whether we adopted the server's state. False if it contained an illegal opponent move.
 */
function synchronizeMovesList(
	gamefile: GameFile,
	mesh: Mesh | undefined,
	moves: MovePacket[],
	claimedGameConclusion: GameConclusion | undefined,
	forceSync: boolean,
): boolean {
	/** The index of the latest move in the game we agree with the server on. -1 = starting position. */
	const latestMatchingMoveIndex = findLatestMatchingMoveIndex(gamefile.moves, moves);

	// Early exit case. If the server's moves list is a strict prefix of ours, and every move
	// it's missing is one we're allowed to submit, don't modify our moves — just submit them.
	// Skip this if forceSync is set — the server wants us to match its state exactly
	// (e.g. it rejected our last move as illegal).
	const serverIsBehindUs =
		latestMatchingMoveIndex === moves.length - 1 && gamefile.moves.length > moves.length;
	if (
		!forceSync &&
		!claimedGameConclusion &&
		serverIsBehindUs &&
		mayWeSubmitMovesFrom(gamefile, moves.length)
	) {
		console.log(`Submitting the ${gamefile.moves.length - moves.length} move(s) the server is behind on after resyncing.`); // prettier-ignore
		movesendreceive.submitMovesFrom(gamefile, moves.length);
		return true;
	}

	const originalMoveIndex = gamefile.state.local.moveIndex;
	movesequence.viewFront(gamefile, mesh, false);
	let aChangeWasMade = false;

	// Rewind moves until we reach the first move we agree with the server on.
	// Catches our move if we moved RIGHT after the game ended but we haven't seen the conclusion.
	for (let i = gamefile.moves.length - 1; i > latestMatchingMoveIndex; i--) {
		console.log(`Rewinding move index ${i} while resyncing to online game.`);
		movesequence.rewindMove(gamefile, mesh);
		aChangeWasMade = true;
	}

	/** The conclusion the server's last move reached. Non-move-triggered ones (e.g. resignation) came after it. */
	const lastMoveConclusion =
		claimedGameConclusion &&
		winconutil.isConclusionMoveTriggered(claimedGameConclusion.condition)
			? claimedGameConclusion
			: undefined;
	const validated = onlinegame.isValidated(gamefile);

	let opponentPlayedIllegalMove: boolean = false;
	/** Whether or not we forwarded at least one of OUR OWN moves the server had that we didn't. */
	let atleastOneOfOurMovesWasForwarded: boolean = false;

	// Forward moves until we perfectly match the server's moves list.
	premoves.performWithUnapplied(gamefile, mesh, () => {
		const ourColor = gamesession.getRole();
		for (let i = latestMatchingMoveIndex + 1; i < moves.length; i++) {
			// Incrementally add the server's correct moves to our own moves list
			const isLastMove = i === moves.length - 1;
			const playerOfMove = gamerules.getColorThatPlayedMoveIndex(gamefile.gameRules, i);
			const isOpponentMove = playerOfMove !== ourColor;

			const thisShortmove = moves[i]!;
			// Guaranteed by the server to be parsable.
			const moveTagged: MoveTagged = icnmoves.parseTokenMove(thisShortmove.token);

			// ATTACHES ANY SPECIAL TAGS to the move. Only an opponent's conclusion needs verifying.
			const conclusion = validated || !isOpponentMove ? 'trusted' : isLastMove ? lastMoveConclusion : undefined; // prettier-ignore
			const moveValidationResult = movevalidation.isReceivedMoveLegal(gamefile, moveTagged, conclusion); // prettier-ignore

			if (isOpponentMove) {
				// Report cheating if the server allows us
				movesendreceive.checkAndReportIllegalOpponentMove(gamefile, moveValidationResult, thisShortmove.token, i + 1); // prettier-ignore
				if (!moveValidationResult.valid) {
					opponentPlayedIllegalMove = true;
					return false; // Don't physically play premoves
				}
			} else {
				atleastOneOfOurMovesWasForwarded = true;
			}

			// Automatically cancels animations of forwarded moves in previous loops
			movesequence.makeMoveAndAnimate(gamefile, mesh, moveTagged, isLastMove ? lastMoveConclusion : undefined); // prettier-ignore

			// Our own moves aren't dispatched here: 'user-move-played' would
			// wrongly re-trigger sendMove (we're already back in sync).
			if (isOpponentMove) GameBus.dispatch('opponent-move-played');

			console.log('Forwarded one move while resyncing to online game.');
			aChangeWasMade = true;
		}

		// Forwarding only sets a conclusion the last move reached, not one after it (e.g. resignation).
		// Must precede our premoves: a finished game stops them, and they may end it themselves.
		gamefile.gameConclusion = claimedGameConclusion;

		// Don't physically play premoves if we forwarded one of our own moves.
		return !atleastOneOfOurMovesWasForwarded;
	});

	// If we forwarded one of our own moves (e.g. made on another device while
	// this one was asleep), then also cancel all premoves we had.
	if (atleastOneOfOurMovesWasForwarded) premoves.cancelPremoves(gamefile, mesh);

	if (opponentPlayedIllegalMove) return false;

	if (!aChangeWasMade) movesequence.viewIndex(gamefile, mesh, originalMoveIndex, false);
	else selection.reselectPiece(); // Reselect the selected piece from before we resynced. Recalc its moves and recolor it if needed.

	return true; // No cheating detected
}

/**
 * Finds the latest move index at which our moves and the server's moves match. Returns -1 if we
 * only agree on the starting position.
 */
function findLatestMatchingMoveIndex(ourMoves: MoveRecord[], serverMoves: MovePacket[]): number {
	for (let i = 0; i < ourMoves.length; i++) {
		if (ourMoves[i]!.token !== serverMoves[i]?.token) return i - 1; // We agree up to the previous move, but not this one
	}
	return ourMoves.length - 1; // We agree with all
}

/**
 * Whether we're authorized to submit every move on our board from `startIndex` onward.
 * In engine games we submit both colors' moves, so always. Otherwise only our own, which
 * can be several, as a turn order may give a player multiple turns in a row.
 */
function mayWeSubmitMovesFrom(gamefile: GameFile, startIndex: number): boolean {
	if (window.gamePageData.engineGame) return true;
	const ourColor = gamesession.getRole();
	return gamefile.moves
		.slice(startIndex)
		.every((_, i) => gamerules.getColorThatPlayedMoveIndex(gamefile.gameRules, startIndex + i) === ourColor); // prettier-ignore
}

// Exports ---------------------------------------------------------------------

export default { handleGameState };
