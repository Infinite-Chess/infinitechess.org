// src/client/scripts/views/icnvalidator/boardmaker.ts

/**
 * Makes up small bordered boards biased toward what real games rarely reach: caged royals,
 * pins, checks a piece may or may not be able to block, and pieces hemmed in. The same
 * number always makes the same board.
 */

import type { SlideLimitValue } from '../../../../shared/chess/util/modutil.js';

import hash from '../../../../shared/util/hash.js';
import checkmate from '../../../../shared/chess/logic/checkmate.js';
import castlingutil from '../../../../shared/chess/logic/castlingutil.js';

// Types -----------------------------------------------------------------------

/** A made-up board. ICN has no field for the Slide Limit modifier, so it comes separately. */
export interface MadeUpBoard {
	icn: string;
	slideLimit?: SlideLimitValue;
}

/** Returns a random integer from 0 up to, but not including, `below`. */
type Random = (below: number) => number;

type Side = 'mover' | 'opponent' | 'neutral';

type Square = readonly [number, number];
type Vector = readonly [number, number];

/** A board being filled in. */
interface Draft {
	random: Random;
	width: number;
	height: number;
	moverIsWhite: boolean;
	/** The piece both sides have the most of, so that its rare interactions come up. */
	favorite: string;
	/** Whether the mover's pieces are walled in completely, instead of partly or not at all. */
	isTight: boolean;
	/** Every piece's ICN entry, by its square. */
	pieces: Map<string, string>;
	royalCount: number;
	/** The squares to leave empty when walling in the mover's royal, so attacks and castling aren't blocked. */
	open: Set<string>;
}

// Constants -------------------------------------------------------------------

/** The step a board's random state advances by for each number drawn. 2^32 over the golden ratio, so the states spread evenly. */
const RANDOM_STEP = 0x9e3779b9;

const ORTHOGONALS: readonly Vector[] = [[1, 0], [-1, 0], [0, 1], [0, -1]]; // prettier-ignore
const DIAGONALS: readonly Vector[] = [[1, 1], [1, -1], [-1, 1], [-1, -1]]; // prettier-ignore
/** The directions of a knight's jumps, in the order a rose turns through them. */
const HIPPOGONALS: readonly Vector[] = [[-2, -1], [-1, -2], [1, -2], [2, -1], [2, 1], [1, 2], [-1, 2], [-2, 1]]; // prettier-ignore

// The lists pieces are drawn from, by ICN abbreviation. The more entries, the likelier.
const ROYALS = ['k', 'k', 'k', 'rc', 'rq', 'rq'];
const SLIDERS = ['hu', 'hu', 'hu', 'r', 'b', 'q', 'nr', 'rq', 'ch', 'ar', 'am'];
const PIECES = [...SLIDERS, 'p', 'p', 'p', 'n', 'ro', 'ro', 'gu', 'ha', 'ca', 'gi', 'ze', 'ce'];
const NEUTRALS = ['vo', 'vo', 'vo', 'ob'];

/** The lines pieces slide along, with the sliders that do. */
const SLIDE_LINES = [
	{ directions: ORTHOGONALS, sliders: ['r', 'q', 'hu', 'hu', 'ch', 'rq'] },
	{ directions: DIAGONALS, sliders: ['b', 'b', 'q', 'ar', 'am', 'rq'] },
	{ directions: HIPPOGONALS, sliders: ['nr'] },
];

/** The highest Slide Limit used. A longer one rarely matters on boards this small. */
const MAX_SLIDE_LIMIT = 5;

/** How many lines are drawn for each attack, the longest being used. Short ones hold too little to be interesting. */
const LINES_DRAWN = 3;

/** How many circles are drawn for each rose, the first whose path to the royal fits on the board being used. */
const CIRCLES_DRAWN = 6;

/** The ways a royal can castle. */
const CASTLING_DIRECTIONS: readonly Vector[] = ORTHOGONALS.filter(([, dy]) => dy === 0);

/** The closest a royal can be to the piece it castles with. */
const MIN_CASTLING_DISTANCE = Number(castlingutil.MIN_DISTANCE);

/** The furthest from the royal an attacker is placed, leaving room on the line beyond it. */
const MAX_ATTACKER_DISTANCE = 4;

// Board Making ----------------------------------------------------------------

/** Makes up the board of the given number. */
function make(boardNumber: number): MadeUpBoard {
	const random = createRandom(boardNumber);
	const isWide = random(3) === 0; // Room for a huygen's rarer interactions, which need long lines
	const draft: Draft = {
		random,
		width: isWide ? 12 + random(20) : 3 + random(8),
		height: isWide ? 2 + random(5) : 3 + random(8),
		moverIsWhite: random(2) === 0,
		favorite: isWide && random(2) === 0 ? 'hu' : PIECES[random(PIECES.length)]!,
		isTight: random(2) === 0,
		pieces: new Map(),
		royalCount: 0,
		open: new Set(),
	};

	const royal = placeMoverRoyal(draft);
	if (random(6) === 0) prepareCastling(draft, royal);
	if (random(6) === 0) pinToTwoRoyals(draft, royal);
	for (let i = random(3); i > 0; i--) attackAlongLine(draft, royal);
	if (random(4) === 0) attackWithRose(draft, royal);
	cage(draft, royal);
	placeAnywhere(draft, ROYALS, 'opponent');
	for (let i = random(draft.isTight ? 2 : 3); i > 0; i--) {
		const square = placeAnywhere(draft, PIECES, 'mover');
		if (square !== undefined) hemIn(draft, square);
	}
	for (let i = random(4); i > 0; i--) placeAnywhere(draft, PIECES, 'opponent');
	for (let i = random(3); i > 0; i--) placeAnywhere(draft, NEUTRALS, 'neutral');
	const enPassant = random(6) === 0 ? addEnPassant(draft, royal) : '';

	const turn = draft.moverIsWhite ? 'w' : 'b';
	const position = [...draft.pieces.values()].join('|');
	const board: MadeUpBoard = {
		icn: `${turn} ${enPassant}1,${draft.width},1,${draft.height} ${position}`,
	};
	if (random(6) === 0) board.slideLimit = (1 + random(MAX_SLIDE_LIMIT)) as SlideLimitValue;
	return board;
}

/** A source of random numbers that repeats itself for the same seed. */
function createRandom(seed: number): Random {
	let state = hash.fnv1a(String(seed));
	return (below) => {
		state = (state + RANDOM_STEP) | 0;
		return hash.mix(state) % below;
	};
}

// Ingredients -----------------------------------------------------------------

/** Places the royal of the side to move, half the time in a corner, where it has the least room. */
function placeMoverRoyal(draft: Draft): Square {
	const { random, width, height } = draft;
	const square: Square =
		random(2) === 0
			? [random(2) === 0 ? 1 : width, random(2) === 0 ? 1 : height]
			: randomSquare(draft);
	place(draft, pick(draft, ROYALS), 'mover', square);
	return square;
}

/** Gives the royal a piece to castle with, and usually an attack on a square it starts on, passes or lands on. */
function prepareCastling(draft: Draft, royal: Square): void {
	const direction = pick(draft, CASTLING_DIRECTIONS);
	const room = countSteps(draft, royal, direction) - MIN_CASTLING_DISTANCE;
	if (room < 0) return;
	const partner = step(royal, direction, MIN_CASTLING_DISTANCE + draft.random(room + 1));
	place(draft, pickPiece(draft, SLIDERS), 'mover', partner);
	for (const square of [royal, partner]) giveSpecialRight(draft, square);
	draft.open.add(String(step(royal, direction, 1)));
	if (draft.random(4) !== 0) attackAlongLine(draft, step(royal, direction, draft.random(3)));
}

/** Places a second royal, and a piece where two lines cross that's shielding both royals from attack. */
function pinToTwoRoyals(draft: Draft, royal: Square): void {
	const lines = [drawLine(draft), drawLine(draft)] as const;
	const distance = (): number => 1 + draft.random(MAX_ATTACKER_DISTANCE);
	const defender = step(royal, lines[0].direction, distance());
	place(draft, pick(draft, ROYALS), 'mover', step(defender, lines[1].direction, -distance()));
	// One that can slide along a line it's shielding, which may uncover the other
	place(draft, pick(draft, lines[0].sliders), 'mover', defender);
	for (const { direction, sliders } of lines)
		place(draft, pick(draft, sliders), 'opponent', step(defender, direction, distance()));
	draft.open.add(String(step(royal, lines[0].direction, 1)));
}

/**
 * Places a slider that may attack the square along a line, and usually one of the mover's pieces
 * somewhere on that line: between them, where it's pinned or blocking, or beyond the attacker.
 */
function attackAlongLine(draft: Draft, target: Square): void {
	const lines = Array.from({ length: LINES_DRAWN }, () => {
		const { direction, sliders } = drawLine(draft);
		return { direction, sliders, length: countSteps(draft, target, direction) };
	});
	const { direction, sliders, length } = lines.reduce((a, b) => (b.length > a.length ? b : a));
	if (length === 0) return;

	const attackerDistance = 1 + draft.random(Math.min(length, MAX_ATTACKER_DISTANCE));
	place(draft, pick(draft, sliders), 'opponent', step(target, direction, attackerDistance));
	for (let steps = 0; steps < attackerDistance; steps++)
		draft.open.add(String(step(target, direction, steps)));
	if (draft.random(4) === 0) return;
	const defender = step(target, direction, 1 + draft.random(length));
	const towardTarget: Vector = [-direction[0], -direction[1]];
	if (place(draft, pickPiece(draft, PIECES), 'mover', defender))
		hemIn(draft, defender, towardTarget);
}

/**
 * Places a rose a few hops from the royal, and usually one of the royal's own sliders on the path
 * between them, where it's shielding the royal, or where it can slide onto the path to block.
 */
function attackWithRose(draft: Draft, royal: Square): void {
	const hops = 2 + draft.random(5); // At least one square between them, whichever way the rose goes
	const circles = Array.from({ length: CIRCLES_DRAWN }, () => drawRoseCircle(draft, royal));
	const circle = circles.find((squares) =>
		squares.slice(0, hops + 1).every((square) => isOnBoard(draft, square)),
	);
	if (circle === undefined) return;
	place(draft, 'ro', 'opponent', circle[hops]!);

	if (draft.random(4) !== 0) {
		const between = circle[1 + draft.random(hops - 1)]!;
		const { direction, sliders } = drawLine(draft);
		const isOnPath = draft.random(2) === 0;
		const distance = isOnPath ? 0 : draft.random(1 + countSteps(draft, between, direction));
		place(draft, pick(draft, sliders), 'mover', step(between, direction, distance));
	}
	// Blocks the rose's other way around the circle, which would attack the royal whatever the slider does
	const otherWay = circle.slice(hops + 1);
	if (draft.random(2) === 0) place(draft, 'vo', 'neutral', pick(draft, otherWay));
}

/** The squares of a circle a rose could travel, in order, starting with the given one. */
function drawRoseCircle(draft: Draft, start: Square): Square[] {
	const firstHop = draft.random(HIPPOGONALS.length);
	const circle = [start];
	for (let hop = 0; hop < HIPPOGONALS.length - 1; hop++) {
		const direction = HIPPOGONALS[(firstHop + hop) % HIPPOGONALS.length]!;
		circle.push(step(circle[hop]!, direction, 1));
	}
	return circle;
}

/** Fills some, all or none of the squares around the royal, so it has few to go to. */
function cage(draft: Draft, royal: Square): void {
	const tightness = draft.isTight ? 4 : draft.random(4);
	for (const direction of [...ORTHOGONALS, ...DIAGONALS]) {
		const square = step(royal, direction, 1);
		if (draft.open.has(String(square))) continue;
		if (draft.random(4) < tightness) place(draft, 'vo', 'neutral', square);
	}
}

/** Walls in a piece at every distance it could first land on, so it has few moves or none. */
function hemIn(draft: Draft, square: Square, open?: Vector): void {
	if (!draft.isTight && draft.random(2) === 0) return;
	// The squares a huygen first lands on are 2 and 3 away
	const isHuygen = draft.pieces.get(String(square))!.toLowerCase().startsWith('hu');
	const distances = isHuygen ? [2, 3] : [1];
	for (const direction of [...ORTHOGONALS, ...DIAGONALS]) {
		if (String(direction) === String(open)) continue;
		for (const distance of distances) {
			if (!draft.isTight && draft.random(4) === 0) continue;
			place(draft, 'vo', 'neutral', step(square, direction, distance));
		}
	}
}

/**
 * Places a pawn that has just double pushed beside one of the mover's, on the royal's row, where
 * capturing it can open an attack. Returns the ICN's en passant field, empty if they don't fit.
 */
function addEnPassant(draft: Draft, royal: Square): string {
	const forward = draft.moverIsWhite ? 1 : -1;
	const pushed: Square = [1 + draft.random(draft.width), royal[1]];
	const passed = step(pushed, [0, forward], 1);
	const capturer = step(pushed, [draft.random(2) === 0 ? 1 : -1, 0], 1);
	const squares = [pushed, passed, capturer];
	if (squares.some((square) => !isOnBoard(draft, square) || draft.pieces.has(String(square))))
		return '';
	place(draft, 'p', 'opponent', pushed);
	place(draft, 'p', 'mover', capturer);
	return `${passed} `;
}

// Placing Pieces --------------------------------------------------------------

/** Places a piece drawn from the list on a random square. Returns the square, unless it was taken. */
function placeAnywhere(draft: Draft, abbreviations: string[], side: Side): Square | undefined {
	const square = randomSquare(draft);
	return place(draft, pickPiece(draft, abbreviations), side, square) ? square : undefined;
}

/** Places a piece, unless its square is off the board or taken, or there'd be too many royals. Returns whether it did. */
function place(draft: Draft, abbreviation: string, side: Side, square: Square): boolean {
	const key = String(square);
	if (!isOnBoard(draft, square) || draft.pieces.has(key)) return false;
	if (ROYALS.includes(abbreviation)) {
		if (draft.royalCount === checkmate.MAX_ROYALS) return false;
		draft.royalCount++;
	}
	const isWhite = side !== 'neutral' && (side === 'mover') === draft.moverIsWhite;
	const specialRight = side !== 'neutral' && draft.random(2) === 0 ? '+' : '';
	const cased = isWhite ? abbreviation.toUpperCase() : abbreviation;
	draft.pieces.set(key, `${cased}${key}${specialRight}`);
	return true;
}

/** Gives the piece on the square its special right. */
function giveSpecialRight(draft: Draft, square: Square): void {
	const entry = draft.pieces.get(String(square))!;
	if (!entry.endsWith('+')) draft.pieces.set(String(square), `${entry}+`);
}

/** A piece drawn from the list, half the time the board's favorite if it's listed. */
function pickPiece(draft: Draft, abbreviations: string[]): string {
	if (draft.random(2) === 0 && abbreviations.includes(draft.favorite)) return draft.favorite;
	return pick(draft, abbreviations);
}

/** A random direction, with the sliders that move along it. */
function drawLine(draft: Draft): { direction: Vector; sliders: string[] } {
	const { directions, sliders } = pick(draft, SLIDE_LINES);
	return { direction: pick(draft, directions), sliders };
}

/** A random entry of the list. */
function pick<T>(draft: Draft, list: readonly T[]): T {
	return list[draft.random(list.length)]!;
}

/** A random square of the board. */
function randomSquare(draft: Draft): Square {
	return [1 + draft.random(draft.width), 1 + draft.random(draft.height)];
}

/** The square a number of steps away in a direction. */
function step(square: Square, direction: Vector, steps: number): Square {
	return [square[0] + direction[0] * steps, square[1] + direction[1] * steps];
}

/** How many steps in the direction fit between the square and the border. */
function countSteps(draft: Draft, square: Square, direction: Vector): number {
	let steps = 0;
	while (isOnBoard(draft, step(square, direction, steps + 1))) steps++;
	return steps;
}

/** Whether the square is inside the board's border. */
function isOnBoard(draft: Draft, [x, y]: Square): boolean {
	return x >= 1 && x <= draft.width && y >= 1 && y <= draft.height;
}

// Exports ---------------------------------------------------------------------

export default {
	// Board Making
	make,
};
