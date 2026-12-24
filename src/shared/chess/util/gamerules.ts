// src/shared/chess/util/gamerules.ts

/**
 * This script contains the GameRules interface definition,
 * and contains utility methods for working with them.
 */

import type { UnboundedRectangle } from '../../util/math/bounds.js';
import type { GameruleWinCondition } from './winconutil.js';
import type { Player, RawType, PlayerGroup } from './typeutil.js';

import typeutil, { rawTypes as r, players as p, neutralRawTypes } from './typeutil.js';

// Types -----------------------------------------------------------------------

/** The rules a game is played under, beyond the movesets its pieces carry. */
export interface GameRules {
	/** An object containing lists of what win conditions each color can win by. */
	winConditions: PlayerGroup<GameruleWinCondition[]>;
	/** A list of players that make up one full turn cycle. */
	turnOrder: Player[];
	/** The promotion pieces & ranks, if this game allows promotion. */
	promotion?: Promotion;
	/**
	 * How many plies (half-moves) can pass with no
	 * captures or pawn pushes until a draw is declared.
	 * Also known as the "50-move rule".
	 */
	moveRule?: number;
	/** The maximum number of steps any sliding piece can take. */
	slideLimit?: bigint;
	/**
	 * IF a world border is present, this is a bounding box
	 * containing all integer coordinates that are inside the
	 * playing area, not on or outside the world border.
	 * All pieces must be within this box.
	 * The inclusive playable region of the board.
	 */
	worldBorder?: UnboundedRectangle;
}

/** Where pawns promote, and what they may promote into. */
export type Promotion = {
	/** Contains a list of all promotion ranks each color promotes at. */
	ranks: PlayerGroup<bigint[]>;
	/** A shared list of raw piece types any player can promote to. */
	pieces: RawType[];
};

// Constants -------------------------------------------------------------------

// What a game plays by when nothing declares otherwise — a variant with no gamerule
// modifications, and an ICN omitting the field. Both paths must agree on all of these but
// the move rule, or an ICN round trip would silently change the rules it was written from.

/**
 * What a game promotes to when nothing declares otherwise.
 * Frozen: ICN omits a list matching this, so changing it reinterprets every stored one.
 */
const DEFAULT_PROMOTION_PIECES = [r.QUEEN, r.ROOK, r.BISHOP, r.KNIGHT];

/** The rank each player promotes on when nothing declares otherwise. */
const DEFAULT_PROMOTION_RANKS: Promotion['ranks'] = { [p.WHITE]: [8n], [p.BLACK]: [1n] };

/** How a player wins when nothing declares otherwise. */
const DEFAULT_WIN_CONDITION: GameruleWinCondition = 'checkmate';

/** Who moves, in what order, when nothing declares otherwise. */
const DEFAULT_TURN_ORDER: Player[] = [p.WHITE, p.BLACK];

/** {@link DEFAULT_WIN_CONDITION} for every player of the {@link DEFAULT_TURN_ORDER}. */
const DEFAULT_WIN_CONDITIONS: PlayerGroup<GameruleWinCondition[]> = Object.fromEntries(
	DEFAULT_TURN_ORDER.map((player) => [player, [DEFAULT_WIN_CONDITION]]),
);

/** The full-move number a game starts at when nothing declares otherwise. */
const DEFAULT_FULL_MOVE = 1;

/** The move rule of a variant declaring none. An ICN omitting the field has no move rule. */
const DEFAULT_MOVE_RULE = 100;

// Win Conditions --------------------------------------------------------------

/** Checks if a specified color has a given win condition. */
function doesColorHaveWinCondition(
	gameRules: GameRules,
	color: Player,
	winCondition: GameruleWinCondition,
): boolean {
	return !!gameRules.winConditions[color]?.includes(winCondition);
}

/** Gets the count of win conditions for a specified color in the game rules. */
function getWinConditionCountOfColor(gameRules: GameRules, player: Player): number {
	return gameRules.winConditions[player]?.length ?? 0;
}

/**
 * Swaps the "checkmate" win condition for "royalcapture" in the gameRules if applicable.
 * Modifies the gameRules object in place.
 */
function swapCheckmateForRoyalCapture(gameRules: GameRules): void {
	let changeMade = false;
	for (const winConditions of Object.values(gameRules.winConditions)) {
		// Remove "checkmate" if it exists
		const indexOf = winConditions.indexOf('checkmate');
		if (indexOf !== -1) {
			winConditions.splice(indexOf, 1); // Remove "checkmate'"
			winConditions.push('royalcapture'); // Add "royalcapture"
			changeMade = true;
		}
	}

	if (changeMade) console.log('Swapped checkmate win conditions for royalcapture.');
}

/** Whether any player in the turn order wins by checkmate. */
function usesCheckmate(gameRules: GameRules): boolean {
	return getUniquePlayersInTurnOrder(gameRules.turnOrder).some((player) =>
		doesColorHaveWinCondition(gameRules, player, 'checkmate'),
	);
}

// Turn Order ------------------------------------------------------------------

/**
 * Returns a list of all unique players in the turn order.
 * Removes duplicates while preserving the order of first appearance.
 */
function getUniquePlayersInTurnOrder(turnOrder: Player[]): Player[] {
	return [...new Set(turnOrder)];
}

/** Whether the turn order in gameRules is exactly the given order. */
function isTurnOrder(gameRules: GameRules, order: Player[]): boolean {
	return (
		gameRules.turnOrder.length === order.length &&
		gameRules.turnOrder.every((player, i) => player === order[i])
	);
}

/** Returns the color whose turn it is after the specified move index was played. */
function getWhosTurnAtMoveIndex(gameRules: GameRules, moveIndex: number): Player {
	return getColorThatPlayedMoveIndex(gameRules, moveIndex + 1);
}

/** Returns the color of the player that played the provided index within the moves list. */
function getColorThatPlayedMoveIndex(gameRules: GameRules, index: number): Player {
	const turnOrder = gameRules.turnOrder;
	// If the starting position of the game is in check, then the player very last in the turnOrder is considered the one who *gave* the check.
	if (index === -1) return turnOrder[turnOrder.length - 1]!;
	return turnOrder[index % turnOrder.length]!;
}

/** Returns true if any player in the turn order ever gets two turns in a row. */
function doesAnyPlayerGet2TurnsInARow(gameRules: GameRules): boolean {
	// If one player ever gets 2 turns in a row, then that also allows the capture of the king.
	const turnOrder = gameRules.turnOrder;
	for (let i = 0; i < turnOrder.length; i++) {
		const thisColor = turnOrder[i];
		const nextColorIndex = i === turnOrder.length - 1 ? 0 : i + 1; // If the color is last, then the next color is the first color of the turn order.
		const nextColor = turnOrder[nextColorIndex];
		if (thisColor === nextColor) return true;
	}
	return false;
}

// Promotion -------------------------------------------------------------------

/** Whether a pawn may EVER promote into the given piece. */
function isValidPromotionPiece(rawType: RawType): boolean {
	return (
		!neutralRawTypes.includes(rawType) &&
		!typeutil.royals.includes(rawType) &&
		rawType !== r.PAWN
	);
}

// Exports ---------------------------------------------------------------------

export default {
	// Constants
	DEFAULT_PROMOTION_PIECES,
	DEFAULT_PROMOTION_RANKS,
	DEFAULT_WIN_CONDITION,
	DEFAULT_TURN_ORDER,
	DEFAULT_WIN_CONDITIONS,
	DEFAULT_FULL_MOVE,
	DEFAULT_MOVE_RULE,
	// Win Conditions
	doesColorHaveWinCondition,
	getWinConditionCountOfColor,
	swapCheckmateForRoyalCapture,
	usesCheckmate,
	// Turn Order
	getUniquePlayersInTurnOrder,
	isTurnOrder,
	getWhosTurnAtMoveIndex,
	getColorThatPlayedMoveIndex,
	doesAnyPlayerGet2TurnsInARow,
	// Promotion
	isValidPromotionPiece,
};
