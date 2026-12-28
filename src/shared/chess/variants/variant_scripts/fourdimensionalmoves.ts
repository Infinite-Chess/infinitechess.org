// src/shared/chess/variants/variant_scripts/fourdimensionalmoves.ts

/**
 * This script contains overrides for calculating the legal moves
 * of pieces in four dimensional variants.
 *
 * Pieces cannot jump to other timelike boards using spacelike movements,
 * nor can they jump out of bounds.
 */

import type { Board } from '../../logic/boardinit.js';
import type { Coords } from '../../../util/coordutil.js';
import type { Player } from '../../util/typeutil.js';
import type { CoordsTagged } from '../../logic/movepiece.js';

import legalmoves from '../../logic/legalmoves.js';
import specialdetect from '../../logic/specialdetect.js';
import { players as p } from '../../util/typeutil.js';

// Types -----------------------------------------------------------------------

/** An object that contains all relevant quantities for the size of a single 4D chess board. */
export type Dimensions = {
	/** The spacing of the timelike boards - should be equal to (sidelength of a 2D board) + 1 */
	BOARD_SPACING: bigint;
	/** Board edges on the real chessboard */
	MIN_X: bigint;
	/** Board edges on the real chessboard */
	MAX_X: bigint;
	/** Board edges on the real chessboard */
	MIN_Y: bigint;
	/** Board edges on the real chessboard */
	MAX_Y: bigint;
};

/**
 * One step across the 4D board: how many 2D boards it crosses horizontally and vertically
 * (base), and how many squares it moves within a board (offset).
 */
type Offset4D = { baseH: bigint; baseV: bigint; offsetH: bigint; offsetV: bigint };

// Constants -------------------------------------------------------------------

/** Every knight leap: two steps along one axis and one along another. */
const KNIGHT_OFFSETS = offsetsWithin(2n, (offset) => lengthSquared(offset) === 5n);

/** Every king step changing at most two axes. */
const KING_OFFSETS = offsetsWithin(1n, (offset) => {
	const length = lengthSquared(offset);
	return length > 0n && length <= 2n;
});

/** Every king step, including the triagonal and quadragonal steps of strong kings. */
const STRONG_KING_OFFSETS = offsetsWithin(1n, (offset) => lengthSquared(offset) > 0n);

// 4D Offsets ------------------------------------------------------------------

/**
 * Every offset reaching at most `reach` along each of the four axes that `keep` accepts, in a
 * fixed order: each axis from `reach` down to `-reach`.
 */
function offsetsWithin(reach: bigint, keep: (offset: Offset4D) => boolean): Offset4D[] {
	const offsets: Offset4D[] = [];
	for (let baseH = reach; baseH >= -reach; baseH--) {
		for (let baseV = reach; baseV >= -reach; baseV--) {
			for (let offsetH = reach; offsetH >= -reach; offsetH--) {
				for (let offsetV = reach; offsetV >= -reach; offsetV--) {
					const offset = { baseH, baseV, offsetH, offsetV };
					if (keep(offset)) offsets.push(offset);
				}
			}
		}
	}
	return offsets;
}

/** The squared length of an offset, counting all four axes alike. */
function lengthSquared({ baseH, baseV, offsetH, offsetV }: Offset4D): bigint {
	return baseH * baseH + baseV * baseV + offsetH * offsetH + offsetV * offsetV;
}

/** The square an offset leads to from `coords`, on a real chessboard of 2D boards `boardSpacing` apart. */
function applyOffset(coords: Coords, offset: Offset4D, boardSpacing: bigint): Coords {
	return [
		coords[0] + boardSpacing * offset.baseH + offset.offsetH,
		coords[1] + boardSpacing * offset.baseV + offset.offsetV,
	];
}

// Pawn Legal Move Calculation -------------------------------------------------

/** Calculates the legal pawn moves in the four dimensional variant. */
function fourDimensionalPawnMove(
	boardsim: Board,
	coords: Coords,
	color: Player,
	premove: boolean,
	dim: Dimensions,
	strong_pawns: boolean,
): CoordsTagged[] {
	const legalMoves: CoordsTagged[] = [];
	legalMoves.push(
		...pawnLegalMoves(boardsim, coords, color, 'spacelike', premove, dim, strong_pawns),
	); // Spacelike
	legalMoves.push(
		...pawnLegalMoves(boardsim, coords, color, 'timelike', premove, dim, strong_pawns),
	); // Timelike
	return legalMoves;
}

/**
 * Calculates legal pawn moves for either the spacelike or timelike dimensions.
 * @param coords - The coordinates of the pawn
 * @param color - The color of the pawn
 * @param movetype - spacelike move or timelike move
 */
function pawnLegalMoves(
	boardsim: Board,
	coords: Coords,
	color: Player,
	movetype: 'spacelike' | 'timelike',
	premove: boolean,
	dim: Dimensions,
	strong_pawns: boolean,
): CoordsTagged[] {
	const distance = movetype === 'spacelike' ? 1n : dim.BOARD_SPACING;
	const distance_complement = movetype === 'spacelike' ? dim.BOARD_SPACING : 1n;

	// White and black pawns move and capture in opposite directions.
	const yDistanceParity = color === p.WHITE ? distance : -distance;
	const individualMoves: CoordsTagged[] = [];
	// How do we go about calculating a pawn's legal moves?

	// 1. It can move forward if there is no piece there

	// Is there a piece in front of it? And do not allow pawn to leave the 4D board
	const singlePushCoord: CoordsTagged = [coords[0], coords[1] + yDistanceParity];
	let moveValidity = legalmoves.testSquareValidity(
		boardsim,
		singlePushCoord,
		color,
		premove,
		false,
	);

	if (
		moveValidity === 0 && // Pawns forward-motion validity check must be 0, as they can't capture forward.
		singlePushCoord[0] > dim.MIN_X &&
		singlePushCoord[0] < dim.MAX_X &&
		singlePushCoord[1] > dim.MIN_Y &&
		singlePushCoord[1] < dim.MAX_Y // Pawn within boundaries
	) {
		specialdetect.appendPawnMoveAndAttachPromoteTag(
			boardsim.gameRules,
			individualMoves,
			singlePushCoord,
			color,
		); // No piece, add the move

		// Is the double push legal?
		const doublePushCoord: CoordsTagged = [
			singlePushCoord[0],
			singlePushCoord[1] + yDistanceParity,
		];
		moveValidity = legalmoves.testSquareValidity(
			boardsim,
			doublePushCoord,
			color,
			premove,
			false,
		);

		if (
			specialdetect.doesPieceHaveSpecialRight(boardsim, coords) &&
			moveValidity === 0 &&
			doublePushCoord[0] > dim.MIN_X &&
			doublePushCoord[0] < dim.MAX_X &&
			doublePushCoord[1] > dim.MIN_Y &&
			doublePushCoord[1] < dim.MAX_Y
		) {
			// Add the double push!
			doublePushCoord.enpassantCreate = specialdetect.getEnPassantGamefileProperty(
				coords,
				doublePushCoord,
			);
			specialdetect.appendPawnMoveAndAttachPromoteTag(
				boardsim.gameRules,
				individualMoves,
				doublePushCoord,
				color,
			); // Add the double push!
		}
	}

	// 2. It can capture diagonally if there are opponent pieces there
	const coordsToCapture: CoordsTagged[] = [
		[coords[0] - distance, coords[1] + yDistanceParity],
		[coords[0] + distance, coords[1] + yDistanceParity],
	];
	if (strong_pawns)
		coordsToCapture.push(
			// Add the brawn-like captures
			[coords[0] - distance_complement, coords[1] + yDistanceParity],
			[coords[0] + distance_complement, coords[1] + yDistanceParity],
		);
	for (const captureCoords of coordsToCapture) {
		const moveValidity = legalmoves.testSquareValidity(
			boardsim,
			captureCoords,
			color,
			premove,
			true,
		); // true for capture is required
		if (moveValidity <= 1)
			specialdetect.appendPawnMoveAndAttachPromoteTag(
				boardsim.gameRules,
				individualMoves,
				captureCoords,
				color,
			); // Good to add the capture!
	}

	// 3. It can capture en passant if a pawn next to it just pushed twice.
	if (!premove) {
		// Only add if we're not premoving, since premove captures are added above
		specialdetect.addPossibleEnPassant(
			boardsim,
			individualMoves,
			coords,
			color,
			distance,
			distance,
		);
		if (strong_pawns)
			specialdetect.addPossibleEnPassant(
				boardsim,
				individualMoves,
				coords,
				color,
				distance_complement,
				distance,
			);
	}

	return individualMoves;
}

// Knight Legal Move Calculation -----------------------------------------------

/**
 * Calculates the legal knight moves in the current four dimensional variant
 * for both spacelike and timelike dimensions.
 * @param coords - The coordinates of the knight
 * @param color - The color of the knight
 */
function fourDimensionalKnightMove(
	boardsim: Board,
	coords: Coords,
	color: Player,
	premove: boolean,
	dim: Dimensions,
): Coords[] {
	const individualMoves: Coords[] = [];

	for (const offset of KNIGHT_OFFSETS) {
		const endCoords = applyOffset(coords, offset, dim.BOARD_SPACING);
		if (!isLandingAllowed(boardsim, endCoords, color, premove, dim)) continue;

		// do not allow the knight to make move if (baseH, baseV) do not match change in 2D chessboard
		if (
			(endCoords[0] - dim.MIN_X) / dim.BOARD_SPACING -
				(coords[0] - dim.MIN_X) / dim.BOARD_SPACING !==
				offset.baseH ||
			(endCoords[1] - dim.MIN_Y) / dim.BOARD_SPACING -
				(coords[1] - dim.MIN_Y) / dim.BOARD_SPACING !==
				offset.baseV
		)
			continue;
		individualMoves.push(endCoords);
	}

	return individualMoves;
}

/** Whether a piece may land on a square: not blocked by a friendly piece or void, and on the 4D board. */
function isLandingAllowed(
	boardsim: Board,
	endCoords: Coords,
	color: Player,
	premove: boolean,
	dim: Dimensions,
): boolean {
	if (legalmoves.testSquareValidity(boardsim, endCoords, color, premove, false) === 2)
		return false;
	return (
		endCoords[0] > dim.MIN_X &&
		endCoords[0] < dim.MAX_X &&
		endCoords[1] > dim.MIN_Y &&
		endCoords[1] < dim.MAX_Y
	);
}

// King Legal Move Calculation -------------------------------------------------

/** Calculates the legal king moves in the four dimensional variant. */
function fourDimensionalKingMove(
	boardsim: Board,
	coords: Coords,
	color: Player,
	premove: boolean,
	dim: Dimensions,
	strong_kings_and_queens: boolean,
): Coords[] {
	const legalMoves: Coords[] = kingLegalMoves(
		boardsim,
		coords,
		color,
		premove,
		dim,
		strong_kings_and_queens,
	);
	legalMoves.push(...specialdetect.kings(boardsim, coords, color, premove)); // Adds legal castling
	return legalMoves;
}

/**
 * Calculates legal king moves for either the spacelike and timelike dimensions.
 * @param coords - The coordinates of the king
 * @param color - The color of the king
 */
function kingLegalMoves(
	boardsim: Board,
	coords: Coords,
	color: Player,
	premove: boolean,
	dim: Dimensions,
	strong_kings_and_queens: boolean,
): Coords[] {
	const offsets = strong_kings_and_queens ? STRONG_KING_OFFSETS : KING_OFFSETS;
	const individualMoves: Coords[] = [];

	for (const offset of offsets) {
		const endCoords = applyOffset(coords, offset, dim.BOARD_SPACING);
		if (isLandingAllowed(boardsim, endCoords, color, premove, dim))
			individualMoves.push(endCoords);
	}

	return individualMoves;
}

// Exports ---------------------------------------------------------------------

export default {
	// Constants
	KNIGHT_OFFSETS,
	KING_OFFSETS,
	STRONG_KING_OFFSETS,
	// 4D Offsets
	offsetsWithin,
	lengthSquared,
	applyOffset,
	// Pawn Legal Move Calculation
	fourDimensionalPawnMove,
	// Knight Legal Move Calculation
	fourDimensionalKnightMove,
	// King Legal Move Calculation
	fourDimensionalKingMove,
};
