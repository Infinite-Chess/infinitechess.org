// src/server/game/gamemanager/onOfferDraw.ts

/**
 * This script contains the routes for extending, accepting, and rejecting
 * draw offers in online games.
 */

import type { Player } from '../../../shared/chess/util/typeutil.js';
import type { ServerGame } from './serverGameTypes.js';

import moveutil from '../../../shared/chess/logic/moveutil.js';
import typeutil from '../../../shared/chess/util/typeutil.js';
import gamefileutility from '../../../shared/chess/logic/gamefileutility.js';

import chat from './chat.js';
import logEvents from '../../utility/logEvents.js';
import drawOffers from './drawOffers.js';
import gameSockets from './gameSockets.js';
import gameUtility from './gameUtility.js';
import gameLifecycle from './gameLifecycle.js';
import liveGameValues from './liveGameValues.js';

// Functions -------------------------------------------------------------------

/** Called when client wants to offer a draw. Sends confirmation to opponent. */
function offer(servergame: ServerGame, ourRole: Player): void {
	if (gameUtility.isEngineGame(servergame)) return;
	const match = servergame.match;

	if (gamefileutility.isGameOver(servergame)) return;
	if (drawOffers.isOpen(match)) return; // Both may offer at once.
	// Can be one move too early if their last offer crossed with their opponent's move.
	if (drawOffers.hasOfferedTooRecently(servergame, ourRole)) return;
	if (!moveutil.isGameResignable(servergame)) {
		logEvents.addAndPrint(
			`Player tried to offer a draw in game ${match.id} when it's not resignable yet! Ignoring..`,
			'hackLog',
		);
		return;
	}

	// Extend the draw offer!

	drawOffers.open(servergame, ourRole);
	liveGameValues.onDrawOfferExtended(servergame, ourRole);
	chat.appendNotice(servergame, ourRole, 'draw-offered');

	// Alert their opponent
	const opponentColor = typeutil.invertPlayer(ourRole);
	gameSockets.sendToColor(match, opponentColor, 'game', 'drawoffer', undefined);
}

/** Called when client accepts a draw. Ends the game. */
function accept(servergame: ServerGame, ourRole: Player): void {
	if (gamefileutility.isGameOver(servergame)) return;
	if (!drawOffers.isExtendedBy(servergame.match, typeutil.invertPlayer(ourRole))) {
		logEvents.addAndPrint(
			`Player tried to accept a draw in game ${servergame.match.id} their opponent hasn't offered! Ignoring..`,
			'hackLog',
		);
		return;
	}

	// Accept draw offer!

	drawOffers.close(servergame.match);
	chat.appendNotice(servergame, ourRole, 'draw-accepted');
	gameLifecycle.conclude(servergame, { victor: null, condition: 'agreement' });
}

/** Called when client declines a draw. The notice is what tells the offerer. */
function decline(servergame: ServerGame, ourRole: Player): void {
	const opponentColor = typeutil.invertPlayer(ourRole);

	// Since this method is run every time a move is submitted, we have to early exit
	// if their opponent doesn't have an open draw offer.
	if (!drawOffers.isExtendedBy(servergame.match, opponentColor)) return;

	// Decline the draw!

	drawOffers.close(servergame.match);
	chat.appendNotice(servergame, ourRole, 'draw-declined');
	liveGameValues.onDrawOfferDeclined(servergame);
}

// Exports ---------------------------------------------------------------------

export default {
	offer,
	accept,
	decline,
};
