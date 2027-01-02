// src/client/scripts/board/variantselector/positionjudge.unit.test.ts

/**
 * Catches a pasted ICN being judged wrongly, or it or a saved position with more work than needed.
 * Pastes run to millions of pieces, so the work is counted, as time would vary by machine and load.
 */

import type { PositionErrorCode } from '../../../../shared/chess/logic/positionlegality.js';

import { describe, it, expect, vi, afterEach } from 'vitest';

import jsutil from '../../../../shared/util/jsutil.js';
import gamefile from '../../../../shared/chess/logic/gamefile.js';
import checkmate from '../../../../shared/chess/logic/checkmate.js';
import icnimport from '../../../../shared/chess/logic/icn/icnimport.js';
import icnconverter from '../../../../shared/chess/logic/icn/icnconverter.js';
import gameformulator from '../../../../shared/chess/game/gameformulator.js';

import positionjudge from './positionjudge.js';

// Constants -------------------------------------------------------------------

const ANALYSIS = { seek: false, engine: false, modifiers: [], timestamp: 0 };
const SEEK = { ...ANALYSIS, seek: true };

/** 9 pieces, none of which the moves capture. */
const POSITION = 'K5,1|R1,1|Q4,1|P2,2|P3,2|k5,8|r8,8|q4,8|p7,7';
const MOVES = '2,2>2,3|7,7>7,6';

const PIECE_COUNT = POSITION.split('|').length;
/**
 * The position the work is counted on. Every piece holds its special right, so that copies of the
 * rights count too. Royal capture, as every position too large for checkmate is played under it.
 */
const COUNTED = `w royalcapture ${POSITION.replaceAll('|', '+|')}+`;

/** One more royal than checkmate allows. */
const TOO_MANY_ROYALS = [...Array.from({ length: checkmate.MAX_ROYALS }, (_, i) => `K${i * 3},1`), 'k0,19', 'R40,4', 'r40,30'].join('|'); // prettier-ignore

// Helpers ---------------------------------------------------------------------

/** Judges an ICN as the variant selector does. */
async function judge(
	icn: string,
	context = ANALYSIS,
): Promise<ReturnType<typeof positionjudge.ofIcn>> {
	const longFormat = icnconverter.ShortToLong_Format(icn);
	const options = await gameformulator.constructionOptionsFromLongFormat(longFormat, 0, {});
	return positionjudge.ofIcn(options, longFormat.presetAnnotes, context);
}

/** Whether the value is, or directly holds, a collection with an entry for every piece. */
function holdsPieces(value: unknown): boolean {
	const isPieces = (v: unknown): boolean =>
		(v instanceof Map || v instanceof Set) && v.size === PIECE_COUNT;
	return (
		isPieces(value) ||
		(value instanceof Object && Object.values(value).some((v) => isPieces(v)))
	);
}

/** Counts the games the work builds, and the times it goes through, or slowly copies, every piece. */
async function measure(
	work: () => unknown,
): Promise<{ builds: number; passes: number; slowCopies: number }> {
	const build = vi.spyOn(gamefile, 'initGameFile');
	const deepCopy = vi.spyOn(jsutil, 'deepCopyObject');
	let passes = 0;
	const restores: (() => void)[] = [];
	for (const prototype of [Map.prototype, Set.prototype]) {
		for (const walk of [Symbol.iterator, 'entries', 'keys', 'values', 'forEach']) {
			const original: (...args: unknown[]) => unknown = Reflect.get(prototype, walk);
			Reflect.set(prototype, walk, function (this: { size: number }, ...args: unknown[]) {
				if (this.size === PIECE_COUNT) passes++;
				return Reflect.apply(original, this, args);
			});
			restores.push(() => Reflect.set(prototype, walk, original));
		}
	}
	try {
		await work();
	} finally {
		for (const restore of restores) restore();
	}
	const slowCopies = deepCopy.mock.calls.filter(([value]) => holdsPieces(value)).length;
	return { builds: build.mock.calls.length, passes, slowCopies };
}

// Tests -----------------------------------------------------------------------

afterEach(() => vi.restoreAllMocks());

// A number going up here makes huge positions slower to load. Raise it only for work that can't be
// avoided. Building goes through the pieces twice, to read them and to sort them into lines, and
// both it and flattening the moves copy the special rights.
describe('work done', () => {
	it.each([
		['a build and a check without moves', COUNTED, 4],
		['a build, a copy, and a check of both ends with moves', `${COUNTED} ${MOVES}`, 7],
	])('judging an ICN is only %s', async (_name, icn, passes) => {
		expect(await measure(() => judge(icn))).toEqual({ builds: 1, passes, slowCopies: 0 });
	});

	it('judging a saved position is only a build and a check', async () => {
		const options = icnimport.variantOptionsFromLongFormat(icnconverter.ShortToLong_Format(COUNTED)); // prettier-ignore
		const work = await measure(() => positionjudge.ofSave(options, ANALYSIS));
		expect(work).toEqual({ builds: 1, passes: 4, slowCopies: 0 });
	});
});

describe('ofIcn', () => {
	it.each<[string, PositionErrorCode, string]>([
		['too many royals', 'too_many_royals_for_checkmate', `w ${TOO_MANY_ROYALS}`],
		['two turns in a row', 'consecutive_turns_with_checkmate', `w:w:b:b ${POSITION}`],
		[
			'two turns in a row, with moves',
			'consecutive_turns_with_checkmate',
			`w:w:b:b ${POSITION} 2,2>2,3`,
		],
	])(
		'refuses checkmate with %s, instead of swapping it for royal capture',
		async (_name, code, icn) => {
			const rejection = { kind: 'position', code };
			expect((await judge(icn)).rejection).toEqual(rejection);
			expect((await judge(icn, SEEK)).rejection).toEqual(rejection);
		},
	);

	it('refuses a bad starting position its moves hide', async () => {
		const icn = 'w 5,6 K1,1|k9,9|P4,5|N5,6|p5,5|p4,8 1,1>2,1';
		expect((await judge(icn)).rejection).toEqual({
			kind: 'position',
			code: 'invalid_en_passant',
		});
	});

	it("says why a position that can't be built is refused", async () => {
		const fourPlayers = await judge('r:bu:y:g 3k1,1|4k20,20|5k1,20|6k20,1');
		expect(fourPlayers).toMatchObject({
			built: false,
			rejection: { code: 'four_player_unsupported' },
		});
		const badMove = await judge(`w ${POSITION} 50,50>51,51`);
		expect(badMove).toMatchObject({ built: false, rejection: { code: 'moves_invalid' } });
	});

	it('keeps the game of a refused position, for its preview', async () => {
		expect(await judge(`w ${TOO_MANY_ROYALS}`)).toMatchObject({
			built: true,
			gamefile: expect.anything(),
		});
	});

	it.each([
		['without moves', `w ${POSITION}`, `w 1 ${POSITION}`],
		['with moves', `w ${POSITION} 2,2>2,3`, `b 1 ${POSITION.replace('P2,2', 'P2,3')}`],
	])('sends a seek the position its game starts from, %s', async (_name, icn, sent) => {
		const judgement = await judge(icn, SEEK);
		if (!judgement.built) throw Error("The position couldn't be built.");
		expect(judgement.rejection).toBeNull();
		expect(judgement.seekIcn!.split(/[ |]/).sort()).toEqual(sent.split(/[ |]/).sort());
	});
});
