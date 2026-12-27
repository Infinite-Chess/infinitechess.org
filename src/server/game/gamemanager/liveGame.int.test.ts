// src/server/game/gamemanager/liveGame.int.test.ts

/**
 * Plays live games through the real socket routers into the in-memory database, from creation to
 * eviction, checking what each connection is told, what's stored, and who is free to play again.
 */

import type { VariantCode } from '../../../shared/chess/util/variantcodes.js';
import type { AuthMemberInfo } from '../../types.js';
import type { GameConclusion } from '../../../shared/chess/util/typeschemas.js';
import type { CustomWebSocket } from '../../socket/socketTypes.js';
import type { GameSetup, ServerGame } from './serverGameTypes.js';
import type {
	ServerboundGameMessage,
	SubmitMoveMessage,
} from '../../../shared/transport/serverbound.js';
import type {
	ClientboundGameMessage,
	ClientboundGeneralMessage,
	ClientboundLobbyMessage,
	GameStateFull,
} from '../../../shared/transport/clientbound.js';

import { WebSocket } from 'ws';
import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest';

import socketutil from '../../../shared/util/socketutil.js';
import metadatautil from '../../../shared/chess/util/metadatautil.js';
import variantcache from '../../../shared/chess/variants/variantcache.js';
import { players as p } from '../../../shared/chess/util/typeutil.js';

import manifest from '../../config/manifest.js';
import socketSubs from '../../socket/socketSubs.js';
import acceptSeek from '../seeksmanager/acceptSeek.js';
import createSeek from '../seeksmanager/createSeek.js';
import disconnect from './disconnect.js';
import gameRouter from './gameRouter.js';
import socketClose from '../../socket/socketClose.js';
import gameManager from './gameManager.js';
import activeGames from './activeGames.js';
import activeSeeks from '../seeksmanager/activeSeeks.js';
import gameRestart from './gameRestart.js';
import databaseInit from '../../database/databaseInit.js';
import gamesManager from '../../database/gamesManager.js';
import activePlayers from './activePlayers.js';
import gameLifecycle from './gameLifecycle.js';
import socketRegistry from '../../socket/socketRegistry.js';
import databaseTables from '../../database/databaseTables.js';
import reqTranslations from '../../config/reqTranslations.js';
import createEngineGame from '../seeksmanager/createEngineGame.js';
import liveGamesManager from '../../database/liveGamesManager.js';
import translationLoader from '../../config/translationLoader.js';

// Types -----------------------------------------------------------------------

/** A message sent to a tab. */
type Received = ClientboundGameMessage | ClientboundLobbyMessage | ClientboundGeneralMessage;
/** What each action carries, for those carrying anything. */
type Values = { [M in Extract<Received, { value: unknown }> as M['action']]: M['value'] };
/** One browser tab: its socket, and everything it was sent but heartbeats. */
type Tab = { ws: CustomWebSocket; received: Received[] };

/** How a socket closed, as the server hears it. */
type Closure = { code: number; reason: string };

// Constants -------------------------------------------------------------------

/** They closed the tab, or left the page. */
const LEFT: Closure = { code: 1000, reason: socketutil.CLOSURE_REASONS.CLOSED_BY_CLIENT };
/** Their connection dropped. */
const DROPPED: Closure = { code: 1006, reason: '' };
/** Their device sent too many requests. */
const RATE_LIMITED: Closure = { code: 1009, reason: socketutil.CLOSURE_REASONS.TOO_MANY_REQUESTS };

const SECOND = 1000;
const MINUTE = 60 * SECOND;
/** Longer than any wait of the server's could sensibly be. */
const AGES = 60 * MINUTE;
/** Leaves Black to move, in a game that may be resigned. */
const OPENING = ['1,2>1,4', '1,7>1,5', '2,2>2,4'];
/** Black mates on move 4. */
const FOOLS_MATE = ['6,2>6,3', '5,7>5,5', '7,2>7,4', '4,8>8,4'];

/** A custom position where each player gets two turns in a row. */
const DOUBLE_TURNS = 'w:w:b:b royalcapture K1,1|P2,2|k8,8|p7,7';
/** Both of White's turns, then both of Black's, then White's first again. */
const DOUBLE_TURN_MOVES = ['2,2>2,3', '2,3>2,4', '7,7>7,6', '7,6>7,5', '2,4>2,5'];

// State -----------------------------------------------------------------------

/** Numbers every guest, socket and tab. */
let nextId = 0;

// Tabs ------------------------------------------------------------------------

/** A guest nobody else in the file is. */
function newGuest(): AuthMemberInfo {
	return { signedIn: false, browser_id: `guest-${nextId++}` };
}

/** Opens a tab for the user. */
function openTab(memberInfo: AuthMemberInfo): Tab {
	const received: Received[] = [];
	const metadata: CustomWebSocket['metadata'] = {
		subscriptions: {},
		cookies: {},
		userAgent: '',
		memberInfo,
		id: `socket-${nextId++}`,
		tabId: `tab-${nextId++}`,
		IP: '',
		echoTimers: {},
	};
	const ws = {
		readyState: WebSocket.OPEN,
		terminate: () => {}, // Called as nothing here echoes.
		close: () => {}, // Called once old enough to expire.
		send: (data: string) => {
			const { contents } = JSON.parse(data);
			if (contents.action !== 'ping') received.push(contents);
		},
		t: reqTranslations.build('en-US'),
		metadata,
	} as unknown as CustomWebSocket;
	socketRegistry.add(ws);
	return { ws, received };
}

/** Sends a game message from the tab, returning what it was sent back. */
function send(tab: Tab, message: ServerboundGameMessage): Received[] {
	tab.received.length = 0;
	gameRouter.route(tab.ws, message);
	return tab.received;
}

/** Submits a move from the tab, returning what it was sent back. */
function move(tab: Tab, token: string, options: Partial<SubmitMoveMessage> = {}): Received[] {
	const moveNumber = gameOf(tab).moves.length + 1;
	return send(tab, { action: 'submitmove', value: { move: token, moveNumber, away: null, ...options } }); // prettier-ignore
}

/** Closes the tab's socket. */
function close(tab: Tab, { code, reason }: Closure): void {
	Object.assign(tab.ws, { readyState: WebSocket.CLOSED });
	socketClose.onclose(tab.ws, code, Buffer.from(reason));
}

/** Brings the tab's player back to the game, on a new connection. */
function reopen(tab: Tab, id: number): Tab {
	const reopened = openTab(tab.ws.metadata.memberInfo);
	send(reopened, { action: 'subscribe', value: id });
	return reopened;
}

// Games -----------------------------------------------------------------------

/** The live game the tab plays in. */
function gameOf(tab: Tab): ServerGame {
	return activeGames.getByID(tab.ws.metadata.subscriptions.game!.id)!;
}

/** Starts a game with a tab open for each player, and plays the moves. A `position` replaces the variant. */
function startGame(
	{ moves = [], variant = 'Chess', position, time = '600+5' }: { moves?: string[]; variant?: VariantCode; position?: string; time?: GameSetup['time'] } = {}, // prettier-ignore
): { id: number; white: Tab; black: Tab; game: ServerGame } {
	const white = openTab(newGuest());
	const black = openTab(newGuest());
	const id = activeGames.issueUniqueId();
	gameManager.createGame(
		id,
		{
			variant: position === undefined ? { kind: 'preset', code: variant } : { kind: 'custom', position }, // prettier-ignore
			time,
			rated: false,
			private: false,
		},
		{
			[p.WHITE]: { identifier: white.ws.metadata.memberInfo, socket: white.ws },
			[p.BLACK]: { identifier: black.ws.metadata.memberInfo, socket: black.ws },
		},
	);
	for (const tab of [white, black]) send(tab, { action: 'subscribe', value: id });
	const game = activeGames.getByID(id)!;
	for (const token of moves) move(game.whosTurn === p.WHITE ? white : black, token);
	white.received.length = black.received.length = 0;
	return { id, white, black, game };
}

/** Starts a game for a human playing White against the engine. */
function startEngineGame(
	moves: string[],
	variant: VariantCode = 'Classical',
): { id: number; human: Tab; game: ServerGame } {
	const human = openTab(newGuest());
	const id = activeGames.issueUniqueId();
	gameManager.createGame(
		id,
		{
			variant: { kind: 'preset', code: variant },
			time: '600+5',
			rated: false,
			private: false,
			engineParticipant: { color: p.BLACK, engine: 'apeiron', version: '1', strengthLevel: 1 }, // prettier-ignore
		},
		{ [p.WHITE]: { identifier: human.ws.metadata.memberInfo, socket: human.ws } },
	);
	send(human, { action: 'subscribe', value: id });
	for (const token of moves) move(human, token);
	return { id, human, game: activeGames.getByID(id)! };
}

/** Restarts the server, `downtime` ms after it stopped. */
function restart(downtime: number): void {
	gameRestart.prepForShutdown();
	vi.advanceTimersByTime(downtime);
	gameRestart.restoreLiveGames();
}

// Reading Results -------------------------------------------------------------

/** The actions of what a tab was sent, in order. */
function actions(tab: Tab): string[] {
	return tab.received.map((message) => message.action);
}

/** The value of the only message of `action` the tab was sent. */
function valueOf<A extends keyof Values>(tab: Tab, action: A): Values[A] {
	const matches = tab.received.filter((message) => message.action === action);
	expect(matches, `${action} among ${actions(tab)}`).toHaveLength(1);
	return (matches[0] as unknown as { value: Values[A] }).value;
}

/** The full game state the tab was sent. */
function stateOf(tab: Tab): GameStateFull {
	const state = valueOf(tab, 'gamestate');
	if (state.kind !== 'full') throw Error('Expected a full game state.');
	return state;
}

/** Waits until the tab may claim against its disconnected opponent. */
function waitUntilClaimable(tab: Tab): void {
	vi.advanceTimersByTime(valueOf(tab, 'opponentdisconnect').millisUntilClaimable);
}

/** Whether the game still has a row in the live tables. */
function isStoredLive(id: number): boolean {
	return liveGamesManager.getAll().some((row) => row.game_id === id);
}

/** Asserts the game was logged with this conclusion, isn't stored as live, and freed its players. */
function expectEnded(id: number, conclusion: GameConclusion, tabs: Tab[]): void {
	const result = metadatautil.getResultFromVictor(conclusion.victor);
	expect(gamesManager.getData(id, ['termination', 'result'])).toEqual({ termination: conclusion.condition, result }); // prettier-ignore
	expect(isStoredLive(id)).toBe(false);
	for (const tab of tabs) expect(activePlayers.hasSocket(tab.ws)).toBe(false);
}

// Setup -----------------------------------------------------------------------

beforeAll(async () => {
	databaseInit.buildSchema();
	translationLoader.load();
	vi.spyOn(manifest, 'getEngineVersion').mockReturnValue('1'); // A rematch asks the build for it.
	await variantcache.loadAllVariants();
});

beforeEach(() => {
	vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] }); // prettier-ignore
});

afterEach(() => {
	gameRestart.prepForShutdown();
	databaseTables.clear(); // Else a restart would restore every other test's games too.
	vi.clearAllTimers();
	vi.useRealTimers();
});

// Playing Tests ---------------------------------------------------------------

describe('connecting', () => {
	it('turns an accepted seek into a game for both players, in the colors asked for', () => {
		const owner = openTab(newGuest());
		const accepter = openTab(newGuest());
		for (const tab of [owner, accepter]) socketSubs.sub(tab.ws, 'lobby');
		createSeek.create(owner.ws, { variant: { kind: 'preset', code: 'Classical' }, time: '600+5', color: p.BLACK, mode: 'casual', private: false }); // prettier-ignore
		const id = activeSeeks.getIDOfUser(owner.ws.metadata.memberInfo)!;
		acceptSeek.accept(accepter.ws, id);

		expect(valueOf(owner, 'ingame')).toEqual({ id, role: p.BLACK, navigate: true });
		expect(valueOf(accepter, 'ingame')).toEqual({ id, role: p.WHITE, navigate: true });
		expect(activeSeeks.getByID(id)).toBeUndefined();
		createSeek.create(owner.ws, { variant: { kind: 'preset', code: 'Classical' }, time: '600+5', color: null, mode: 'casual', private: false }); // prettier-ignore
		expect(activeSeeks.getIDOfUser(owner.ws.metadata.memberInfo)).toBeUndefined(); // In a game
	});

	it('answers a resync on the same connection with only the game state', () => {
		const { id, white, black } = startGame({ moves: OPENING });
		expect(send(white, { action: 'subscribe', value: id })).toEqual([
			{ action: 'gamestate', value: expect.objectContaining({ kind: 'full', moves: OPENING.map((token) => ({ token })) }) }, // prettier-ignore
		]);
		expect(black.received).toEqual([]);
		move(black, '2,7>2,5');
		expect(actions(white)).toContain('move');
	});

	it('hands the game to a second tab, sending only the first home', () => {
		const { id, white, black, game } = startGame({ moves: OPENING });
		const second = openTab(white.ws.metadata.memberInfo);
		send(second, { action: 'subscribe', value: id });
		expect(actions(white)).toEqual(['supersededbytab']);
		expect(actions(second)).toEqual(['gamestate']);
		expect(black.received).toEqual([]);
		close(white, LEFT); // The old tab going home says nothing about the player.
		expect(black.received).toEqual([]);
		expect(send(white, { action: 'resign' })).toEqual([]);
		expect(game.gameConclusion).toBeUndefined();
		move(black, '2,7>2,5');
		expect(actions(second)).toContain('move');
	});

	it('shows a spectator the game, but none of its private state, and takes no moves from them', () => {
		const { id, white, game } = startGame({ moves: OPENING });
		const spectator = openTab(newGuest());
		send(spectator, { action: 'subscribe', value: id });
		const state = stateOf(spectator);
		expect(state.moves).toHaveLength(OPENING.length);
		expect(state.participantState).toBeUndefined();
		expect(valueOf(white, 'spectatorcount')).toBe(1);
		send(spectator, { action: 'submitmove', value: { move: '2,7>2,5', moveNumber: 4, away: null } }); // prettier-ignore
		send(spectator, { action: 'resign' });
		expect(game.moves).toHaveLength(OPENING.length);
		expect(game.gameConclusion).toBeUndefined();
		close(spectator, LEFT);
		expect(game.spectators.size).toBe(0);
	});

	it('says when a game is no longer live', () => {
		expect(send(openTab(newGuest()), { action: 'subscribe', value: 1 })).toEqual([{ action: 'notlive' }]); // prettier-ignore
	});
});

describe('moves', () => {
	it('passes a legal move to the opponent and spectators, with the clocks', () => {
		const { id, white, black, game } = startGame({ moves: OPENING });
		const spectator = openTab(newGuest());
		send(spectator, { action: 'subscribe', value: id });
		white.received.length = spectator.received.length = 0;
		vi.advanceTimersByTime(10 * SECOND);
		expect(move(black, '2,7>2,5')).toEqual([{ action: 'clock', value: expect.anything() }]);
		for (const tab of [white, spectator])
			expect(valueOf(tab, 'move')).toMatchObject({
				move: { token: '2,7>2,5' },
				moveNumber: 4,
				clockValues: { ticking: { color: p.WHITE } },
			});
		// Spent 10 seconds, and earned the increment back.
		expect(game.clocks!.currentTime[p.BLACK]).toBe(10 * MINUTE - 10 * SECOND + 5 * SECOND);
	});

	it.each([
		['an illegal', '2,7>2,3', undefined, 'illegal_move'],
		['a too distant', `2,7>2,${'9'.repeat(200)}`, undefined, 'move_too_far'],
		['a wrongly numbered', '2,7>2,5', 3, undefined],
	] as const)('refuses %s move, answering with the real board', (_, token, moveNumber, toast) => {
		const { white, black, game } = startGame({ moves: OPENING });
		move(black, token, moveNumber === undefined ? {} : { moveNumber });
		const state = stateOf(black);
		expect(state.moves).toEqual(OPENING.map((token) => ({ token })));
		if (toast) {
			expect(valueOf(black, 'toast-error')).toBe(black.ws.t.responses.game[toast]);
			expect(state.forceSync).toBe(true); // Else they would submit the refused move again.
		} else expect(state.forceSync).toBeUndefined();
		expect(white.received).toEqual([]);
		expect(game.moves).toHaveLength(OPENING.length);
	});

	it('refuses a move out of turn, and ignores a malformed one', () => {
		const { white, black, game } = startGame({ moves: OPENING });
		expect(move(white, '3,2>3,4').map((m) => m.action)).toEqual(['gamestate']);
		move(black, 'nonsense');
		expect(actions(white)).toEqual(['gamestate']);
		expect(game.moves).toHaveLength(OPENING.length);
	});
});

describe('games the server does not validate', () => {
	const variant = 'Amazon_Chandelier';

	it('takes the mover at their word for winning, but not for losing', () => {
		const { id, white, black, game } = startGame({ moves: OPENING, variant });
		move(black, '2,7>2,5', { gameConclusion: { condition: 'checkmate', victor: p.WHITE } });
		expect(game.moves).toHaveLength(OPENING.length);
		move(black, '2,7>2,5', { gameConclusion: { condition: 'checkmate', victor: p.BLACK } });
		expect(valueOf(white, 'move').gameConclusion?.victor).toBe(p.BLACK);
		expectEnded(id, { condition: 'checkmate', victor: p.BLACK }, [white, black]);
	});

	it('ignores a promotion its record would be unreadable with', () => {
		const { white, black, game } = startGame({ moves: OPENING, variant });
		move(black, `2,7>2,5=1${'0'.repeat(30)}Q`);
		expect(white.received).toEqual([]);
		expect(game.moves).toHaveLength(OPENING.length);
	});

	it('overturns a result reported in time, but not after', () => {
		const report = { action: 'report', value: { reason: '', opponentsMoveNumber: 4 } } as const;
		const win = { gameConclusion: { condition: 'checkmate', victor: p.BLACK } } as const;
		const reported = startGame({ moves: OPENING, variant });
		move(reported.black, '2,7>2,5', win);
		send(reported.white, report);
		for (const tab of [reported.white, reported.black])
			expect(stateOf(tab).moves).toHaveLength(OPENING.length);
		expectEnded(reported.id, { condition: 'aborted' }, []);

		const late = startGame({ moves: OPENING, variant });
		move(late.black, '2,7>2,5', win);
		vi.advanceTimersByTime(MINUTE);
		expect(actions(late.white)).toContain('finalized');
		send(late.white, report);
		expectEnded(late.id, { condition: 'checkmate', victor: p.BLACK }, []);
	});
});

// Disconnecting Tests ---------------------------------------------------------

describe('disconnecting', () => {
	it('says nothing of a drop they return from in time', () => {
		const { id, white, black } = startGame({ moves: OPENING });
		close(white, DROPPED);
		vi.advanceTimersByTime(disconnect.RECONNECT_CUSHION_MS - 1);
		reopen(white, id);
		vi.advanceTimersByTime(disconnect.RECONNECT_CUSHION_MS);
		expect(black.received).toEqual([]);
	});

	it.each([
		['lost connection', DROPPED, disconnect.RECONNECT_CUSHION_MS],
		['were rate limited', RATE_LIMITED, disconnect.RECONNECT_CUSHION_MS],
		['left', LEFT, 0],
	])('lets their opponent claim the win once they %s, but not early', (_, closure, cushion) => {
		const { id, white, black, game } = startGame({ moves: OPENING });
		close(white, closure);
		vi.advanceTimersByTime(cushion);
		const { millisUntilClaimable, voluntary } = valueOf(black, 'opponentdisconnect');
		expect(voluntary).toBe(closure === LEFT);
		vi.advanceTimersByTime(millisUntilClaimable - 1);
		send(black, { action: 'claimvictory' });
		expect(game.gameConclusion).toBeUndefined();
		vi.advanceTimersByTime(1);
		send(black, { action: 'claimvictory' });
		expectEnded(id, { condition: 'disconnect', victor: p.BLACK }, [white, black]);
	});

	it('gives longer to return from a lost connection than from leaving', () => {
		const [left, dropped] = [LEFT, DROPPED].map((closure) => {
			const { white, black } = startGame({ moves: OPENING });
			close(white, closure);
			vi.advanceTimersByTime(disconnect.RECONNECT_CUSHION_MS);
			return valueOf(black, 'opponentdisconnect').millisUntilClaimable;
		});
		expect(dropped).toBeGreaterThan(left!);
	});

	it('lets their opponent take a draw instead', () => {
		const { id, white, black } = startGame({ moves: OPENING });
		close(white, LEFT);
		waitUntilClaimable(black);
		send(black, { action: 'claimdraw' });
		expectEnded(id, { condition: 'abandonment', victor: null }, [white, black]);
	});

	it('withdraws the claim once they return', () => {
		const { id, white, black, game } = startGame({ moves: OPENING });
		close(white, LEFT);
		waitUntilClaimable(black);
		reopen(white, id);
		expect(actions(black)).toContain('opponentreconnect');
		send(black, { action: 'claimvictory' });
		expect(game.gameConclusion).toBeUndefined();
	});

	it.each([
		['a draw', OPENING, { condition: 'abandonment', victor: null }],
		['an abort if it barely began', OPENING.slice(0, 1), { condition: 'aborted' }],
	] as [string, string[], GameConclusion][])(
		'ends a game both abandoned as %s',
		(_, moves, conclusion) => {
			gameLifecycle.startPeriodicAbandonmentSweep();
			const { id, white, black } = startGame({ moves, time: '-' });
			close(white, LEFT);
			vi.advanceTimersByTime(AGES);
			expect(isStoredLive(id)).toBe(true); // One is still here.
			close(black, DROPPED);
			vi.advanceTimersByTime(disconnect.RECONNECT_CUSHION_MS);
			expect(isStoredLive(id)).toBe(true); // Both may yet return.
			vi.advanceTimersByTime(AGES);
			expectEnded(id, conclusion, [white, black]);
			expect(activeGames.getByID(id)).toBeUndefined();
		},
	);

	it('gives a game abandoned again the full wait again', () => {
		gameLifecycle.startPeriodicAbandonmentSweep();
		const { id, white, black } = startGame({ moves: OPENING, time: '-' });
		for (const tab of [white, black]) close(tab, LEFT);
		vi.advanceTimersByTime(MINUTE);
		const returned = reopen(white, id);
		vi.advanceTimersByTime(AGES);
		close(returned, LEFT);
		vi.advanceTimersByTime(MINUTE);
		expect(isStoredLive(id)).toBe(true);
	});
});

// Ending Tests ----------------------------------------------------------------

describe('draw offers', () => {
	it('ends the game once accepted, by the opponent alone', () => {
		const { id, white, black, game } = startGame({ moves: OPENING });
		send(black, { action: 'offerdraw' });
		expect(actions(white)).toContain('drawoffer');
		send(black, { action: 'acceptdraw' });
		expect(game.gameConclusion).toBeUndefined();
		send(white, { action: 'acceptdraw' });
		expectEnded(id, { condition: 'agreement', victor: null }, [white, black]);
	});

	it.each([
		['declining it', (white: Tab) => send(white, { action: 'declinedraw' })],
		['playing on', (white: Tab, black: Tab) => (move(black, '2,7>2,5'), move(white, '3,2>3,4'))], // prettier-ignore
	])('closes on %s', (_, respond) => {
		const { white, black, game } = startGame({ moves: OPENING });
		send(black, { action: 'offerdraw' });
		respond(white, black);
		send(white, { action: 'acceptdraw' });
		expect(game.gameConclusion).toBeUndefined();
	});

	it('may not be repeated at once', () => {
		const { white, black } = startGame({ moves: OPENING });
		send(black, { action: 'offerdraw' });
		send(white, { action: 'declinedraw' });
		white.received.length = 0;
		send(black, { action: 'offerdraw' });
		expect(white.received).toEqual([]);
	});
});

describe('ending', () => {
	it('logs a checkmate with its finishing move, which is never stored as live', () => {
		const updates = vi.spyOn(liveGamesManager, 'update');
		const { id, white, black } = startGame({ moves: FOOLS_MATE.slice(0, -1) });
		updates.mockClear();
		move(black, FOOLS_MATE.at(-1)!);
		expect(updates).not.toHaveBeenCalled();
		updates.mockRestore();
		expect(valueOf(white, 'move').gameConclusion).toEqual({ condition: 'checkmate', victor: p.BLACK }); // prettier-ignore
		expect(actions(black)).toEqual(['gameconclusion', 'finalized']);
		expectEnded(id, { condition: 'checkmate', victor: p.BLACK }, [white, black]);
		expect(gamesManager.getData(id, ['move_count'])!.move_count).toBe(FOOLS_MATE.length);
	});

	it('ends on a resignation, which nothing can follow', () => {
		const { id, white, black, game } = startGame({ moves: OPENING });
		send(white, { action: 'resign' });
		send(black, { action: 'resign' });
		move(black, '2,7>2,5');
		expect(game.moves).toHaveLength(OPENING.length);
		expectEnded(id, { condition: 'resignation', victor: p.BLACK }, [white, black]);
	});

	it('ends when a clock runs out, showing whoever may have moved the real board', () => {
		const { id, white, black } = startGame({ moves: OPENING });
		vi.advanceTimersByTime(10 * MINUTE - 1);
		expect(isStoredLive(id)).toBe(true);
		vi.advanceTimersByTime(1);
		expect(actions(black)).toContain('gamestate');
		expect(valueOf(white, 'gameconclusion').gameConclusion.victor).toBe(p.WHITE);
		expectEnded(id, { condition: 'time', victor: p.WHITE }, [white, black]);
	});

	it('may be aborted only at the start, and is then logged only if a move was played', () => {
		const early = startGame({ moves: OPENING.slice(0, 1) });
		send(early.white, { action: 'abort' });
		expectEnded(early.id, { condition: 'aborted' }, [early.white, early.black]);

		const unplayed = startGame();
		send(unplayed.white, { action: 'abort' });
		expect(gamesManager.isLogged(unplayed.id)).toBe(false);
		expect(isStoredLive(unplayed.id)).toBe(false);

		const late = startGame({ moves: OPENING });
		send(late.white, { action: 'abort' });
		expect(late.game.gameConclusion).toBeUndefined();
	});

	it('may be aborted, and runs no clocks, until everyone has played their double turn', () => {
		const start = (length: number): ReturnType<typeof startGame> =>
			startGame({ moves: DOUBLE_TURN_MOVES.slice(0, length), position: DOUBLE_TURNS });

		for (const length of [2, 3]) {
			const early = start(length);
			vi.advanceTimersByTime(AGES);
			send(early.black, { action: 'resign' });
			expect(early.game.gameConclusion).toBeUndefined();
			send(early.black, { action: 'abort' });
			expectEnded(early.id, { condition: 'aborted' }, [early.white, early.black]);
		}

		const begun = start(4);
		vi.advanceTimersByTime(AGES);
		expectEnded(begun.id, { condition: 'time', victor: p.BLACK }, [begun.white, begun.black]);

		// An abort may have been sent before their opponent's move arrived
		const crossed = start(4);
		send(crossed.white, { action: 'abort' });
		expectEnded(crossed.id, { condition: 'aborted' }, [crossed.white, crossed.black]);

		const late = start(5);
		send(late.black, { action: 'abort' });
		expect(late.game.gameConclusion).toBeUndefined();
	});
});

describe('afterward', () => {
	it('starts a rematch with colors swapped, once both ask for one', () => {
		const { id, white, black } = startGame({ moves: OPENING });
		send(white, { action: 'resign' });
		send(white, { action: 'offerrematch' });
		expect(actions(black)).toContain('rematchoffer');
		send(black, { action: 'offerrematch' });
		const rematch = valueOf(white, 'rematchstarted');
		expect(rematch).toEqual({ id: expect.any(Number), role: p.BLACK });
		expect(valueOf(black, 'rematchstarted')).toEqual({ id: rematch.id, role: p.WHITE });
		expect(activeGames.getByID(id)).toBeUndefined();
		expect(activeGames.getByID(rematch.id)).toBeDefined();
	});

	it('leaves memory once both have left, allowing for a dropped connection', () => {
		const { id, white, black } = startGame({ moves: OPENING });
		send(white, { action: 'resign' });
		close(white, LEFT);
		expect(actions(black)).toContain('opponentleft');
		close(black, DROPPED);
		expect(activeGames.getByID(id)).toBeDefined();
		vi.advanceTimersByTime(disconnect.RECONNECT_CUSHION_MS);
		expect(activeGames.getByID(id)).toBeUndefined();
	});
});

// Restart Tests ---------------------------------------------------------------

describe('a server restart', () => {
	it('restores the board, clocks, draw offer and claim', () => {
		const { id, white, black } = startGame({ moves: OPENING });
		send(black, { action: 'offerdraw' });
		close(black, LEFT);
		const { millisUntilClaimable } = valueOf(white, 'opponentdisconnect');
		waitUntilClaimable(white);
		restart(SECOND);
		const returned = reopen(white, id);
		const state = stateOf(returned);
		expect(state.moves).toEqual(OPENING.map((token) => ({ token })));
		expect(state.clockValues!.clocks[p.BLACK]).toBe(10 * MINUTE - millisUntilClaimable - SECOND); // prettier-ignore
		expect(state.participantState!.drawOffer.unconfirmed).toBe(true);
		send(returned, { action: 'claimvictory' });
		expectEnded(id, { condition: 'disconnect', victor: p.WHITE }, [white, black]);
	});

	it('gives whoever was connected time to return before telling their opponent', () => {
		const { id, white } = startGame({ moves: OPENING });
		restart(SECOND);
		const returned = reopen(white, id);
		vi.advanceTimersByTime(disconnect.RECONNECT_CUSHION_MS - 1);
		expect(actions(returned)).toEqual(['gamestate']);
		vi.advanceTimersByTime(1);
		expect(actions(returned)).toContain('opponentdisconnect');
	});

	it.each([
		['during the restart', 10 * MINUTE, 0],
		['afterward', SECOND, 10 * MINUTE],
	])('ends a game whose clock runs out %s', (_, downtime, uptime) => {
		const { id, white, black } = startGame({ moves: OPENING });
		restart(downtime);
		vi.advanceTimersByTime(uptime);
		expectEnded(id, { condition: 'time', victor: p.WHITE }, [white, black]);
	});
});

// Engine Game Tests -----------------------------------------------------------

describe('engine games', () => {
	it.each([
		['White', p.WHITE, p.BLACK],
		['Black', p.BLACK, p.WHITE],
	])('start with the human as %s if asked for, who may not start another', (_, color, engine) => {
		const human = openTab(newGuest());
		const request = { variant: { kind: 'preset', code: 'Classical' }, time: '600+5', color, strengthLevel: 1 } as const; // prettier-ignore
		createEngineGame.create(human.ws, request);
		const { gameID, role } = activePlayers.getEntry(human.ws.metadata.memberInfo)!;
		expect(role).toBe(color);
		expect(activeGames.getByID(gameID)!.match.engineParticipant!.color).toBe(engine);
		createEngineGame.create(human.ws, request);
		expect(activeGames.getAll()).toHaveLength(1);
	});

	it("takes the engine's moves from its opponent, correcting them when one is refused", () => {
		const { human, game } = startEngineGame(['1,2>1,4']);
		move(human, '1,7>1,1');
		expect(stateOf(human)).toMatchObject({ moves: [{ token: '1,2>1,4' }], forceSync: true }); // prettier-ignore
		move(human, '1,7>1,5');
		expect(game.moves).toHaveLength(2);
	});
});

describe("the engine's clock", () => {
	/** Starts a game with the engine to move, its clock no longer at the starting time. */
	function startOnEngineTurn(): {
		id: number;
		human: Tab;
		game: ServerGame;
		engineClock: number;
	} {
		const { id, human, game } = startEngineGame(OPENING);
		vi.advanceTimersByTime(MINUTE);
		move(human, '2,7>2,5');
		move(human, '3,2>3,4');
		return { id, human, game, engineClock: game.clocks!.currentTime[p.BLACK]! };
	}

	/** The engine's clock, as the tab was last shown it. */
	function engineClockOf(tab: Tab): number {
		return stateOf(tab).clockValues!.clocks[p.BLACK]!;
	}

	it("keeps the engine's clock running over a dropped connection, as its search goes on", () => {
		const { id, human, engineClock } = startOnEngineTurn();
		close(human, DROPPED);
		vi.advanceTimersByTime(MINUTE);
		expect(engineClockOf(reopen(human, id))).toBe(engineClock - MINUTE);
	});

	it("stops the engine's clock when its tab closes, then starts its turn over", () => {
		const { id, human, engineClock } = startOnEngineTurn();
		vi.advanceTimersByTime(5 * SECOND);
		// Showing anyone the clocks brings the engine's up to date, which must be undone too.
		send(openTab(newGuest()), { action: 'subscribe', value: id });
		close(human, LEFT);
		vi.advanceTimersByTime(20 * MINUTE); // Longer than it had left.
		const returned = reopen(human, id);
		expect(engineClockOf(returned)).toBe(engineClock);
		vi.advanceTimersByTime(5 * SECOND);
		send(returned, { action: 'subscribe', value: id });
		expect(engineClockOf(returned)).toBe(engineClock - 5 * SECOND);
	});

	it("starts the engine's turn over when a second tab takes the game", () => {
		const { id, human, engineClock } = startOnEngineTurn();
		vi.advanceTimersByTime(5 * SECOND);
		expect(engineClockOf(reopen(human, id))).toBe(engineClock);
	});

	it("never stops the human's own clock", () => {
		const { id, human } = startEngineGame(OPENING.slice(0, 2));
		close(human, LEFT);
		vi.advanceTimersByTime(MINUTE);
		const state = stateOf(reopen(human, id));
		expect(state.clockValues!.clocks[p.WHITE]).toBe(9 * MINUTE);
	});

	it.each([
		['still stopped, if its tab was closed', (human: Tab) => close(human, LEFT), 0],
		['charged for the downtime, if it was thinking', () => {}, MINUTE],
		['charged for the downtime, if it was thinking again', (human: Tab, id: number) => (close(human, LEFT), reopen(human, id)), MINUTE], // prettier-ignore
	])("restores the engine's clock %s", (_, before, charged) => {
		const { id, human, engineClock } = startOnEngineTurn();
		before(human, id);
		restart(MINUTE);
		const returned = reopen(human, id);
		expect(engineClockOf(returned)).toBe(engineClock - charged);
		move(returned, '4,7>4,5');
		expect(gameOf(returned).moves).toHaveLength(OPENING.length + 3);
	});

	it('can still be won on time once the engine has been stopped and started', () => {
		const { id, human, engineClock } = startOnEngineTurn();
		close(human, LEFT);
		const returned = reopen(human, id);
		vi.advanceTimersByTime(engineClock);
		expectEnded(id, { condition: 'time', victor: p.WHITE }, [returned]);
	});
});

describe('ending an engine game', () => {
	it('ends when the engine delivers checkmate', () => {
		const { id, human } = startEngineGame(FOOLS_MATE, 'Chess');
		expect(actions(human)).toEqual(['gameconclusion', 'finalized']);
		expectEnded(id, { condition: 'checkmate', victor: p.BLACK }, [human]);
	});

	it("shows the human the real board when the game ends on the engine's turn", () => {
		const { id, human } = startEngineGame(OPENING);
		human.received.length = 0;
		vi.advanceTimersByTime(11 * MINUTE);
		expect(stateOf(human).moves).toHaveLength(OPENING.length);
		expectEnded(id, { condition: 'time', victor: p.WHITE }, [human]);
	});

	it.each([
		['the win', OPENING, { condition: 'disconnect', victor: p.BLACK }],
		['nothing if it barely began', OPENING.slice(0, 1), { condition: 'aborted' }],
	] as [string, string[], GameConclusion][])(
		'gives the engine %s once the human stays away too long',
		(_, moves, conclusion) => {
			gameLifecycle.startPeriodicAbandonmentSweep();
			const { id, human } = startEngineGame(moves);
			close(human, LEFT);
			expect(isStoredLive(id)).toBe(true);
			vi.advanceTimersByTime(AGES);
			expectEnded(id, conclusion, [human]);
			expect(activeGames.getByID(id)).toBeUndefined();
		},
	);

	it('ends when the engine resigns, and rematches it at once with colors swapped', () => {
		const { id, human } = startEngineGame(OPENING);
		send(human, { action: 'engineresign' });
		expectEnded(id, { condition: 'resignation', victor: p.WHITE }, [human]);
		send(human, { action: 'offerrematch' });
		const rematch = valueOf(human, 'rematchstarted');
		expect(rematch.role).toBe(p.BLACK);
		expect(activeGames.getByID(rematch.id)!.match.engineParticipant!.color).toBe(p.WHITE);
	});
});
