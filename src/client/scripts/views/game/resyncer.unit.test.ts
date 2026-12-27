// src/client/scripts/views/game/resyncer.unit.test.ts

/**
 * Reconciles real boards against the server's states and moves, checking which moves are rewound,
 * forwarded, resubmitted or reported, and what becomes of premoves. The moves and premoves are the
 * real code; the page around them is stubbed.
 */

import type { GameFile } from '../../../../shared/chess/logic/gamefile.js';
import type { GameStateFull } from '../../../../shared/transport/clientbound.js';
import type { GameConclusion } from '../../../../shared/chess/util/typeschemas.js';
import type { ServerboundGameMessage } from '../../../../shared/transport/serverbound.js';

import { describe, it, expect, beforeAll, beforeEach, vi } from 'vitest';

import icnmoves from '../../../../shared/chess/logic/icn/icnmoves.js';
import positionkey from '../../../../shared/chess/logic/positionkey.js';
import variantcache from '../../../../shared/chess/variants/variantcache.js';
import gameformulator from '../../../../shared/chess/game/gameformulator.js';
import { Player, players as p } from '../../../../shared/chess/util/typeutil.js';

import premoves from '../../game/chess/premoves.js';
import resyncer from './resyncer.js';
import { GameBus } from '../../board/GameBus.js';
import movesequence from '../../game/chess/movesequence.js';
import movesendreceive from './movesendreceive.js';

// State -----------------------------------------------------------------------

/** What the stubs below read and record. Hoisted above the mocks that use it. */
const page = vi.hoisted(() => ({
	gamefile: undefined as unknown,
	role: undefined as Player | undefined,
	inSync: true,
	validated: true,
	/** Every message sent to the server. */
	sent: [] as ServerboundGameMessage[],
	resubscribed: 0,
}));

// Stubs -----------------------------------------------------------------------

vi.mock('../../socket/socketsend.js', () => ({
	default: { send: (_route: 'game', action: string, value: unknown) => page.sent.push({ action, value } as ServerboundGameMessage) }, // prettier-ignore
}));
vi.mock('./onlinegame.js', () => ({
	default: {
		areInSync: () => page.inSync,
		setInSync: (value: boolean) => (page.inSync = value),
		subscribeToGame: () => page.resubscribed++,
		isValidated: () => page.validated,
		onFinalized: () => {},
		setParticipantState: () => {},
	},
}));
vi.mock('../../game/chess/gamesession.js', () => ({
	default: {
		getRole: () => page.role,
		getGameType: () => 'online',
		isItOurTurn: () => (page.gamefile as GameFile).whosTurn === page.role,
	},
}));
vi.mock('../../game/chess/gameslot.js', () => ({
	default: { getGamefile: () => page.gamefile, getMesh: () => undefined, concludeGame: () => {} },
}));
vi.mock('../../game/chess/selection.js', () => ({
	default: { reselectPiece: () => {}, unselectPiece: () => {}, arePremoving: () => false },
}));
vi.mock('./awaytime.js', () => ({ default: { recordMove: () => {}, getMove: () => null } }));
vi.mock('./gui/guispectators.js', () => ({ default: { updateSpectatorCount: () => {} } }));
vi.mock('../../game/gui/guiclock.js', () => ({ default: { edit: () => {} } }));
vi.mock('../../game/gui/guigamemeta.js', () => ({ default: { showRatingChanges: () => {} } }));
vi.mock('../../game/mouse.js', () => ({ default: {} }));
vi.mock('../../game/input.js', () => ({ MOUSE: {} }));
vi.mock('../../util/preferences.js', () => ({ default: {} }));
vi.mock('../../game/rendering/gamescene.js', () => ({ default: { getGameContext: () => ({}) } }));
vi.mock('../../board/rendering/boardpos.js', () => ({ default: {} }));
vi.mock('../../board/rendering/piecemodels.js', () => ({ default: {} }));
vi.mock('../../board/rendering/frametracker.js', () => ({ default: { onVisualChange: () => {} } }));
vi.mock('../../board/rendering/squarerendering.js', () => ({ default: {} }));
vi.mock('../../board/rendering/graphicalchanges.js', () => ({
	default: { animateMove: () => {} },
}));
vi.mock('../../board/rendering/animation/animation.js', () => ({ default: { clearAnimations: () => {} } })); // prettier-ignore

// Constants -------------------------------------------------------------------

/** White has castled, and Black has captured en passant. */
const SPECIAL_MOVES = ['7,1>8,3', '1,7>1,5', '7,2>7,3', '1,5>1,4', '6,1>7,2', '2,7>2,6', '5,1>7,1', '3,7>3,6', '2,2>2,4', '1,4>2,3']; // prettier-ignore
const MOVES = ['5,2>5,4', '5,7>5,5', '4,2>4,4', '5,5>4,4'];
/** Black mates on move 4. */
const FOOLS_MATE = ['6,2>6,3', '5,7>5,5', '7,2>7,4', '4,8>8,4'];

/** A custom position where each player gets two turns in a row. */
const DOUBLE_TURNS = 'w:w:b:b royalcapture K1,1|P2,2|k8,8|p7,7';
/** White's two turns, Black's two, then White's two again. */
const DOUBLE_TURN_MOVES = ['2,2>2,3', '2,3>2,4', '7,7>7,6', '7,6>7,5', '2,4>2,5', '2,5>2,6'];

// Helpers ---------------------------------------------------------------------

/** A board with the moves played on it, from the custom position if given, else from Chess. */
function buildBoard(moves: string[], position?: string): GameFile {
	const variant = position === undefined ? ({ kind: 'preset', code: 'Chess' } as const) : ({ kind: 'custom', position } as const); // prettier-ignore
	const setup = { variant, timeControl: '-', timeCreated: 0 } as const;
	const progress = { moves: moves.map((token) => ({ token })) };
	return gameformulator.constructGame(
		gameformulator.constructionOptionsFromSetup(setup, false, progress),
	);
}

/** Loads a game on the page with the moves played on it, as `role` plays it. */
function load(moves: string[], role: Player, position?: string): GameFile {
	page.role = role;
	const gamefile = buildBoard(moves, position);
	page.gamefile = gamefile;
	return gamefile;
}

/** Hands the page the server's state of the game. Returns whether it was adopted. */
function receiveState(
	gamefile: GameFile,
	moves: string[],
	extra: Partial<GameStateFull> = {},
): boolean {
	const state: GameStateFull = { kind: 'full', finalized: false, moves: moves.map((token) => ({ token })), ...extra }; // prettier-ignore
	return resyncer.handleGameState(gamefile, undefined, state);
}

/** Queues a premove. */
function premove(gamefile: GameFile, token: string): void {
	premoves.addPremove(gamefile, undefined, icnmoves.parseTokenMove(token));
}

/** Asserts the page's board is exactly the one these moves reach, special rights included. */
function expectBoard(gamefile: GameFile, moves: string[], position?: string): void {
	expect(gamefile.moves.map((move) => move.token)).toEqual(moves);
	const expected = buildBoard(moves, position);
	const read = ({ pieces, whosTurn, state }: GameFile): object => ({
		position: positionkey.of(pieces, whosTurn),
		viewing: state.local.moveIndex,
		state: state.global,
		inCheck: state.local.inCheck,
	});
	expect(read(gamefile)).toEqual(read(expected));
}

/** The tokens of the moves submitted to the server. */
function submitted(): string[] {
	return page.sent.flatMap((message) => message.action === 'submitmove' ? [message.value.move] : []); // prettier-ignore
}

// Setup -----------------------------------------------------------------------

beforeAll(async () => {
	vi.stubGlobal('window', { gamePageData: {} });
	await variantcache.loadAllVariants();
});

beforeEach(() => {
	Object.assign(page, { inSync: true, validated: true, sent: [], resubscribed: 0 });
	window.gamePageData.engineGame = undefined;
	GameBus.dispatch('game-unloaded'); // Forgets the last test's premoves.
});

// Resync Tests ----------------------------------------------------------------

describe('moves the server has that we lack', () => {
	it.each([1, 4])('forwards the last %i moves we have not received', (missing) => {
		const gamefile = load(MOVES.slice(0, -missing), p.WHITE);
		expect(receiveState(gamefile, MOVES)).toBe(true);
		expectBoard(gamefile, MOVES);
		expect(page.sent).toEqual([]);
	});

	it('forwards onto the front while we view an earlier move', () => {
		const gamefile = load(MOVES.slice(0, 3), p.WHITE);
		movesequence.viewIndex(gamefile, undefined, 0, false);
		receiveState(gamefile, MOVES);
		expectBoard(gamefile, MOVES);
	});
});

describe('moves we have that the server lacks', () => {
	it('resubmits our last move when the server never got it, leaving it on the board', () => {
		const gamefile = load(MOVES.slice(0, 3), p.WHITE);
		expect(receiveState(gamefile, MOVES.slice(0, 2))).toBe(true);
		expectBoard(gamefile, MOVES.slice(0, 3));
		expect(page.sent).toEqual([
			{ action: 'submitmove', value: { move: MOVES[2], moveNumber: 3, gameConclusion: undefined, away: null } }, // prettier-ignore
		]);
	});

	it('resubmits both moves of our double turn when the server never got them', () => {
		const ourMoves = DOUBLE_TURN_MOVES.slice(0, 2);
		const gamefile = load(ourMoves, p.WHITE, DOUBLE_TURNS);
		expect(receiveState(gamefile, [])).toBe(true);
		expect(submitted()).toEqual(ourMoves);
		expectBoard(gamefile, ourMoves, DOUBLE_TURNS);
	});

	it("resubmits the engine's moves along with ours", () => {
		window.gamePageData.engineGame = { engine: 'apeiron', strengthLevel: 1 };
		const gamefile = load(MOVES, p.WHITE);
		receiveState(gamefile, MOVES.slice(0, 2));
		expect(submitted()).toEqual(MOVES.slice(2));
		expectBoard(gamefile, MOVES);
	});

	it('keeps the checkmate of one we resubmit', () => {
		const gamefile = load(FOOLS_MATE, p.BLACK);
		receiveState(gamefile, FOOLS_MATE.slice(0, 3));
		expect(submitted()).toEqual(FOOLS_MATE.slice(3));
		expect(gamefile.gameConclusion).toEqual({ condition: 'checkmate', victor: p.BLACK });
	});

	it("rewinds our move when one after it is our opponent's", () => {
		const gamefile = load(DOUBLE_TURN_MOVES.slice(0, 3), p.WHITE, DOUBLE_TURNS);
		expect(receiveState(gamefile, DOUBLE_TURN_MOVES.slice(0, 1))).toBe(true);
		expect(submitted()).toEqual([]);
		expectBoard(gamefile, DOUBLE_TURN_MOVES.slice(0, 1), DOUBLE_TURNS);
	});

	it('rewinds our last move when the server refused it, without resubmitting it', () => {
		const gamefile = load(MOVES.slice(0, 3), p.WHITE);
		expect(receiveState(gamefile, MOVES.slice(0, 2), { forceSync: true })).toBe(true);
		expectBoard(gamefile, MOVES.slice(0, 2));
		expect(submitted()).toEqual([]);
	});

	it('rewinds a move we made as the game was ending', () => {
		const gamefile = load(MOVES.slice(0, 3), p.WHITE);
		const gameConclusion: GameConclusion = { condition: 'time', victor: p.BLACK };
		receiveState(gamefile, MOVES.slice(0, 2), { gameConclusion });
		expectBoard(gamefile, MOVES.slice(0, 2));
		expect(gamefile.gameConclusion).toEqual(gameConclusion);
		expect(submitted()).toEqual([]);
	});

	it('rewinds a checkmate the server refused, letting the game go on', () => {
		const gamefile = load(FOOLS_MATE, p.BLACK);
		expect(gamefile.gameConclusion).toEqual({ condition: 'checkmate', victor: p.BLACK });
		receiveState(gamefile, FOOLS_MATE.slice(0, 3), { forceSync: true });
		expectBoard(gamefile, FOOLS_MATE.slice(0, 3));
		expect(gamefile.gameConclusion).toBeUndefined();
	});
});

describe('the same moves, or different ones', () => {
	it('changes nothing when we already match it, not even which move we are viewing', () => {
		const gamefile = load(MOVES, p.WHITE);
		movesequence.viewIndex(gamefile, undefined, 0, false);
		expect(receiveState(gamefile, MOVES)).toBe(true);
		expect(gamefile.state.local.moveIndex).toBe(0);
		movesequence.viewFront(gamefile, undefined, false);
		expectBoard(gamefile, MOVES);
		expect(page.sent).toEqual([]);
	});

	it('replaces moves that differ from the ones the server has', () => {
		const gamefile = load([...MOVES.slice(0, 2), '7,1>6,3'], p.WHITE);
		receiveState(gamefile, MOVES);
		expectBoard(gamefile, MOVES);
	});

	it.each([
		['the start', 0],
		['before castling', 6],
		['before an en passant capture', 9],
	])('rewinds to %s, and forwards back', (_, length) => {
		const gamefile = load(SPECIAL_MOVES, p.WHITE);
		receiveState(gamefile, SPECIAL_MOVES.slice(0, length), { forceSync: true });
		expectBoard(gamefile, SPECIAL_MOVES.slice(0, length));
		receiveState(gamefile, SPECIAL_MOVES);
		expectBoard(gamefile, SPECIAL_MOVES);
	});
});

describe.each([
	['the server validates', true],
	['the server does not validate', false],
])('the end of a game %s', (_, validated) => {
	beforeEach(() => {
		page.validated = validated;
	});

	it.each([
		['its last move', 3],
		['every move', 0],
	])('ends it with the move that ended it, having missed %s', (_, received) => {
		const gamefile = load(FOOLS_MATE.slice(0, received), p.WHITE);
		const gameConclusion: GameConclusion = { condition: 'checkmate', victor: p.BLACK };
		expect(receiveState(gamefile, FOOLS_MATE, { gameConclusion })).toBe(true);
		expectBoard(gamefile, FOOLS_MATE);
		expect(gamefile.gameConclusion).toEqual(gameConclusion);
		expect(page.sent).toEqual([]);
	});

	it('ends it with a resignation that followed a move we missed', () => {
		const gamefile = load(MOVES.slice(0, 3), p.WHITE);
		const gameConclusion: GameConclusion = { condition: 'resignation', victor: p.WHITE };
		expect(receiveState(gamefile, MOVES, { gameConclusion })).toBe(true);
		expectBoard(gamefile, MOVES);
		expect(gamefile.gameConclusion).toEqual(gameConclusion);
		expect(page.sent).toEqual([]);
	});
});

describe('an opponent who cheats', () => {
	it.each([
		['reports', false, ['report']],
		['cannot report', true, []],
	])('%s an illegal move of our opponent, and stops short of it', (_, validated, expected) => {
		page.validated = validated;
		const gamefile = load(MOVES.slice(0, 2), p.BLACK);
		expect(receiveState(gamefile, [...MOVES.slice(0, 2), '4,2>4,7'])).toBe(false);
		expectBoard(gamefile, MOVES.slice(0, 2));
		expect(page.sent.map(({ action }) => action)).toEqual(expected);
	});

	it('reports a win our opponent falsely claims, and stops short of it', () => {
		page.validated = false;
		const gamefile = load(MOVES.slice(0, 3), p.WHITE);
		const gameConclusion: GameConclusion = { condition: 'checkmate', victor: p.BLACK };
		expect(receiveState(gamefile, MOVES, { gameConclusion })).toBe(false);
		expectBoard(gamefile, MOVES.slice(0, 3));
		expect(page.sent.map(({ action }) => action)).toEqual(['report']);
	});
});

// Premove Tests ---------------------------------------------------------------

describe('premoves through a resync', () => {
	it("plays the first once the opponent's missing move arrives, keeping the rest queued", () => {
		const gamefile = load(MOVES.slice(0, 1), p.WHITE);
		premove(gamefile, MOVES[2]!);
		premove(gamefile, '4,4>4,5');
		receiveState(gamefile, MOVES.slice(0, 2));
		expect(submitted()).toEqual([MOVES[2]]);
		expect(premoves.hasAtleastOnePremove()).toBe(true);
		premoves.cancelPremoves(gamefile);
		expectBoard(gamefile, MOVES.slice(0, 3));
	});

	it('plays both of our double turn', () => {
		const gamefile = load(DOUBLE_TURN_MOVES.slice(0, 2), p.WHITE, DOUBLE_TURNS);
		for (const token of DOUBLE_TURN_MOVES.slice(4)) premove(gamefile, token);
		receiveState(gamefile, DOUBLE_TURN_MOVES.slice(0, 4));
		expect(submitted()).toEqual(DOUBLE_TURN_MOVES.slice(4));
		expect(premoves.hasAtleastOnePremove()).toBe(false);
		expectBoard(gamefile, DOUBLE_TURN_MOVES, DOUBLE_TURNS);
	});

	it('keeps the checkmate of one it plays', () => {
		const gamefile = load(FOOLS_MATE.slice(0, 2), p.BLACK);
		premove(gamefile, FOOLS_MATE[3]!);
		receiveState(gamefile, FOOLS_MATE.slice(0, 3));
		expectBoard(gamefile, FOOLS_MATE);
		expect(gamefile.gameConclusion).toEqual({ condition: 'checkmate', victor: p.BLACK });
	});

	it("doesn't play one after the opponent's last move, once they resigned", () => {
		const gamefile = load(MOVES.slice(0, 1), p.WHITE);
		premove(gamefile, MOVES[2]!);
		const gameConclusion: GameConclusion = { condition: 'resignation', victor: p.WHITE };
		receiveState(gamefile, MOVES.slice(0, 2), { gameConclusion });
		expect(submitted()).toEqual([]);
		premoves.cancelPremoves(gamefile);
		expectBoard(gamefile, MOVES.slice(0, 2));
	});

	it('drops one the missing move made illegal, and the rest with it', () => {
		const gamefile = load(MOVES.slice(0, 3), p.WHITE);
		premove(gamefile, '4,4>4,5'); // The pawn is captured first.
		premove(gamefile, '1,2>1,3');
		receiveState(gamefile, MOVES);
		expect(premoves.hasAtleastOnePremove()).toBe(false);
		expect(submitted()).toEqual([]);
		expectBoard(gamefile, MOVES);
	});

	it('keeps them when nothing was missing', () => {
		const gamefile = load(MOVES.slice(0, 1), p.WHITE);
		premove(gamefile, MOVES[2]!);
		receiveState(gamefile, MOVES.slice(0, 1));
		expect(premoves.hasAtleastOnePremove()).toBe(true);
		expect(submitted()).toEqual([]);
	});

	it('drops them all when a move of our own was missing', () => {
		const gamefile = load(MOVES.slice(0, 1), p.WHITE);
		premove(gamefile, '1,2>1,3');
		receiveState(gamefile, MOVES);
		expect(premoves.hasAtleastOnePremove()).toBe(false);
		expect(submitted()).toEqual([]);
		expectBoard(gamefile, MOVES);
	});

	it('drops them all when the move before them is rewound', () => {
		const gamefile = load(MOVES.slice(0, 1), p.WHITE);
		premove(gamefile, MOVES[2]!);
		receiveState(gamefile, [], { forceSync: true });
		expect(premoves.hasAtleastOnePremove()).toBe(false);
		expect(submitted()).toEqual([]);
		expectBoard(gamefile, []);
	});
});

// Live Move Tests -------------------------------------------------------------

describe("the opponent's move, live", () => {
	it('is played when it is the next one', () => {
		const gamefile = load(MOVES.slice(0, 1), p.WHITE);
		movesendreceive.handleMove(gamefile, undefined, { move: { token: MOVES[1]! }, moveNumber: 2 }); // prettier-ignore
		expectBoard(gamefile, MOVES.slice(0, 2));
		expect(page.resubscribed).toBe(0);
	});

	it('asks for the whole game when it is not, and catches up from that', () => {
		const gamefile = load(MOVES.slice(0, 1), p.WHITE);
		movesendreceive.handleMove(gamefile, undefined, { move: { token: MOVES[3]! }, moveNumber: 4 }); // prettier-ignore
		expect(page).toMatchObject({ resubscribed: 1, inSync: false });
		expectBoard(gamefile, MOVES.slice(0, 1));
		receiveState(gamefile, MOVES);
		expectBoard(gamefile, MOVES);
	});

	it('has our premoves wait for the second move of their double turn', () => {
		const gamefile = load(DOUBLE_TURN_MOVES.slice(0, 2), p.WHITE, DOUBLE_TURNS);
		for (const token of DOUBLE_TURN_MOVES.slice(4)) premove(gamefile, token);
		movesendreceive.handleMove(gamefile, undefined, { move: { token: DOUBLE_TURN_MOVES[2]! }, moveNumber: 3 }); // prettier-ignore
		expect(submitted()).toEqual([]);
		expect(premoves.hasAtleastOnePremove()).toBe(true);
		movesendreceive.handleMove(gamefile, undefined, { move: { token: DOUBLE_TURN_MOVES[3]! }, moveNumber: 4 }); // prettier-ignore
		expect(submitted()).toEqual(DOUBLE_TURN_MOVES.slice(4));
		expectBoard(gamefile, DOUBLE_TURN_MOVES, DOUBLE_TURNS);
	});

	it('stops playing our premoves at one that ends the game', () => {
		const position = 'w:w:b:b royalcapture K1,1|R5,1|k5,8|p8,7';
		const moves = ['1,1>1,2', '1,2>1,1', '8,7>8,6', '8,6>8,5', '5,1>5,8'];
		const gamefile = load(moves.slice(0, 3), p.WHITE, position);
		for (const token of [moves[4]!, '1,1>1,2']) premove(gamefile, token);
		movesendreceive.handleMove(gamefile, undefined, { move: { token: moves[3]! }, moveNumber: 4 }); // prettier-ignore
		expect(submitted()).toEqual([moves[4]]);
		expect(gamefile.gameConclusion).toEqual({ condition: 'royalcapture', victor: p.WHITE });
	});
});
