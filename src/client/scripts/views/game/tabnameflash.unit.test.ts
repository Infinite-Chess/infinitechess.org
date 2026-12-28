// src/client/scripts/views/game/tabnameflash.unit.test.ts

/**
 * Plays out games while we're in another tab, checking when its title flashes "YOUR MOVE" and
 * when the reminder sound plays. The board is stubbed: only its moves, turn order and events
 * matter here.
 */

import type { GameRules } from '../../../../shared/chess/util/gamerules.js';

import { describe, it, expect, beforeEach, afterAll, vi } from 'vitest';

import gamerules from '../../../../shared/chess/util/gamerules.js';
import { Player, players as p } from '../../../../shared/chess/util/typeutil.js';

import { GameBus } from '../../board/GameBus.js';

import './tabnameflash.js';

// State -----------------------------------------------------------------------

/** What the stubs below read and record. Hoisted above the import that listens to them. */
const page = vi.hoisted(() => {
	const stub = {
		role: undefined as Player | undefined,
		gamefile: undefined as unknown as { moves: null[]; gameRules: GameRules },
		/** Whether the game isn't over. */
		live: true,
		document: Object.assign(new EventTarget(), { hidden: true, title: 'Game' }),
		/** How many reminder sounds have played. */
		reminders: 0,
	};
	vi.stubGlobal('document', stub.document);
	vi.stubGlobal('t', { game: { your_move: 'YOUR MOVE' } });
	return stub;
});

// Stubs -----------------------------------------------------------------------

vi.mock('../../board/gamesound.js', () => ({
	default: { playSoundEffect: () => page.reminders++ },
}));
vi.mock('../../game/chess/gameslot.js', () => ({
	default: { getGamefile: () => page.gamefile, isGameLive: () => page.live },
}));
vi.mock('../../game/chess/gamesession.js', () => ({
	default: { isItOurTurn: () => getNextMover() === page.role },
}));

// Constants -------------------------------------------------------------------

/** Longer than any flash or reminder takes to come. */
const LONG_MS = 60_000;

/** What {@link watch} sees while we're alerted. */
const ALERTED = { titles: ['YOUR MOVE', 'Game'], reminders: 1 };
/** What {@link watch} sees while we aren't. */
const SILENT = { titles: ['Game'], reminders: 0 };

// Helpers ---------------------------------------------------------------------

/** The player whose turn it is. */
function getNextMover(): Player {
	const { gameRules, moves } = page.gamefile;
	return gamerules.getWhosTurnAtMoveIndex(gameRules, moves.length - 1);
}

/** Loads a new game of this turn order, as `role` plays it. */
function load(role: Player, turnOrder: Player[]): void {
	page.role = role;
	page.live = true;
	page.gamefile = {
		moves: [],
		gameRules: { turnOrder, winConditions: {} },
	};
	GameBus.dispatch('game-loaded');
}

/** The next player in the turn order moves. */
function move(): void {
	page.gamefile.moves.push(null);
	GameBus.dispatch('moves-changed');
}

/** The page is hidden, or shown again. */
function setHidden(hidden: boolean): void {
	page.document.hidden = hidden;
	page.document.dispatchEvent(new Event('visibilitychange'));
}

/** Lets a long time pass. Returns each title the tab had, and how many reminders played. */
function watch(): { titles: string[]; reminders: number } {
	page.reminders = 0;
	const titles = new Set<string>();
	for (let ms = 0; ms < LONG_MS; ms += 500) {
		titles.add(page.document.title);
		vi.advanceTimersByTime(500);
	}
	return { titles: [...titles], reminders: page.reminders };
}

// Setup -----------------------------------------------------------------------

beforeEach(() => {
	vi.useFakeTimers();
	setHidden(true);
});

afterAll(() => {
	vi.useRealTimers();
	vi.unstubAllGlobals();
});

// Tests -----------------------------------------------------------------------

describe('taking turns', () => {
	beforeEach(() => {
		load(p.BLACK, [p.WHITE, p.BLACK]);
	});

	it("alerts us once it's our turn, and not before", () => {
		expect(watch()).toEqual(SILENT);
		move();
		expect(watch()).toEqual(ALERTED);
	});

	it("alerts us from the start when it's already our turn", () => {
		load(p.WHITE, [p.WHITE, p.BLACK]);
		expect(watch()).toEqual(ALERTED);
	});

	it('stays silent when we leave on our turn', () => {
		setHidden(false);
		move();
		setHidden(true);
		expect(watch()).toEqual(SILENT);
	});

	it('stays silent while we are on the page', () => {
		setHidden(false);
		move();
		expect(watch()).toEqual(SILENT);
	});

	it.each([
		['our premove is played', () => move()],
		['we return', () => setHidden(false)],
		['the game ends', () => GameBus.dispatch('game-concluded')],
	])('stops once %s', (_, event) => {
		move();
		event();
		expect(watch()).toEqual(SILENT);
	});
});

describe('two turns in a row', () => {
	const DOUBLE_TURNS = [p.WHITE, p.WHITE, p.BLACK, p.BLACK];

	it("waits for the second of the opponent's moves", () => {
		load(p.BLACK, DOUBLE_TURNS);
		move();
		expect(watch()).toEqual(SILENT);
		move();
		expect(watch()).toEqual(ALERTED);
	});

	it('carries on after our first, and stops after our second', () => {
		load(p.WHITE, DOUBLE_TURNS);
		move();
		expect(watch()).toEqual(ALERTED);
		move();
		expect(watch()).toEqual(SILENT);
	});

	it('stays silent after our first, if it ends the game', () => {
		load(p.WHITE, DOUBLE_TURNS);
		page.live = false;
		move();
		expect(watch()).toEqual(SILENT);
	});
});
