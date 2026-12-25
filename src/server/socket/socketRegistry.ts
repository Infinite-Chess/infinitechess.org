// src/server/socket/socketRegistry.ts

/**
 * This script stores all open websockets organized by ID, IP, session, and member.
 *
 * This contains methods for terminating all websockets by given criteria,
 * and rate limiting the socket count per user.
 */

import type { ClosureReason } from '../../shared/util/socketutil.js';
import type { CustomWebSocket } from './socketTypes.js';

import uuid from '../../shared/util/uuid.js';
import timeutil from '../../shared/util/timeutil.js';
import socketutil from '../../shared/util/socketutil.js';

import requestContext from '../utility/requestContext.js';

// Constants -------------------------------------------------------------------

const MAX_SOCKETS_ALLOWED_PER_IP = 10;
const MAX_SOCKETS_ALLOWED_PER_SESSION = 5;

/**
 * The maximum age a websocket connection will live before auto terminating, in milliseconds.
 * Users have to provide authentication whenever they open a new socket.
 */
const MAX_WEBSOCKET_AGE_MS = timeutil.toMillis(15, 'minutes');
// const MAX_WEBSOCKET_AGE_MS = timeutil.toMillis(10, 'seconds'); // Debugging

// State -----------------------------------------------------------------------

/** All active websocket connections, keyed by their socket ID. */
const websocketConnections: { [id: string]: CustomWebSocket } = {};
/** Open socket ID's per IP address. */
const connectedIPs = new Map<string, string[]>();
/** Open socket ID's per session token. */
const connectedSessions = new Map<string, string[]>();
/** Open socket ID's per member user ID. */
const connectedMembers = new Map<number, string[]>();

// Adding / Removing from the lists --------------------------------------------

/** Adds a websocket to all the tracking lists, and arms its expiry timer. */
function add(ws: CustomWebSocket): void {
	websocketConnections[ws.metadata.id] = ws;
	addConnectionToList(connectedIPs, ws.metadata.IP, ws.metadata.id);
	// Only a signed-in socket's jwt was validated.
	if (ws.metadata.memberInfo.signedIn) {
		addConnectionToList(connectedSessions, ws.metadata.cookies.jwt!, ws.metadata.id);
		addConnectionToList(connectedMembers, ws.metadata.memberInfo.user_id, ws.metadata.id);
	}

	startTimerToExpireSocket(ws);
}

/** Removes a websocket from all the tracking lists, and cancels its expiry timer. */
function remove(ws: CustomWebSocket): void {
	delete websocketConnections[ws.metadata.id];
	removeConnectionFromList(connectedIPs, ws.metadata.IP, ws.metadata.id);
	if (ws.metadata.memberInfo.signedIn) {
		removeConnectionFromList(connectedSessions, ws.metadata.cookies.jwt!, ws.metadata.id);
		removeConnectionFromList(connectedMembers, ws.metadata.memberInfo.user_id, ws.metadata.id);
	}

	clearTimeout(ws.metadata.clearafter); // Cancel the timer to auto delete it at the end of its life
}

/** Adds a socket ID to the specified collection under the provided key. */
function addConnectionToList<K>(collection: Map<K, string[]>, key: NoInfer<K>, id: string): void {
	const ids = collection.get(key);
	if (ids) ids.push(id);
	else collection.set(key, [id]);
}

/** Removes a socket ID from the specified collection under the provided key. */
function removeConnectionFromList<K>(
	collection: Map<K, string[]>,
	key: NoInfer<K>,
	id: string,
): void {
	const ids = collection.get(key)!;
	ids.splice(ids.indexOf(id), 1);
	if (ids.length === 0) collection.delete(key); // Clean up if no connections left
}

/** Arms the timer that closes the socket when it reaches its maximum age. */
function startTimerToExpireSocket(ws: CustomWebSocket): void {
	ws.metadata.clearafter = setTimeout(
		() => ws.close(1000, socketutil.CLOSURE_REASONS.CONNECTION_EXPIRED),
		MAX_WEBSOCKET_AGE_MS,
	); // We pass in an arrow function so it doesn't lose scope of ws.
}

// Terminating all sockets of criteria -----------------------------------------

/** Closes every socket connected from the given IP address. */
function terminateAllOfIP(IP: string): void {
	forEachSocketInList(connectedIPs.get(IP), (ws) =>
		ws.close(1009, socketutil.CLOSURE_REASONS.TOO_MANY_REQUESTS),
	);
}

/** Closes every socket a session's given tab has open. */
function closeSocketsOfTab(
	jwt: string,
	tabId: string,
	closureCode: number,
	closureReason: ClosureReason,
): void {
	forEachSocketInList(connectedSessions.get(jwt), (ws) => {
		if (ws.metadata.tabId === tabId) ws.close(closureCode, closureReason);
	});
}

/** Closes all sockets a session has open, except those of the given tab, if provided. */
function closeOtherTabsOfSession(
	jwt: string,
	tabId: string | undefined,
	closureCode: number,
	closureReason: ClosureReason,
): void {
	forEachSocketInList(connectedSessions.get(jwt), (ws) => {
		if (ws.metadata.tabId !== tabId) ws.close(closureCode, closureReason);
	});
}

/** Closes all sockets associated with a given user ID. */
function closeAllOfMember(
	user_id: number,
	closureCode: number,
	closureReason: ClosureReason,
): void {
	forEachSocketInList(connectedMembers.get(user_id), (ws) =>
		ws.close(closureCode, closureReason),
	);
}

/** Visits every live socket in the ID list. `slice()` copies it first, as closing mutates the list. */
function forEachSocketInList(
	socketIDs: string[] | undefined,
	callback: (ws: CustomWebSocket) => void,
): void {
	socketIDs?.slice().forEach((socketID) => {
		const ws = websocketConnections[socketID];
		if (ws) callback(ws);
	});
}

// Limiting the socket count per user ------------------------------------------

/** Returns true if the given IP has the maximum number of websockets opened. */
function doesClientHaveMaxCount(IP: string): boolean {
	return (connectedIPs.get(IP)?.length ?? 0) >= MAX_SOCKETS_ALLOWED_PER_IP;
}

/** Returns true if the given session has the maximum number of websockets opened. */
function doesSessionHaveMaxCount(jwt: string): boolean {
	return (connectedSessions.get(jwt)?.length ?? 0) >= MAX_SOCKETS_ALLOWED_PER_SESSION;
}

// Miscellaneous ---------------------------------------------------------------

/** Generates a unique socket ID. */
function generateUniqueID(): string {
	return uuid.genUniqueID(requestContext.ID_LENGTH, websocketConnections); // Matches request IDs' length
}

// Exports ---------------------------------------------------------------------

export default {
	// Adding / Removing
	add,
	remove,
	// Terminating all sockets of criteria
	terminateAllOfIP,
	closeSocketsOfTab,
	closeOtherTabsOfSession,
	closeAllOfMember,
	// Limiting the socket count
	doesClientHaveMaxCount,
	doesSessionHaveMaxCount,
	// Miscellaneous
	generateUniqueID,
};
