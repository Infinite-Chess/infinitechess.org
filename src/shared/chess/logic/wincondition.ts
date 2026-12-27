// src/shared/chess/logic/wincondition.ts

/**
 * Decides whether and how a game has ended, detecting every win condition and draw.
 * Checkmate, repetition and insufficient material are each detected by their own module.
 */

import type { Board } from './boardinit.js';
import type { Coords } from '../../util/coordutil.js';
import type { GameFile } from './gamefile.js';
import type { GameConclusion } from '../util/typeschemas.js';

import moveutil from './moveutil.js';
import boardutil from './boardutil.js';
import checkmate from './checkmate.js';
import gamerules from '../util/gamerules.js';
import repetition from './repetition.js';
import boardchanges from './boardchanges.js';
import insufficientmaterial from './insuffmat/insufficientmaterial.js';
import typeutil, { rawTypes as r, Player } from '../util/typeutil.js';

// Constants -------------------------------------------------------------------

/** The squares in KOTH where if you get your king to you WIN. */
const KOTH_CENTER_SQUARES: Coords[] = [[4n, 4n], [5n, 4n], [4n, 5n], [5n, 5n]]; // prettier-ignore

// Game Conclusion -------------------------------------------------------------

/**
 * Tests if the game is over by the used win condition, and if so,
 * sets the `gameConclusion` property according to how the game was terminated,
 * and adds the respective mate flag on the last move played.
 */
function doGameOverChecks(gamefile: GameFile): void {
	const gameConclusion = getGameConclusion(gamefile);
	setGameConclusion(gamefile, gameConclusion);
}

/** The conclusion the position has reached, or undefined if the game isn't over. */
function getGameConclusion(boardsim: Board): GameConclusion | undefined {
	if (!moveutil.areWeViewingLatestMove(boardsim))
		throw new Error("Cannot perform game over checks when we're not on the last move.");

	const lastMover = gamerules.getColorThatPlayedMoveIndex(
		boardsim.gameRules,
		boardsim.moves.length - 1,
	);

	return (
		detectAllpiecescaptured(boardsim, lastMover) ||
		detectRoyalCapture(boardsim, lastMover) ||
		detectAllroyalscaptured(boardsim, lastMover) ||
		detectKoth(boardsim, lastMover) ||
		repetition.detect(boardsim) ||
		checkmate.detect(boardsim) ||
		// This needs to be last so that a draw isn't enforced in a true win
		detectMoveRule(boardsim) || // 50-move-rule
		insufficientmaterial.detect(boardsim) ||
		undefined
	);
}

/** Sets the game's conclusion, adding the mate flag to the last move played if it was checkmate. */
function setGameConclusion(gamefile: GameFile, conclusion: GameConclusion | undefined): void {
	gamefile.gameConclusion = conclusion;
	if (conclusion?.condition === 'checkmate') moveutil.flagLastMoveAsMate(gamefile);
}

// Win Condition Detection -----------------------------------------------------

/** Win by leaving the opponent with no pieces at all. */
function detectAllpiecescaptured(boardsim: Board, lastMover: Player): GameConclusion | undefined {
	if (!gamerules.doesColorHaveWinCondition(boardsim.gameRules, lastMover, 'allpiecescaptured'))
		return undefined; // Not using this gamerule

	const opponent = typeutil.invertPlayer(lastMover);
	if (boardutil.getPieceCountOfColor(boardsim.pieces, opponent) > 0) return undefined;
	return { victor: lastMover, condition: 'allpiecescaptured' };
}

/** Win by capturing any one royal piece. */
function detectRoyalCapture(boardsim: Board, lastMover: Player): GameConclusion | undefined {
	if (!gamerules.doesColorHaveWinCondition(boardsim.gameRules, lastMover, 'royalcapture'))
		return undefined; // Not using this gamerule

	if (!wasLastMoveARoyalCapture(boardsim)) return undefined;
	return { victor: lastMover, condition: 'royalcapture' };
}

/** Win by capturing the opponent's last remaining royal. */
function detectAllroyalscaptured(boardsim: Board, lastMover: Player): GameConclusion | undefined {
	if (!gamerules.doesColorHaveWinCondition(boardsim.gameRules, lastMover, 'allroyalscaptured'))
		return undefined; // Not using this gamerule

	if (!wasLastMoveARoyalCapture(boardsim)) return undefined; // The opponent may have started without royals
	const opponent = typeutil.invertPlayer(lastMover);
	if (boardutil.getRoyalCoordsOfColor(boardsim.pieces, opponent).length > 0) return undefined;
	return { victor: lastMover, condition: 'allroyalscaptured' };
}

/** Whether the very last move captured a royal piece. */
function wasLastMoveARoyalCapture(boardsim: Board): boolean {
	const lastMove = moveutil.getLastMove(boardsim.moves);
	if (!lastMove) return false;
	const capturedTypes = boardchanges.getCapturedPieceTypes(lastMove);
	return [...capturedTypes].some((type) => typeutil.royals.includes(typeutil.getRawType(type)));
}

/** Win by landing a king on one of the {@link KOTH_CENTER_SQUARES}. */
function detectKoth(boardsim: Board, lastMover: Player): GameConclusion | undefined {
	if (!gamerules.doesColorHaveWinCondition(boardsim.gameRules, lastMover, 'koth'))
		return undefined; // Not using this gamerule

	// With a last move, KOTH can only be newly reached by a king move — early exit otherwise.
	// With no last move (a flattened position), evaluate the current position directly.
	const lastMove = moveutil.getLastMove(boardsim.moves);
	if (lastMove && typeutil.getRawType(lastMove.type) !== r.KING) return undefined;

	const kingInCenter = KOTH_CENTER_SQUARES.some((square) => {
		const typeAtSquare = boardutil.getTypeFromCoords(boardsim.pieces, square);
		if (typeAtSquare === undefined) return false;
		const [rawType, color] = typeutil.splitType(typeAtSquare);
		return color === lastMover && rawType === r.KING;
	});

	if (kingInCenter) return { victor: lastMover, condition: 'koth' };
	else return undefined;
}

/** Draw by the move rule (e.g. the 50-move rule), once its ply count is reached. */
function detectMoveRule(boardsim: Board): GameConclusion | undefined {
	if (boardsim.gameRules.moveRule === undefined) return undefined; // No move-rule being used
	if (boardsim.state.global.moveRuleState === boardsim.gameRules.moveRule) {
		return { victor: null, condition: 'moverule' };
	}
	return undefined;
}

// Exports ---------------------------------------------------------------------

export default {
	// Game Conclusion
	doGameOverChecks,
	getGameConclusion,
	setGameConclusion,
};
