// src/server/game/gamemanager/activePlayers.ts

/**
 * This script keeps track of the ID's of games members and browsers are currently in,
 * and whether they've yet been told to navigate to them.
 *
 * The reverse index (user -> game id) of `activeGames.ts`, which owns the games
 * themselves. Holds no game state beyond the id: an entry exists to forbid the user
 * from joining a second game, and to point them back at the one they're in.
 */

import type { Player } from '../../../shared/chess/util/typeutil.js';
import type { AuthMemberInfo } from '../../types.js';
import type { CustomWebSocket } from '../../socket/socketTypes.js';

// Types -----------------------------------------------------------------------

/** What we track about a single user currently in an active game. */
interface ActiveGameEntry {
	/** The id of the game they are in. */
	gameID: number;
	/** The color they are playing as, so their lobby tabs can link to the game from their side. */
	role: Player;
	/**
	 * Whether they still have to be told to navigate to the game page. Armed at game creation
	 * for a player with no socket to push to (e.g. their seek was accepted while their connection
	 * was interrupted), and consumed by whichever comes first: their next lobby or challenge-page
	 * subscribe, or their arrival at the game page.
	 */
	awaitingNavigateNotice: boolean;
}

// State -----------------------------------------------------------------------

/** Each member's entry, by user_id. Removed the moment their game ends, before it's finalized. */
const membersInActiveGames = new Map<number, ActiveGameEntry>();
/** Each guest browser's entry, by browser-id. Removed at the same moment. */
const browsersInActiveGames = new Map<string, ActiveGameEntry>();

// Functions -------------------------------------------------------------------

/**
 * Adds the user to the list of users currently in an active game.
 * Players in this are not allowed to join a second game.
 * @param id - The id of the game they are in.
 * @param role - The color they are playing as.
 * @param awaitingNavigateNotice - Whether they still have to be told to navigate to the game.
 */
function add(
	user: AuthMemberInfo,
	id: number,
	role: Player,
	awaitingNavigateNotice: boolean,
): void {
	const entry: ActiveGameEntry = { gameID: id, role, awaitingNavigateNotice };
	if (user.signedIn) membersInActiveGames.set(user.user_id, entry);
	else browsersInActiveGames.set(user.browser_id, entry);
}

/** Removes the user from the list of users currently in an active game, allowing them to join a new one. */
function remove(user: AuthMemberInfo): void {
	if (user.signedIn) membersInActiveGames.delete(user.user_id);
	else browsersInActiveGames.delete(user.browser_id);
}

/**
 * Whether the player behind the socket is already in an active game, and so may not join a new one.
 * A member still may if it's their browser that's in one, as a guest.
 */
function hasSocket(ws: CustomWebSocket): boolean {
	return getEntry(ws.metadata.memberInfo) !== undefined;
}

/** Gets the active-game entry of a player, if they belong to one. */
function getEntry(player: AuthMemberInfo): ActiveGameEntry | undefined {
	if (player.signedIn) return getEntryOfUser(player.user_id);
	else return browsersInActiveGames.get(player.browser_id);
}

/** Gets the active-game entry of a signed-in member, for callers holding only their user_id. */
function getEntryOfUser(user_id: number): ActiveGameEntry | undefined {
	return membersInActiveGames.get(user_id);
}

/**
 * Reads and clears whether the player still has to be told to navigate to their active game.
 * Returns false if they're in no game, or already know about it.
 */
function consumeNavigateNotice(player: AuthMemberInfo): boolean {
	const entry = getEntry(player);
	if (entry === undefined || !entry.awaitingNavigateNotice) return false;
	entry.awaitingNavigateNotice = false;
	return true;
}

// Exports ---------------------------------------------------------------------

export default {
	add,
	remove,
	hasSocket,
	getEntry,
	getEntryOfUser,
	consumeNavigateNotice,
};
