// src/shared/chess/logic/checkmate.unit.test.ts

/**
 * Catches a game going on for a player with no legal move, or ending for one who has some.
 */

import type { SlideLimitValue } from '../util/modutil.js';

import { describe, it, expect } from 'vitest';

import gamefile from './gamefile.js';
import icnimport from './icn/icnimport.js';
import icnconverter from './icn/icnconverter.js';

/** A king with no square to go to, open to check only along its row. */
const CAGED_KING = '1,30,1,8 k1,1|vo1,2|vo2,2';

/** A royal queen open only straight away from the queen attacking her, endlessly, as there's no border. */
const FLEEING_QUEEN = 'rq2,2|Q3,1|Q4,2|K5,1|vo1,1|vo1,2|vo2,1|vo2,3|vo3,2|vo3,3';

describe('detect', () => {
	it.each<[string | undefined, string, string, SlideLimitValue?]>([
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
		['checkmate', "its royal queen can only flee along her attacker's line", FLEEING_QUEEN],
		[
			undefined,
			"its royal queen can flee along her attacker's line, past its Slide Limit",
			FLEEING_QUEEN,
			1,
		],
	])('concludes %s when %s', (condition, _name, position, slideLimit) => {
		const longFormat = icnconverter.ShortToLong_Format(`b ${position}`);
		const variantOptions = icnimport.variantOptionsFromLongFormat(longFormat);
		const modifiers = slideLimit && [{ kind: 'slide-limit' as const, value: slideLimit }];
		const { gameConclusion } = gamefile.initGameFile('-', 0, undefined, { variantOptions, modifiers }); // prettier-ignore
		expect(gameConclusion?.condition).toBe(condition);
	});
});
