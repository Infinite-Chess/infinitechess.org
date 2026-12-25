// src/server/game/gamemanager/gameManager.ts

/**
 * Drives the live games the server is hosting: creating them, attaching and
 * detaching their participants, and pushing their clocks.
 *
 * `activeGames.ts` holds the collection itself, `gameLifecycle.ts` takes a game from
 * concluded to evicted, and `gameRestart.ts` carries them across a server restart.
 */

import type { CustomWebSocket } from '../../socket/socketTypes.js';
import type { GameStateMessage } from '../../../shared/transport/clientbound.js';
import type { Player, PlayerGroup } from '../../../shared/chess/util/typeutil.js';
import type { AuthMemberInfo, MemberInfo } from '../../types.js';
import type { EngineGamePageInfo, StaticGameState } from '../../../shared/transport/domain.js';
import type { GameSetup, PlayerAssignments, ServerGame } from './serverGameTypes.js';

import clock from '../../../shared/chess/logic/clock.js';
import jsutil from '../../../shared/util/jsutil.js';
import moveutil from '../../../shared/chess/logic/moveutil.js';
import typeutil from '../../../shared/chess/util/typeutil.js';
import gamefile from '../../../shared/chess/logic/gamefile.js';
import gamerules from '../../../shared/chess/util/gamerules.js';
import gamefileutility from '../../../shared/chess/logic/gamefileutility.js';

import chat from './chat.js';
import logEvents from '../../utility/logEvents.js';
import disconnect from './disconnect.js';
import socketSend from '../../socket/socketSend.js';
import gameSockets from './gameSockets.js';
import gameUtility from './gameUtility.js';
import activeGames from './activeGames.js';
import activeSeeks from '../seeksmanager/activeSeeks.js';
import lobbyManager from '../seeksmanager/lobbyManager.js';
import inGameStatus from '../seeksmanager/inGameStatus.js';
import activePlayers from './activePlayers.js';
import gameLifecycle from './gameLifecycle.js';
import deadGameState from './deadGameState.js';
import featuredGames from '../featured/featuredGames.js';
import liveGameValues from './liveGameValues.js';
import memberInfoUtil from '../../auth/memberInfoUtil.js';
import analysisMatcher from '../cheatdetection/analysisMatcher.js';
import lobbySubscribers from '../seeksmanager/lobbySubscribers.js';
import gameStateBuilder from './gameStateBuilder.js';

// Types -----------------------------------------------------------------------

/** A game id resolved to its static state, from memory if it's still live and from the DB if not. */
export interface ResolvedGameState {
	state: StaticGameState;
	moveCount: number;
	/** The in-memory game. Present only while it's live. */
	game?: ServerGame;
	/** Only concluded games have one — a live game's start position rides in its setup. */
	icn?: string;
	engineGame?: EngineGamePageInfo;
	ratingChanges?: PlayerGroup<number>;
}

// Creation --------------------------------------------------------------------

/**
 * Creates and persists the `ServerGame`, then signals each requesting socket to navigate to
 * the game page (where they re-subscribe to the live game), arming a silent disconnect cushion
 * in the meantime. A player with no socket is told on their next lobby or challenge-page
 * subscribe instead.
 * @param gameID - The id the game is created under, from {@link activeGames.issueUniqueId}.
 * @param setup - The variant, time control, and rated flag of the game to start.
 * @param assignments - The color each player has, and their socket if connected.
 * @param rematchOf - The concluded game this one is a rematch of, if it is.
 */
function createGame(
	gameID: number,
	setup: GameSetup,
	assignments: PlayerAssignments,
	rematchOf?: ServerGame,
): void {
	// Joining a new game counts as leaving any concluded game still lingering for a rematch.
	for (const { identifier } of Object.values(assignments)) forceLeaveLingeringGame(identifier);

	const dateTimestamp = Date.now();
	const construction = gameUtility.resolveGameConstruction(
		setup.variant,
		dateTimestamp,
		setup.modifiers,
		setup.engineParticipant !== undefined,
	);

	const game = gamefile.initGame(setup.time, dateTimestamp, construction.gameRules);
	const match = gameUtility.initMatch(setup, gameID, assignments);
	const servergame: ServerGame = gameUtility.initServerGame(game, construction, match);
	analysisMatcher.watch(servergame);

	// Clear seeks here because every game creation path passes through here.
	// After construction succeeds & before in-game notifs.
	const identifiers = Object.values(assignments).map(({ identifier }) => identifier);
	activeSeeks.deleteForGame(gameID, identifiers);

	for (const [strcolor, { identifier, socket }] of Object.entries(assignments)) {
		// A player with no socket to push to is owed the navigate notice on their next seek-page subscribe.
		activePlayers.add(
			identifier,
			servergame.match.id,
			Number(strcolor) as Player,
			socket === undefined,
		);
	}

	activeGames.add(servergame);

	// Persist the new game to the database for restoration after server restart.
	// Must precede the per-player cushion below, which persists disconnect
	// state and therefore requires the game row to already exist.
	liveGameValues.onGameCreated(servergame);

	for (const [strcolor, { identifier, socket, leftVoluntarily }] of Object.entries(assignments)) {
		const player = Number(strcolor) as Player;
		// Alert all their seek-page clients they are in a game. Only the socket that
		// asked for this game is taken into it; their other tabs get the rejoin banner.
		inGameStatus.broadcast(identifier, socket);
		// Someone who left their challenge seek page by choice has no navigation to make, so
		// their opponent is told now. Everyone else gets 5 seconds to arrive at the game page.
		if (socket === undefined && leftVoluntarily)
			disconnect.startClaimTimer(servergame, player, false);
		else disconnect.startCushionTimer(servergame, player);
	}

	// Last: a socket removed from the lobby would no longer receive the pushes above.
	leaveLobby(assignments);

	featuredGames.onGameCreated(servergame, rematchOf);

	if (activeGames.PRINT_GAMES) {
		console.log('Starting new game:');
		gameUtility.printGame(servergame);
	}
}

/**
 * When a player joins a new game: evict the concluded game they were lingering in for a
 * rematch. Prevents back-navigation into a live game a rematch can't happen in anymore.
 */
function forceLeaveLingeringGame(identifier: AuthMemberInfo): void {
	for (const servergame of activeGames.getAll()) {
		if (!gamefileutility.isGameOver(servergame)) continue; // Only concluded games linger for a rematch.
		for (const [c, data] of Object.entries(servergame.match.playerData)) {
			if (!memberInfoUtil.eq(data.identifier, identifier)) continue;
			// Their departure was voluntary, so announce it if still connected.
			const role = Number(c) as Player;
			if (data.socket) chat.appendNotice(servergame, role, 'postgame-left');
			gameLifecycle.evict(servergame);
			return; // A player can only be a participant of one lingering game.
		}
	}
}

/** Takes each entering tab out of the lobby, telling its remaining viewers the new count. */
function leaveLobby(assignments: PlayerAssignments): void {
	let changed = false;
	for (const { socket } of Object.values(assignments)) {
		// A challenge page's socket, or one of a rematch, was never a lobby subscriber.
		if (socket && lobbySubscribers.remove(socket)) changed = true;
	}
	if (changed) lobbyManager.broadcastViewerCount();
}

/**
 * Handles a throw while starting a game — a database error issuing its id, or an unexpected
 * internal failure in {@link createGame}: logs it, then tells each connected participant a
 * server error prevented their game from starting.
 * @param error - The error thrown.
 * @param sockets - Every socket awaiting the game, undefined entries skipped.
 */
function onGameCreationError(error: unknown, sockets: (CustomWebSocket | undefined)[]): void {
	// The stack, not just the message — these are unexpected internal failures.
	logEvents.addAndPrint(`Error creating game: ${jsutil.getErrorStack(error)}`, 'errLog');
	for (const ws of sockets) {
		if (ws) socketSend.send(ws, 'general', 'toast-error', ws.t.responses.errors.server_error);
	}
}

// Participant Subscription ----------------------------------------------------

/**
 * The whole participant subscribe: evicts any other socket that was here, runs the
 * reconnect side-effects, attaches theirs, then answers it with the game state.
 * @param kind - `'full'` answers a `subscribe`, `'lean'` a `subscriberematch`.
 * @throws If a database error occurs.
 */
function subscribeParticipant(
	servergame: ServerGame,
	ws: CustomWebSocket,
	ourRole: Player,
	kind: GameStateMessage['kind'],
): void {
	const match = servergame.match;
	const playerData = match.playerData[ourRole]!;
	const wasAbsent = playerData.socket === undefined;
	// A desynced tab resubscribes on the socket it already holds, superseding nobody.
	const supersededSocket = playerData.socket === ws ? undefined : playerData.socket;
	if (supersededSocket) {
		socketSend.send(supersededSocket, 'game', 'supersededbytab', undefined);
		gameSockets.detachParticipant(match, supersededSocket);
	}

	// Must run before the attach. Its chat notices go only to attached sockets, so running it
	// here keeps ours out of a delta — the state's log below is what carries it to us instead.
	runReconnectSideEffects(servergame, ourRole, wasAbsent);

	playerData.socket = ws;
	activePlayers.consumeNavigateNotice(playerData.identifier); // They've arrived; any pending lobby notice is moot.
	ws.metadata.subscriptions.game = {
		id: match.id,
		color: ourRole,
	};

	// Must run before the state is built, which reads these clocks.
	// A takeover kicks the previous tab, terminating its engine worker
	// mid-search, so rewind the engine's turn before this client resumes it.
	if (supersededSocket) freezeEngineClock(servergame);
	resumeEngineClock(servergame);

	gameSockets.sendGameState(servergame, ourRole, kind, false);
}

/**
 * Runs the side-effects of a player (re)attaching their socket to a game.
 * While live: clears any disconnect/claim timer and notifies live-game tracking they reconnected.
 * Post-conclusion (game lingering for a rematch): clears the reconnection cushion and tells the
 * opponent we're back so their rematch button re-enables.
 * @param wasAbsent - Whether they held no socket before this one. A refresh or a second tab
 * replaces a socket already there.
 */
function runReconnectSideEffects(
	servergame: ServerGame,
	ourRole: Player,
	wasAbsent: boolean,
): void {
	/** Whether the opponent had been told they could claim, elapsed or not. */
	const claimWindowWasSet = servergame.match.playerData[ourRole]!.disconnect.claim !== undefined;

	disconnect.cancelTimer(servergame.match, ourRole);

	const opponentRole = typeutil.invertPlayer(ourRole);
	if (!gamefileutility.isGameOver(servergame)) {
		liveGameValues.onPlayerReconnected(servergame, ourRole);
		// Alert their opponent we have returned, if they were informed of the disconnect
		if (claimWindowWasSet) {
			gameSockets.sendToColor(servergame.match, opponentRole, 'game', 'opponentreconnect', undefined); // prettier-ignore
			// Pairs structurally with the disconnect notice: a claim window is only ever set
			// inside startClaimTimer, and cancelTimer clears it, so the two can't repeat.
			chat.appendNotice(servergame, ourRole, 'reconnected');
		}
	} else if (wasAbsent) {
		// Alert their opponent we're back, only if they were told we left. A second tab
		// supersedes a socket that was already here, which never sends `opponentleft` —
		// leaveRematchWindow is the sole clearer of that socket, and the only sender of it.
		gameSockets.sendToColor(servergame.match, opponentRole, 'game', 'opponentreturn', undefined); // prettier-ignore
		chat.appendNotice(servergame, ourRole, 'postgame-returned');
	}
}

/**
 * Unsubscribes a player's websocket from the game it's subscribed to. Called when the socket closes.
 * @param involuntary - Whether we should give them a 5-second cushion to re-sub before we
 * start a disconnect claim timer. False if they closed the tab.
 */
function unsubscribeParticipant(ws: CustomWebSocket, involuntary: boolean): void {
	const { id, color: role } = ws.metadata.subscriptions.game!; // Guaranteed: only called on a subscribed socket.
	const servergame = activeGames.getByID(id)!;

	if (!gamefileutility.isGameOver(servergame)) {
		gameSockets.detachParticipant(servergame.match, ws);
		// Game is ongoing: inform the opponent they disconnected.
		if (involuntary) {
			// Internet interruption. Give them 5 seconds before opening the opponent's claim window.
			disconnect.startCushionTimer(servergame, role);
			// The tab lives on and its engine keeps searching, so its clock keeps ticking.
			// Intended, even if it loses on time: a lost connection costs humans the same.
		} else {
			// Immediately open the opponent's claim window.
			disconnect.startClaimTimer(servergame, role, involuntary);
			// Closed tab manually: the page is gone, taking the engine's worker with it.
			freezeEngineClock(servergame);
		}
	} else {
		// Post-conclusion: the game only lingers for the rematch handshake — no claim window applies.
		leaveRematchWindow(servergame, role, involuntary);
	}
}

/**
 * Takes a player out of a concluded game's rematch window: detaches their socket, withdraws any
 * rematch offer of theirs, and informs their opponent. The game is then memory-evicted if that
 * leaves nobody — at once, or after a reconnection cushion when the leave was involuntary.
 * Called when their socket closes after the game has ended.
 */
function leaveRematchWindow(servergame: ServerGame, role: Player, involuntary: boolean): void {
	const match = servergame.match;
	const playerdata = match.playerData[role]!;

	chat.appendNotice(servergame, role, 'postgame-left');
	gameSockets.detachParticipant(match, playerdata.socket!); // Guaranteed: our sole caller's socket still holds this game's subscription.

	// Withdraw their rematch offer, if any, and tell the opponent they've left (disable + unglow).
	match.rematchOffers.delete(role);
	gameSockets.sendToColor(match, typeutil.invertPlayer(role), 'game', 'opponentleft', undefined); // prettier-ignore

	if (!involuntary) {
		// Gone immediately.
		gameLifecycle.evictIfBothLeft(servergame);
	} else {
		// Network drop — give them the reconnection cushion before considering them gone.
		playerdata.disconnect.cushion = {
			id: setTimeout(() => {
				delete playerdata.disconnect.cushion;
				gameLifecycle.evictIfBothLeft(servergame);
			}, disconnect.RECONNECT_CUSHION_MS),
			endTime: Date.now() + disconnect.RECONNECT_CUSHION_MS,
		};
	}
}

/**
 * Unsubscribes a spectator's websocket from the game it's spectating. Called when the socket closes.
 * Unlike participants, spectators have no disconnect timers or opponent to notify.
 */
function unsubscribeSpectator(ws: CustomWebSocket): void {
	const { id } = ws.metadata.subscriptions.spectating!; // Guaranteed: only called on a subscribed socket.
	const servergame = activeGames.getByID(id)!;
	gameSockets.detachSpectator(servergame, ws);
	gameSockets.broadcastSpectatorCount(servergame);
}

// Clocks ----------------------------------------------------------------------

/**
 * Pushes the game clock, adding increment. Resets the timer
 * to auto terminate the game when a player loses on time.
 * @returns The new time (in ms) of the player that just moved after increment is added.
 */
function pushClock(servergame: ServerGame): number | undefined {
	const lastMoveIndex = servergame.moves.length - 1;
	servergame.whosTurn = gamerules.getWhosTurnAtMoveIndex(servergame.gameRules, lastMoveIndex);

	if (servergame.untimed) return; // Don't adjust the times if the game isn't timed.

	const data = clock.push(servergame);

	armAutoTimeLoss(servergame);

	return data;
}

/** Arms a timer that auto-concludes the game when the player whose turn it is runs out of time. */
function armAutoTimeLoss(servergame: ServerGame): void {
	if (
		servergame.untimed ||
		gamefileutility.isGameOver(servergame) ||
		!moveutil.isGameResignable(servergame) ||
		servergame.clocks.ticking === undefined
	)
		return;

	// Cancel previous auto loss timer if it exists
	clearTimeout(servergame.match.autoTimeLossTimeoutID);
	servergame.match.autoTimeLossTimeoutID = setTimeout(
		() => gameLifecycle.concludeOnTime(servergame),
		Math.max(servergame.clocks.ticking.timeRemainingAtStart, 0),
	);
}

/** If it's an engine game: Pauses the engine's clock, rewinding its turn. */
function freezeEngineClock(servergame: ServerGame): void {
	const engine = servergame.match.engineParticipant;
	if (
		engine === undefined || // Not an engine game
		servergame.untimed || // No clocks
		servergame.clocks.ticking === undefined || // Already frozen
		servergame.whosTurn !== engine.color || // Not the engine's turn
		gamefileutility.isGameOver(servergame)
	)
		return;

	servergame.clocks.currentTime[engine.color] = servergame.clocks.ticking.timeRemainingAtStart;
	clock.endGame(servergame);
	clearTimeout(servergame.match.autoTimeLossTimeoutID);
	liveGameValues.onEngineClockChanged(servergame);
	gameSockets.broadcastEngineClock(servergame);
	featuredGames.onClock(servergame);
}

/** Restarts the engine's frozen clock: a client has attached to think for it. */
function resumeEngineClock(servergame: ServerGame): void {
	const engine = servergame.match.engineParticipant;
	if (
		engine === undefined || // Not an engine game
		servergame.untimed || // No clocks
		servergame.clocks.ticking !== undefined || // Already ticking
		servergame.whosTurn !== engine.color || // Not the engine's turn
		gamefileutility.isGameOver(servergame) ||
		!moveutil.isGameResignable(servergame)
	)
		return;

	const remaining = servergame.clocks.currentTime[engine.color]!;
	clock.edit(servergame.clocks, {
		clocks: { ...servergame.clocks.currentTime },
		ticking: { color: engine.color, losesAt: Date.now() + remaining },
	});
	armAutoTimeLoss(servergame);
	liveGameValues.onEngineClockChanged(servergame);
	gameSockets.broadcastEngineClock(servergame);
	featuredGames.onClock(servergame);
}

// SSR Page State --------------------------------------------------------------

/**
 * Resolves a game id's {@link StaticGameState} — live (in memory) or dead (in the DB) —
 * plus its ply count and liveness, for the SSR game page. `undefined` if no such game.
 * @throws If a database error occurs.
 */
function produceStaticGameState(id: number): ResolvedGameState | undefined {
	const game = activeGames.getByID(id); // Defined if live
	if (game !== undefined)
		return {
			game,
			state: gameStateBuilder.buildStaticState(game),
			moveCount: game.moves.length,
			engineGame: game.match.engineParticipant
				? {
						engine: game.match.engineParticipant.engine,
						strengthLevel: game.match.engineParticipant.strengthLevel,
					}
				: undefined,
			ratingChanges: deadGameState.readRatingChanges(id),
		};

	return deadGameState.produceStaticState(id); // undefined if the game doesn't exist
}

/**
 * The color a viewer played in a game, or `undefined` if they weren't a participant.
 * A live game matches guests and members alike; an evicted one members only,
 * dead guests having no stored identifier.
 * @throws If a database error occurs.
 */
function resolveParticipantRole(
	id: number,
	resolved: ResolvedGameState,
	memberInfo: MemberInfo,
): Player | undefined {
	const { game } = resolved;
	if (game) {
		for (const [strColor, { identifier }] of Object.entries(game.match.playerData)) {
			if (memberInfoUtil.eqPartial(identifier, memberInfo)) return Number(strColor) as Player;
		}
		return undefined;
	}
	if (!memberInfo.signedIn) return undefined;
	return deadGameState.resolveParticipantColor(id, memberInfo.user_id);
}

// Exports ---------------------------------------------------------------------

export default {
	// Creation
	createGame,
	onGameCreationError,
	// Participant Subscription
	subscribeParticipant,
	unsubscribeParticipant,
	unsubscribeSpectator,
	// Clocks
	pushClock,
	// SSR Page State
	produceStaticGameState,
	resolveParticipantRole,
};
