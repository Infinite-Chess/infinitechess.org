// src/client/scripts/views/icnvalidator/boardcheck.ts

/**
 * Checks made-up boards against the slow, certain way of finding legal moves: on a twin of the
 * board played under royal capture, where check doesn't exist, play out every move and see whether
 * an enemy piece could then capture a royal. Shares only how pieces move with the code it judges,
 * so a bug in that fools both.
 */

import type { Piece } from '../../../../shared/chess/logic/boardutil.js';
import type { Player } from '../../../../shared/chess/util/typeutil.js';
import type { GameFile } from '../../../../shared/chess/logic/gamefile.js';
import type { GameRules } from '../../../../shared/chess/util/gamerules.js';
import type { LegalMoves } from '../../../../shared/chess/logic/legalmoves.js';
import type { Coords, CoordsKey } from '../../../../shared/util/coordutil.js';
import type { CoordsTagged, MoveTagged } from '../../../../shared/chess/logic/movepiece.js';

import jsutil from '../../../../shared/util/jsutil.js';
import moveutil from '../../../../shared/chess/logic/moveutil.js';
import boardutil from '../../../../shared/chess/logic/boardutil.js';
import coordutil from '../../../../shared/util/coordutil.js';
import icnimport from '../../../../shared/chess/logic/icn/icnimport.js';
import movepiece from '../../../../shared/chess/logic/movepiece.js';
import legalmoves from '../../../../shared/chess/logic/legalmoves.js';
import playability from '../../../../shared/chess/game/playability.js';
import icnconverter from '../../../../shared/chess/logic/icn/icnconverter.js';
import specialdetect from '../../../../shared/chess/logic/specialdetect.js';
import gameformulator from '../../../../shared/chess/game/gameformulator.js';
import gamefileutility from '../../../../shared/chess/logic/gamefileutility.js';
import { validatePosition } from '../../../../shared/chess/logic/positionlegality.js';
import typeutil, { players as p } from '../../../../shared/chess/util/typeutil.js';

import boardmaker, { MadeUpBoard } from './boardmaker.js';

// Types -----------------------------------------------------------------------

/** A made-up board the site got wrong. */
export interface WrongBoard {
	board: MadeUpBoard;
	/** The worst thing it got wrong, worded to follow "The site". */
	problem: string;
}

// Constants -------------------------------------------------------------------

/** The win conditions of the twin, under which check forbids no move, castling included. */
const ROYAL_CAPTURE: GameRules['winConditions'] = {
	[p.WHITE]: ['royalcapture'],
	[p.BLACK]: ['royalcapture'],
};

// Board Checking --------------------------------------------------------------

/**
 * Makes up and checks the boards numbered from `first` up to, but not including, `end`.
 * Returns those the site got wrong.
 * @param conclusionsOnly - Whether to skip comparing each piece's legal moves, checking only
 * whether it has any, and how the game ends.
 */
function check(first: number, end: number, conclusionsOnly: boolean): WrongBoard[] {
	const wrong: WrongBoard[] = [];
	for (let boardNumber = first; boardNumber < end; boardNumber++) {
		const board = boardmaker.make(boardNumber);
		let problem: string | undefined;
		try {
			problem = findProblem(board, conclusionsOnly);
		} catch (error) {
			problem = `crashes (${jsutil.getErrorMessage(error)})`;
		}
		if (problem !== undefined) wrong.push({ board, problem });
	}
	return wrong;
}

/** The worst thing the site gets wrong about the board, if any: how it ends, before any one piece. */
function findProblem(board: MadeUpBoard, conclusionsOnly: boolean): string | undefined {
	const longFormat = icnconverter.ShortToLong_Format(board.icn);
	const variantOptions = icnimport.variantOptionsFromLongFormat(longFormat);
	const illegality = validatePosition(variantOptions, board.icn);
	if (illegality !== null) return `refuses to load it (${illegality})`;

	const modifiers = board.slideLimit && [
		{ kind: 'slide-limit' as const, value: board.slideLimit },
	];
	const game = gameformulator.constructGameFromPosition(variantOptions, 0, undefined, modifiers);
	const twinOptions = {
		...variantOptions,
		gameRules: { ...variantOptions.gameRules, winConditions: ROYAL_CAPTURE },
	};
	const twin = gameformulator.constructGameFromPosition(twinOptions, 0, undefined, modifiers);
	const mover = game.whosTurn;

	const rejected = playability.getRejection(game, { seek: false, engine: false }) !== null;
	if (rejected !== isInCheck(twin, typeutil.invertPlayer(mover)))
		return rejected ? 'refuses to load it, though no king can be captured' : 'loads it, though a king can be captured'; // prettier-ignore
	if (rejected) return undefined;

	const inCheck = isInCheck(twin, mover);
	if (gamefileutility.isCurrentViewedPositionInCheck(game) !== inCheck)
		return inCheck ? 'misses a check' : 'sees a check that is not there';

	let canMove = false;
	let pieceProblem: string | undefined;
	for (const piece of boardutil.iteratePiecesOfColor(game.pieces, mover)) {
		const siteMoves = legalmoves.calculateAll(game, piece);
		const pieceCanMove = findSafeMoves(twin, piece).next().done === false;
		if (legalmoves.hasAtleast1Move(siteMoves, game, piece) !== pieceCanMove)
			pieceProblem ??= `claims the piece on ${piece.coords} has ${pieceCanMove ? 'no legal move' : 'a legal move'}`; // prettier-ignore
		if (!conclusionsOnly) pieceProblem ??= findMovesProblem(game, twin, piece, siteMoves);
		canMove ||= pieceCanMove;
	}

	const correct = canMove ? 'neither' : inCheck ? 'checkmate' : 'stalemate';
	const condition = game.gameConclusion?.condition;
	const claimed = condition === 'checkmate' || condition === 'stalemate' ? condition : 'neither';
	if (claimed !== correct)
		return `says ${claimed === 'neither' ? 'neither checkmate nor stalemate' : claimed}, but it's ${correct}`; // prettier-ignore
	return pieceProblem;
}

/** The first square the site and the slow way disagree on whether the piece can move to, if any. */
function findMovesProblem(
	game: GameFile,
	twin: GameFile,
	piece: Piece,
	siteMoves: LegalMoves,
): string | undefined {
	const { coords } = piece;
	const safe = new Set(
		[...findSafeMoves(twin, piece)].map((end) => coordutil.getKeyFromCoords(end)),
	);
	const site = new Set<CoordsKey>();
	for (const end of listSquares(siteMoves, piece)) {
		if (legalmoves.checkIfMoveLegal(game, siteMoves, coords, end, game.whosTurn))
			site.add(coordutil.getKeyFromCoords(end));
	}
	for (const square of safe) if (!site.has(square)) return `refuses ${coords}>${square}`;
	for (const square of site) if (!safe.has(square)) return `allows ${coords}>${square}`;
	return undefined;
}

// The Slow Way ----------------------------------------------------------------

/** Every move of the piece that leaves none of its player's royals capturable. */
function* findSafeMoves(twin: GameFile, piece: Piece): Generator<CoordsTagged> {
	const color = typeutil.getColorFromType(piece.type);
	const moves = legalmoves.calculateAll(twin, piece);
	for (const end of listSquares(moves, piece)) {
		if (!legalmoves.checkIfMoveLegal(twin, moves, piece.coords, end, color)) continue;
		if (end.castle !== undefined) {
			// Castling can't start in check, nor pass through it
			const passed: Coords = [piece.coords[0] + end.castle.dir, piece.coords[1]];
			if (isInCheck(twin, color) || doesMoveAllowCapture(twin, piece, passed)) continue;
		}
		if (!doesMoveAllowCapture(twin, piece, end)) yield end;
	}
}

/** Whether the move leaves one of the player's own royals capturable. */
function doesMoveAllowCapture(twin: GameFile, piece: Piece, end: CoordsTagged): boolean {
	const move: MoveTagged = {
		startCoords: coordutil.copyCoords(piece.coords),
		endCoords: moveutil.stripSpecialMoveTagsFromCoords(end),
	};
	specialdetect.transferSpecialTags_FromCoordsToMove(end, move);
	const color = typeutil.getColorFromType(piece.type);
	return movepiece.simulateEditWrapper(twin, move, () => isInCheck(twin, color));
}

/** Whether any piece of the player's opponent could capture one of the player's royals. */
function isInCheck(twin: GameFile, color: Player): boolean {
	const royals = boardutil.getRoyalCoordsOfColor(twin.pieces, color);
	const opponent = typeutil.invertPlayer(color);
	for (const attacker of boardutil.iteratePiecesOfColor(twin.pieces, opponent)) {
		const { coords } = attacker;
		const moves = legalmoves.calculateAll(twin, attacker);
		// Copied, as a match attaches its special tags to the square passed in
		const canCapture = royals.some((royal) =>
			legalmoves.checkIfMoveLegal(twin, moves, coords, coordutil.copyCoords(royal), opponent),
		);
		if (canCapture) return true;
	}
	return false;
}

/** Every square within the moves' reach, including any a slide passes over but can't land on. */
function* listSquares(moves: LegalMoves, { coords }: Piece): Generator<CoordsTagged> {
	yield* moves.individual;
	for (const [direction, [low, high]] of Object.entries(moves.sliding)) {
		const [dx, dy] = coordutil.getCoordsFromKey(direction as CoordsKey);
		// Never infinite, as every made-up board has a border
		for (let steps = low!; steps <= high!; steps++) {
			if (steps !== 0n) yield [coords[0] + dx * steps, coords[1] + dy * steps];
		}
	}
}

// Exports ---------------------------------------------------------------------

export default {
	// Board Checking
	check,
};
