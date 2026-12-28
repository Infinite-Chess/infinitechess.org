// src/shared/chess/logic/positionlegality.unit.test.ts

/**
 * Catches an illegal position being accepted, which breaks the game built from it,
 * and a legal one being refused.
 */

import type { VariantOptions } from './gamefile.js';

import { describe, it, expect } from 'vitest';

import checkmate from './checkmate.js';
import icnimport from './icn/icnimport.js';
import gamelimits from '../util/gamelimits.js';
import icnconverter from './icn/icnconverter.js';
import { PositionErrorCode, validatePosition } from './positionlegality.js';

/** Parses an ICN into what {@link validatePosition} judges. */
function parse(icn: string): VariantOptions {
	return icnimport.variantOptionsFromLongFormat(icnconverter.ShortToLong_Format(icn));
}

/** The kings of a legal 4-player position. */
const FOUR_KINGS = '3k1,1|4k20,20|5k1,20|6k20,1';

describe('validatePosition', () => {
	// prettier-ignore
	it.each<[string, PositionErrorCode, string]>([
		// Turn order
		['only white having turns', 'incomplete_turn_order', 'w:w K1,1|k9,9|Q3,2'],
		['only black having turns', 'incomplete_turn_order', 'b:b K1,1|k9,9|Q3,2'],
		// Piece ownership
		['a colored piece in a 2-player game', 'mixed_player_modes', 'w K1,1|k9,9|3q3,4'],
		['an obstacle owned by white', 'invalid_player_id', 'w K5,1|R1,1|Q4,1|P2,2|k5,8|r8,8|q4,8|p7,7|1ob8,4'],
		['a void owned by black', 'invalid_player_id', 'w K1,1|k9,9|2vo8,4'],
		['a neutral knight', 'gargoyles_not_allowed', 'w K1,1|k9,9|0n3,4'],
		// World border
		['a piece one square outside the border', 'piece_outside_world_border', 'w 1,8,1,8 K1,1|k8,8|Q9,3'],
		['a void outside the border', 'piece_outside_world_border', 'w 1,8,1,8 K1,1|k8,8|vo3,0'],
		// Win conditions
		['checkmate against royal capture', 'mixed_royal_win_conditions', 'w (checkmate|royalcapture) K1,1|k9,9|Q3,2'],
		['royal capture against all royals captured', 'mixed_royal_win_conditions', 'w (royalcapture|allroyalscaptured) K1,1|k9,9|Q3,2'],
		['one player having two royal win conditions', 'mixed_royal_win_conditions', 'w (checkmate,allroyalscaptured|koth) K1,1|k9,9|Q3,2'],
		// Checkmate
		['checkmate with two turns in a row', 'consecutive_turns_with_checkmate', 'w:w:b:b K1,1|k9,9|Q3,2'],
		['checkmate with two turns in a row across cycles', 'consecutive_turns_with_checkmate', 'w:b:w K1,1|k9,9|Q3,2'],
		['two turns in a row when only one player wins by checkmate', 'consecutive_turns_with_checkmate', 'w:w:b:b (checkmate|allpiecescaptured) K1,1|k9,9|Q3,2'],
		// Promotion
		['promoting to a pawn', 'invalid_promotion_piece', 'w (8|1;q,p) K1,1|k9,9|P3,2'],
		['promoting to a royal', 'invalid_promotion_piece', 'w (8|1;q,rc) K1,1|k9,9|P3,2'],
		['promoting to a void', 'invalid_promotion_piece', 'w (8|1;q,vo) K1,1|k9,9|P3,2'],
		// En passant
		['nothing to capture en passant', 'invalid_en_passant', 'w 5,6 K5,1|Q4,1|k5,8|q4,8|P4,5'],
		['a king to capture en passant', 'invalid_en_passant', 'w 5,7 K5,1|Q1,1|k5,6|q1,9|p8,8|P4,6'],
		['a piece on the en passant square', 'invalid_en_passant', 'w 5,6 K5,1|Q4,1|k5,8|q4,8|P4,5|N5,6|p5,5'],
		['a void on the en passant square', 'invalid_en_passant', 'w 5,6 K5,1|k9,9|P4,5|vo5,6|p5,5'],
		['a pawn on the wrong side of the en passant square', 'invalid_en_passant', 'w 5,6 K5,1|k9,9|P4,5|p5,7'],
		['the capturer owning the en passant pawn', 'invalid_en_passant', 'w 5,6 K5,1|k9,9|P4,5|P5,5'],
		['an obstacle to capture en passant', 'invalid_en_passant', 'w 5,6 K5,1|k9,9|P4,5|ob5,5'],
		['an en passant square outside the border', 'invalid_en_passant', 'w 5,6 1,8,1,5 K5,1|Q4,1|k8,5|q8,3|P4,5|p5,5'],
		['a promoted en passant pawn in a game without promotion', 'invalid_en_passant', 'w 5,6 K5,1|k9,9|P4,5|q5,5'],
		['a promoted en passant pawn off its promotion rank', 'invalid_en_passant', 'w 5,6 (5|1) K5,1|k9,9|P4,5|q5,5'],
		['a promoted en passant pawn of a type not offered', 'invalid_en_passant', 'w 5,6 (8|5) K5,1|k9,9|P4,5|am5,5'],
	])('refuses %s', (_name, code, icn) => {
		expect(validatePosition(parse(icn), icn)).toBe(code);
	});

	it.each<[string, string]>([
		['a neutral void and obstacle', 'w K1,1|k9,9|vo3,4|ob4,4'],
		['pieces on the edge of the border', 'w 1,8,1,8 K1,1|k8,8|Q1,8'],
		['a far piece past an open side of the border', 'w _,8,1,8 K-5000,1|k8,8|Q3,4'],
		['two turns in a row without checkmate', 'w:w:b:b royalcapture K1,1|k9,9|Q3,2'],
		['checkmate against all pieces captured', 'w (checkmate|allpiecescaptured) K1,1|k9,9|Q3,2'],
		['royal capture alongside king of the hill', 'w royalcapture,koth K1,1|k9,9|Q3,2'],
		['promoting to a fairy piece', 'w (8|1;q,am) K1,1|k9,9|P3,2'],
		['white capturing en passant', 'w 5,6 K5,1|k9,9|P4,5|p5,5'],
		['black capturing en passant', 'b 5,3 K9,1|k5,8|p4,4|P5,4'],
		['an en passant square on the edge of the border', 'w 5,6 1,8,1,6 K5,1|k8,6|P4,5|p5,5'],
		[
			'en passant after the second of two turns',
			'w:w:b:b 5,6 royalcapture K5,1|k9,9|P4,5|p5,5',
		],
		['an en passant pawn that promoted', 'w 5,6 (8|5) K5,1|k9,9|P4,5|q5,5'],
	])('accepts %s', (_name, icn) => {
		expect(validatePosition(parse(icn), icn)).toBeNull();
	});

	it.each([
		['royal capture', `r:bu:y:g royalcapture ${FOUR_KINGS}`],
		['checkmate', `r:bu:y:g ${FOUR_KINGS}`],
		['white and black too', 'w:b:r royalcapture K1,1|k9,9|3k5,5'],
	])('refuses 4-player games with %s, as they are not supported yet', (_name, icn) => {
		expect(validatePosition(parse(icn), icn)).toBe('four_player_unsupported');
	});

	// Unskip once 4-player games are supported, and delete the test above.
	describe.skip('4-player games', () => {
		// prettier-ignore
		it.each<[string, PositionErrorCode, string]>([
			['a colored player among white and black', 'mixed_player_modes', 'w:b:r royalcapture K1,1|k9,9|3k5,5'],
			['black among colored players', 'mixed_player_modes', 'b:r royalcapture K1,1|k9,9'],
			['a 4-player game missing a player', 'incomplete_turn_order', 'r:bu:y royalcapture 3k1,1|4k20,20|5k1,20'],
			['a white piece in a 4-player game', 'mixed_player_modes', `r:bu:y:g royalcapture ${FOUR_KINGS}|Q5,5`],
			['an obstacle owned by red in a 4-player game', 'invalid_player_id', `r:bu:y:g royalcapture ${FOUR_KINGS}|3ob8,4`],
			['checkmate with 4 players', 'four_player_checkmate', `r:bu:y:g ${FOUR_KINGS}`],
		])('refuses %s', (_name, code, icn) => {
			expect(validatePosition(parse(icn), icn)).toBe(code);
		});

		it('accepts a neutral knight', () => {
			const icn = `r:bu:y:g royalcapture ${FOUR_KINGS}|0n5,5`;
			expect(validatePosition(parse(icn), icn)).toBeNull();
		});
	});

	it('accepts a 4D en passant, whose pawn is further from the square', () => {
		const options = parse('w K5,1|k9,9|P4,5|p5,5');
		options.state_global.enpassant = { square: [5n, 10n], pawn: [5n, 5n] };
		expect(validatePosition(options, undefined)).toBeNull();
	});

	it('refuses more royals than checkmate allows, only under checkmate', () => {
		const kings = Array.from({ length: checkmate.MAX_ROYALS - 1 }, (_, i) => `K${i},1`);
		const atLimit = [...kings, 'rq9,9'].join('|');
		expect(validatePosition(parse(`w ${atLimit}`), undefined)).toBeNull();
		expect(validatePosition(parse(`w ${atLimit}|rc9,8`), undefined)).toBe('too_many_royals_for_checkmate'); // prettier-ignore
		expect(validatePosition(parse(`w royalcapture ${atLimit}|rc9,8`), undefined)).toBeNull();
	});

	it('refuses an ICN over the length limit, only when given one', () => {
		const options = parse('w K1,1|k9,9|Q3,2');
		const atLimit = ' '.repeat(gamelimits.MAX_SERVER_VALIDATABLE_POSITION_LENGTH);
		expect(validatePosition(options, atLimit)).toBeNull();
		expect(validatePosition(options, atLimit + ' ')).toBe('position_too_large');
		expect(validatePosition(options, undefined)).toBeNull();
	});
});
