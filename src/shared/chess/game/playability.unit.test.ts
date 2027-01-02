// src/shared/chess/game/playability.unit.test.ts

/**
 * Catches a game being started from a position it can't be played from,
 * and analysis refusing a finished game.
 */

import type { DatedVariant, GameFile } from '../logic/gamefile.js';

import { describe, it, expect } from 'vitest';

import icnimport from '../logic/icn/icnimport.js';
import playability from './playability.js';
import variantcache from '../variants/variantcache.js';
import icnconverter from '../logic/icn/icnconverter.js';
import gameformulator from './gameformulator.js';

const SEEK = { seek: true, engine: false };
const ANALYSIS = { seek: false, engine: false };

/** A position with nothing wrong with it, whoever is to move. */
const NORMAL = 'K5,1|R1,1|Q4,1|P2,2|k5,8|r8,8|q4,8|p7,7';

/** Builds the board of an ICN's position, as the given variant if any. */
function build(icn: string, variant?: DatedVariant): GameFile {
	const longFormat = icnconverter.ShortToLong_Format(icn);
	return gameformulator.constructGameFromPosition(
		icnimport.variantOptionsFromLongFormat(longFormat),
		0,
		variant,
	);
}

describe('getRejection', () => {
	it.each([
		['white to move', 'w K1,1|R9,1|Q5,1|k5,8|r9,8'],
		['black to move', 'b K5,1|R9,1|k1,8|r9,8|q5,8'],
		[
			'only white winning by checkmate',
			'w (checkmate|allpiecescaptured) K1,1|R9,1|Q5,1|k5,8|r9,8',
		],
	])('refuses a capturable king everywhere, %s', (_name, icn) => {
		const gamefile = build(icn);
		const rejection = { kind: 'position', code: 'king_capture_possible' };
		expect(playability.getRejection(gamefile, SEEK)).toEqual(rejection);
		expect(playability.getRejection(gamefile, ANALYSIS)).toEqual(rejection);
	});

	it.each([
		['checkmate', 'b 1,8,1,8 k1,1|Q1,3|R2,8|K8,8'],
		['stalemate', 'b 1,8,1,8 k1,1|Q2,3|K8,8|P5,5'],
		['insuffmat', 'w K1,1|k9,9|N5,5'],
		['moverule', `w 100/100 ${NORMAL}`],
		['koth', 'w koth K5,1|R1,1|P2,2|k5,4|r8,8|p7,7'],
	])('refuses a game already over by %s, except in analysis', (condition, icn) => {
		const gamefile = build(icn);
		expect(gamefile.gameConclusion?.condition).toBe(condition);
		expect(playability.getRejection(gamefile, SEEK)).toEqual({ kind: 'position', code: 'game_over' }); // prettier-ignore
		expect(playability.getRejection(gamefile, ANALYSIS)).toBeNull();
	});

	it('refuses a player without pieces, except in analysis', () => {
		const gamefile = build('w allpiecescaptured K1,1|Q3,2');
		expect(playability.getRejection(gamefile, SEEK)).toEqual({ kind: 'position', code: 'player_missing_pieces' }); // prettier-ignore
		expect(playability.getRejection(gamefile, ANALYSIS)).toBeNull();
	});

	it('refuses starting a game from a 4D variant', async () => {
		// Loading a real variant is most of this file's run time, but a fake wouldn't prove real ones are recognized.
		await variantcache.ensureVariantLoaded('4x4x4x4_Chess');
		const gamefile = build(`w ${NORMAL}`, { code: '4x4x4x4_Chess', dateTimestamp: 0 });
		expect(playability.getRejection(gamefile, SEEK)).toEqual({ kind: 'position', code: 'no_4d_movement' }); // prettier-ignore
		expect(playability.getRejection(gamefile, ANALYSIS)).toBeNull();
	});

	it.each([
		['a normal position', `w ${NORMAL}`],
		['a move rule one ply from its limit', `w 99/100 ${NORMAL}`],
		['the player to move being in check', `w ${NORMAL}|b7,3`],
		['a capturable king without checkmate', `b royalcapture ${NORMAL}|b7,3`],
		['a player without a king', 'w K5,1|R1,1|Q4,1|P2,2|r8,8|q4,8|p7,7'],
	])('accepts %s', (_name, icn) => {
		expect(playability.getRejection(build(icn), SEEK)).toBeNull();
	});
});
