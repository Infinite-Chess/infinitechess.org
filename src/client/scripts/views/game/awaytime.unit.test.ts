// src/client/scripts/views/game/awaytime.unit.test.ts

/**
 * Plays out games while the page loses and regains us, checking the time away each of our moves
 * is sent with. The board is stubbed: only its moves, turn order and events matter here.
 */

import type { GameRules } from '../../../../shared/chess/util/gamerules.js';

import { describe, it, expect, beforeAll, beforeEach, afterAll, vi } from 'vitest';

import gamerules from '../../../../shared/chess/util/gamerules.js';
import { Player, players as p } from '../../../../shared/chess/util/typeutil.js';

import awaytime from './awaytime.js';
import { GameBus } from '../../board/GameBus.js';

// State -----------------------------------------------------------------------

/** What the stubs below read. Hoisted above the import that listens to them. */
const page = vi.hoisted(() => {
	const stub = {
		focused: true,
		role: undefined as Player | undefined,
		gamefile: undefined as unknown as { moves: null[]; gameRules: GameRules },
		window: new EventTarget(),
		document: Object.assign(new EventTarget(), { hidden: false, hasFocus: () => stub.focused }),
	};
	vi.stubGlobal('window', stub.window);
	vi.stubGlobal('document', stub.document);
	return stub;
});

// Stubs -----------------------------------------------------------------------

vi.mock('../../game/chess/gameslot.js', () => ({ default: { getGamefile: () => page.gamefile } }));
vi.mock('../../game/chess/gamesession.js', () => ({
	default: { getRole: () => page.role, isItOurTurn: () => getNextMover() === page.role },
}));

// Helpers ---------------------------------------------------------------------

/** The player whose turn it is. */
function getNextMover(): Player {
	const { gameRules, moves } = page.gamefile;
	return gamerules.getWhosTurnAtMoveIndex(gameRules, moves.length - 1);
}

/** Loads a new game of this turn order, as `role` plays it. */
function load(role: Player, turnOrder: Player[]): void {
	page.role = role;
	page.gamefile = { moves: [], gameRules: { turnOrder, winConditions: {} } };
	GameBus.dispatch('game-loaded');
}

/** The next player in the turn order moves. Returns the time away it's sent with. */
function move(): ReturnType<typeof awaytime.getMove> {
	page.gamefile.moves.push(null);
	GameBus.dispatch('moves-changed');
	return awaytime.getMove(page.gamefile.moves.length - 1);
}

/** The last move is taken back. */
function takeBack(): void {
	page.gamefile.moves.pop();
	GameBus.dispatch('moves-changed');
}

/** Time passes. */
function wait(ms: number): void {
	vi.advanceTimersByTime(ms);
}

/** The page loses focus, or regains it. */
function setFocused(focused: boolean): void {
	page.focused = focused;
	page.window.dispatchEvent(new Event(focused ? 'focus' : 'blur'));
}

/** The page is hidden, or shown again. */
function setHidden(hidden: boolean): void {
	page.document.hidden = hidden;
	page.document.dispatchEvent(new Event('visibilitychange'));
}

/** The page loses us for this long. */
function leave(ms: number): void {
	setFocused(false);
	wait(ms);
	setFocused(true);
}

// Setup -----------------------------------------------------------------------

beforeAll(() => {
	vi.useFakeTimers({ toFake: ['performance'] });
});

beforeEach(() => {
	setFocused(true);
});

afterAll(() => {
	vi.useRealTimers();
	vi.unstubAllGlobals();
});

// Tests -----------------------------------------------------------------------

describe.each([
	['white-black', p.WHITE, p.BLACK],
	['black-white', p.BLACK, p.WHITE],
])('taking turns, %s', (_, first, second) => {
	it('splits the time away between both turns, moving first', () => {
		load(first, [first, second]);
		leave(1000);
		wait(200);
		expect(move()).toEqual([0, 1000, 200]);
		leave(3000);
		move();
		leave(2000);
		wait(500);
		expect(move()).toEqual([3000, 2000, 500]);
	});

	it('splits the time away between both turns, moving second', () => {
		load(second, [first, second]);
		leave(3000);
		move();
		leave(1000);
		wait(200);
		expect(move()).toEqual([3000, 1000, 200]);
	});
});

describe('one absence', () => {
	beforeEach(() => {
		load(p.WHITE, [p.WHITE, p.BLACK]);
		move();
	});

	it('is null when the page never lost us', () => {
		wait(5000);
		move();
		wait(5000);
		expect(move()).toBeNull();
	});

	it("is split where it spans the opponent's move", () => {
		setFocused(false);
		wait(3000);
		move();
		wait(1000);
		setFocused(true);
		wait(200);
		expect(move()).toEqual([3000, 1000, 200]);
	});

	it('lasts while the page is hidden, unfocused, or both', () => {
		setHidden(true);
		wait(1000);
		setFocused(false);
		wait(1000);
		setHidden(false);
		wait(1000);
		setFocused(true);
		wait(200);
		move();
		expect(move()).toEqual([3000, 0, 200]);
	});

	it('has no return when we move during it, by premove, and carries on into our next move', () => {
		setFocused(false);
		wait(3000);
		move();
		expect(move()).toEqual([3000, 0, null]);
		wait(1000);
		setFocused(true);
		move();
		wait(200);
		expect(move()).toEqual([1000, 0, 200]);
	});
});

describe('two turns in a row', () => {
	const DOUBLE_TURNS = [p.WHITE, p.WHITE, p.BLACK, p.BLACK];

	it('counts the time before our second move as ours', () => {
		load(p.WHITE, DOUBLE_TURNS);
		move();
		leave(5000);
		wait(200);
		expect(move()).toEqual([0, 5000, 200]);
	});

	it("counts both of the opponent's as theirs", () => {
		load(p.WHITE, DOUBLE_TURNS);
		move();
		move();
		leave(3000);
		move();
		leave(2000);
		move();
		leave(1000);
		wait(200);
		expect(move()).toEqual([5000, 1000, 200]);
	});
});

describe('a move of ours the server refused', () => {
	beforeEach(() => {
		load(p.WHITE, [p.WHITE, p.BLACK]);
		leave(4000);
		move();
		takeBack();
	});

	it('is replaced by one sent with the time away since the refusal', () => {
		leave(2000);
		wait(200);
		expect(move()).toEqual([0, 2000, 200]);
	});

	it('is replaced by one sent without the time away before the refusal', () => {
		expect(move()).toBeNull();
	});
});

it('keeps the time away of earlier moves, for resubmitting them', () => {
	load(p.WHITE, [p.WHITE, p.BLACK]);
	leave(1000);
	const sent = move();
	move();
	move();
	expect(awaytime.getMove(0)).toEqual(sent);
});
