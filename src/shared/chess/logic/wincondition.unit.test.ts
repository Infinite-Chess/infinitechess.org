// src/shared/chess/logic/wincondition.unit.test.ts

/**
 * Catches a win being missed, found late, credited to the wrong win condition, or lost to a draw
 * reached by the same move, whether or not the player who made that move also moves next.
 */

import type { GameConclusion } from '../util/typeschemas.js';

import { describe, it, expect } from 'vitest';

import gamefile from './gamefile.js';
import icnimport from './icn/icnimport.js';
import icnconverter from './icn/icnconverter.js';
import { players as p } from '../util/typeutil.js';

/** White's rook can take black's only royal, on 5,5. */
const LONE_ROYAL = 'K1,1|R5,1|k5,5|p8,8';
/** White's rook can take one of black's two royals, on 5,5. */
const TWO_ROYALS = 'K1,1|R5,1|k5,5|k8,8';
/** White's rook can take black's only piece, on 5,5. */
const LONE_PIECE = 'K1,1|R5,1|k5,5';
/** White's rook can take a pawn of black's, who has no royals, on 5,5. */
const NO_ROYALS = 'K1,1|R5,1|p5,5|p8,8';
/** White's king can reach the center, on 4,4. */
const NEAR_CENTER = 'K3,3|R8,1|k8,8|p1,7';

const TAKE = '5,1>5,5';
const REACH_CENTER = '3,3>4,4';

/** The conclusion of the game after the move is played from the position. */
function conclude(icn: string, move: string): GameConclusion | undefined {
	const longFormat = icnconverter.ShortToLong_Format(icn);
	const variantOptions = icnimport.variantOptionsFromLongFormat(longFormat);
	const moves = [{ token: move }];
	return gamefile.initGameFile('-', 0, undefined, { variantOptions, moves }).gameConclusion;
}

describe.each(['w', 'w:w:b:b'])('getGameConclusion, with turn order %s', (turnOrder) => {
	it.each([
		['royalcapture', 'royalcapture', LONE_ROYAL, TAKE],
		['royalcapture', '(royalcapture|allpiecescaptured)', LONE_ROYAL, TAKE],
		[undefined, '(allpiecescaptured|royalcapture)', LONE_ROYAL, TAKE],
		['allroyalscaptured', 'allroyalscaptured', LONE_ROYAL, TAKE],
		[undefined, 'allroyalscaptured', TWO_ROYALS, TAKE],
		[undefined, 'allroyalscaptured', NO_ROYALS, TAKE],
		['allpiecescaptured', 'allpiecescaptured', LONE_PIECE, TAKE],
		[undefined, 'allpiecescaptured', LONE_ROYAL, TAKE],
		['koth', 'koth', NEAR_CENTER, REACH_CENTER],
		['koth', '(koth|allpiecescaptured)', NEAR_CENTER, REACH_CENTER],
		[undefined, '(allpiecescaptured|koth)', NEAR_CENTER, REACH_CENTER],
		[undefined, 'koth', 'K3,3|R5,5|k8,8', '3,3>3,2'],
	])('concludes %s under %s, from %s after %s', (condition, winConditions, position, move) => {
		const gameConclusion = conclude(`${turnOrder} ${winConditions} ${position}`, move);
		expect(gameConclusion).toEqual(condition && { victor: p.WHITE, condition });
	});
});

describe('getGameConclusion, when a win and a draw are reached at once', () => {
	it.each([
		['checkmate', 'the move rule', 'w 99/100 1,8,1,8 K6,6|R1,1|k6,8', '1,1>1,8'],
		// The border is so far that insufficient material ignores it, but it still helps mate
		['checkmate', 'insufficient material', 'w -100000000,_,_,_ k-100000000,0|K-99999998,0|R5,9|n-100000000,9', '5,9>-100000000,9'], // prettier-ignore
		['koth', 'the move rule', `w 99/100 koth ${NEAR_CENTER}`, REACH_CENTER],
		['koth', 'stalemate', 'w 1,8,1,8 checkmate,koth K3,3|Q6,7|k8,8', REACH_CENTER],
	])('concludes %s over %s', (condition, _draw, icn, move) => {
		expect(conclude(icn, move)).toEqual({ victor: p.WHITE, condition });
	});
});
