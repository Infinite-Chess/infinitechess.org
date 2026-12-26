// src/shared/chess/logic/icn/icnconverter.unit.test.ts

/**
 * Catches a malformed ICN being read as a game, and one changed by a round trip.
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
		['a piece of a nonexistent player', 'w K1,1|k9,9|7q3,4'],
		['a promotion to a nonexistent player', 'w K1,1|k9,9|P2,2 2,2>2,3=7Q'],
		['a position missing its last piece', 'w K1,1|k9,9|'],
		['a move rule past the safe integers', `w 0/${Number.MAX_SAFE_INTEGER + 1} K1,1|k9,9`],
		['a move counter past the safe integers', `w ${Number.MAX_SAFE_INTEGER + 1} K1,1|k9,9`],
		['a move rule already exceeded', 'w 101/100 K1,1|k9,9'],
		['promotion ranks for too many players', 'w (8|1|1) K1,1|k9,9'],
		['win conditions for too many players', 'w (checkmate|koth|koth) K1,1|k9,9'],
		['an unknown promotion piece', 'w (8|1;zz) K1,1|k9,9'],
		['fields out of order', 'w royalcapture 0/100 K1,1|k9,9'],
		['trailing text', 'w K1,1|k9,9 junk'],
	])('refuses %s', (_name, icn) => {
		expect(() => icnconverter.ShortToLong_Format(icn)).toThrow();
	});

	it('round-trips the largest move rule and move counter allowed', () => {
		const max = Number.MAX_SAFE_INTEGER;
		const icn = `w ${max}/${max} ${max} K1,1|k9,9`;
		const longformat = icnconverter.ShortToLong_Format(icn);
		expect(icnconverter.LongToShort_Format(longformat, icnconverter.COMPACT_FORMAT_OPTIONS)).toBe(icn); // prettier-ignore
	});

	it.each(['w', 'b', 'w:w:b:b', 'r:bu:y:g'])('round-trips the turn order %s', (turnOrder) => {
		const icn = `${turnOrder} 1 royalcapture K1,1|k9,9`;
		const longformat = icnconverter.ShortToLong_Format(icn);
		expect(icnconverter.LongToShort_Format(longformat, icnconverter.COMPACT_FORMAT_OPTIONS)).toBe(icn); // prettier-ignore
	});
});
