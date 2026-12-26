// src/shared/chess/logic/icn/icnconverter.unit.test.ts

/**
 * Catches a malformed ICN being read as a game, and a turn order lost in a round trip.
 */

import { describe, it, expect } from 'vitest';

import icnconverter from './icnconverter.js';

describe('icnconverter', () => {
	it.each<[string, string]>([
		['an empty ICN', ' '],
		['neutral having a turn', 'w:n:b K5,1|R1,1|Q4,1|P2,2|k5,8|r8,8|q4,8|p7,7|ob10,4'],
		['an unknown player code', 'w:x K1,1|k9,9'],
		['an unknown piece', 'w K1,1|k9,9|zz3,3'],
		['an unknown piece of a numbered player', 'w K1,1|k9,9|3zz3,3'],
		['a position missing its last piece', 'w K1,1|k9,9|'],
		['a move rule already exceeded', 'w 101/100 K1,1|k9,9'],
		['promotion ranks for too many players', 'w (8|1|1) K1,1|k9,9'],
		['win conditions for too many players', 'w (checkmate|koth|koth) K1,1|k9,9'],
		['an unknown promotion piece', 'w (8|1;zz) K1,1|k9,9'],
		['fields out of order', 'w royalcapture 0/100 K1,1|k9,9'],
		['trailing text', 'w K1,1|k9,9 junk'],
	])('refuses %s', (_name, icn) => {
		expect(() => icnconverter.ShortToLong_Format(icn)).toThrow();
	});

	it.each(['w', 'b', 'w:w:b:b', 'r:bu:y:g'])('round-trips the turn order %s', (turnOrder) => {
		const icn = `${turnOrder} 1 royalcapture K1,1|k9,9`;
		const longformat = icnconverter.ShortToLong_Format(icn);
		expect(icnconverter.LongToShort_Format(longformat, icnconverter.COMPACT_FORMAT_OPTIONS)).toBe(icn); // prettier-ignore
	});
});
