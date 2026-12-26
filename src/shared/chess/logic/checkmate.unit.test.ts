// src/shared/chess/logic/checkmate.unit.test.ts

/**
 * Catches a game going on for a player with no legal move, or ending for one who has some.
 */

import { describe, it, expect } from 'vitest';

import gamefile from './gamefile.js';
import icnimport from './icn/icnimport.js';
import icnconverter from './icn/icnconverter.js';

/** A king with no square to go to, open to check only along its row. */
const CAGED_KING = '1,30,1,8 k1,1|vo1,2|vo2,2';

describe('detect', () => {
	it.each([
		['stalemate', 'its king and pawns are stuck', '1,8,1,8 k1,1|Q2,3|K8,8|p6,1|p8,3|P8,2'],
		[
			'stalemate',
			'its huygen can only slide 1 square',
			'1,8,1,8 k1,1|Q2,3|K8,8|hu8,1|p6,1|p8,3|P8,2',
		],
		[
			'stalemate',
			'its huygen can only slide 1 square each way',
			'1,8,1,8 k1,1|Q2,3|K8,8|hu5,1|p3,1|p7,1|vo5,3|vo5,4',
		],
		[
			'checkmate',
			'its huygen can only slide 1 square',
			'1,8,1,8 k1,1|Q1,3|R2,8|K6,8|hu8,1|p6,1|p8,3|P8,2',
		],
		[
			'checkmate',
			"its huygen can't land between its king and the attacker",
			`${CAGED_KING}|R5,1|K5,8|hu30,1`,
		],
		[
			undefined,
			'its huygen can land between its king and the attacker',
			`${CAGED_KING}|R5,1|K5,8|hu21,1`,
		],
		[
			undefined,
			'its huygen can slide 2 squares',
			'1,8,1,8 k1,1|Q2,3|K8,8|hu8,1|p5,1|p8,3|P8,2',
		],
		[
			undefined,
			'its huygen can capture 2 squares away',
			'1,8,1,8 k1,1|Q2,3|K8,8|hu8,1|R6,1|p8,3|P8,2',
		],
		[
			undefined,
			'its rook can only slide 1 square',
			'1,8,1,8 k1,1|Q2,3|K8,8|r8,1|p6,1|p8,3|P8,2',
		],
	])('concludes %s when %s', (condition, _name, position) => {
		const longFormat = icnconverter.ShortToLong_Format(`b ${position}`);
		const variantOptions = icnimport.variantOptionsFromLongFormat(longFormat);
		const { gameConclusion } = gamefile.initGameFile('-', 0, undefined, { variantOptions });
		expect(gameConclusion?.condition).toBe(condition);
	});
});
