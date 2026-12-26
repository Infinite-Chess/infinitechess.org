// src/server/game/seeksmanager/createSeek.int.test.ts

/**
 * Catches a hand-crafted message starting a game from a position the server should refuse, and a
 * fair one being refused, checking what the sender is told.
 */

import type { GameModifier } from '../../../shared/chess/util/modutil.js';
import type { CustomWebSocket } from '../../socket/socketTypes.js';
import type { PositionRejection } from '../../../shared/chess/game/playability.js';

import { WebSocket } from 'ws';
import { describe, it, expect, beforeAll, vi } from 'vitest';

import gamelimits from '../../../shared/chess/util/gamelimits.js';
import playability from '../../../shared/chess/game/playability.js';
import icnconverter from '../../../shared/chess/logic/icn/icnconverter.js';
import variantcache from '../../../shared/chess/variants/variantcache.js';

import manifest from '../../config/manifest.js';
import createSeek from './createSeek.js';
import activeSeeks from './activeSeeks.js';
import databaseInit from '../../database/databaseInit.js';
import activePlayers from '../gamemanager/activePlayers.js';
import reqTranslations from '../../config/reqTranslations.js';
import createEngineGame from './createEngineGame.js';
import translationLoader from '../../config/translationLoader.js';

// Constants -------------------------------------------------------------------

/** A position with nothing wrong with it. */
const NORMAL = 'K5,1|R1,1|Q4,1|P2,2|k5,8|r8,8|q4,8|p7,7';
/** A border the engine can play inside. */
const BORDER = '-100,100,-100,100';
/** White's rook can capture the king from 22 squares away, unless a modifier stops it. */
const FAR_CAPTURE = 'w K5,1|R1,1|R5,30|P2,2|k5,8|r8,8|p7,7';
const SLIDE_LIMIT: GameModifier[] = [{ kind: 'slide-limit', value: 7 }];
/** The server's answer when a game may be played. */
const ACCEPTED = { accepted: true, toasts: [] };

// Helpers ---------------------------------------------------------------------

/** A guest's connection, and the toasts it's sent. */
function connect(id = 'guest'): { ws: CustomWebSocket; toasts: string[] } {
	const toasts: string[] = [];
	const metadata: CustomWebSocket['metadata'] = {
		subscriptions: {},
		cookies: {},
		userAgent: '',
		memberInfo: { signedIn: false, browser_id: id },
		id,
		tabId: id,
		IP: '',
		echoTimers: {},
	};
	const ws = {
		readyState: WebSocket.OPEN,
		terminate: () => {}, // Called as nothing here echoes.
		send: (data: string) => {
			const { contents } = JSON.parse(data);
			if (contents.action === 'toast') toasts.push(contents.value);
		},
		t: reqTranslations.build('en-US'),
		metadata,
	} as unknown as CustomWebSocket;
	return { ws, toasts };
}

/** Asks the server whether a game may be played from the ICN, returning its answer and what it said. */
function ask(
	icn: string,
	{ engine = false, modifiers }: { engine?: boolean; modifiers?: GameModifier[] } = {},
): { accepted: boolean; toasts: string[] } {
	const { ws, toasts } = connect();
	const accepted = createSeek.validateVariant(ws, { kind: 'custom', position: icn }, engine, modifiers); // prettier-ignore
	return { accepted, toasts };
}

/** The answer refusing a position for this reason. */
function refused(rejection: PositionRejection): ReturnType<typeof ask> {
	return { accepted: false, toasts: [playability.localizeRejection(connect().ws.t, rejection)] };
}

// Setup -----------------------------------------------------------------------

beforeAll(async () => {
	databaseInit.buildSchema();
	translationLoader.load();
	vi.spyOn(manifest, 'getEngineVersion').mockReturnValue('1'); // Engine games ask the build for it.
	for (const code of ['Classical', '5D_Chess'] as const)
		await variantcache.ensureVariantLoaded(code);
});

// Tests -----------------------------------------------------------------------

describe('validateVariant', () => {
	it.each([
		['unreadable text', 'invalid_icn', 'not an ICN'],
		['no position', 'icn_missing_position', 'w'],
		['no position, only its variant', 'icn_missing_position', '[Variant "Classical"] w'],
		['moves', 'icn_contains_moves', `w ${NORMAL} 2,2>2,3`],
		[
			'metadata every lobby viewer would be shown',
			'invalid_icn',
			`[Event "Visit my site"] w ${NORMAL}`,
		],
		["a variant that doesn't exist", 'invalid_icn', `[Variant "Made Up"] w ${NORMAL}`],
		['a 4D variant', 'no_4d_movement', `[Variant "5D Chess"] w ${NORMAL}`],
		['an illegal position', 'invalid_player_id', `w ${NORMAL}|1ob8,4`],
		["a position that can't be played from", 'game_over', 'w K1,1|k9,9'],
	] as const)('refuses an ICN with %s', (_name, code, icn) => {
		expect(ask(icn)).toEqual(refused({ kind: 'position', code }));
	});

	it('refuses an ICN over the length limit, without reading it', () => {
		const atLimit = `w ${NORMAL}`.padEnd(gamelimits.MAX_SERVER_VALIDATABLE_POSITION_LENGTH);
		expect(ask(atLimit)).toEqual(ACCEPTED);
		const read = vi.spyOn(icnconverter, 'ShortToLong_Format');
		const answer = ask(atLimit + ' ');
		const reads = read.mock.calls.length;
		read.mockRestore();
		expect(answer).toEqual(refused({ kind: 'position', code: 'position_too_large' }));
		expect(reads).toBe(0);
	});

	it('accepts a position naming the variant it came from', () => {
		const icn = `[Variant "Classical"] [UTCDate "2025.08.19"] [UTCTime "17:02:11"] w ${NORMAL}`;
		expect(ask(icn)).toEqual(ACCEPTED);
	});

	it('judges the position with its modifiers', () => {
		expect(ask(FAR_CAPTURE)).toEqual(
			refused({ kind: 'position', code: 'king_capture_possible' }),
		);
		expect(ask(FAR_CAPTURE, { modifiers: SLIDE_LIMIT })).toEqual(ACCEPTED);
	});

	it.each([
		['a piece the engine lacks', 'unsupported_piece', `w ${BORDER} ${NORMAL}|RQ20,-20`],
		['a win condition the engine lacks', 'unsupported_win_rule', `w ${BORDER} koth ${NORMAL}`],
		[
			'two turns in a row',
			'unsupported_turn_order',
			`w:w:b:b ${BORDER} royalcapture ${NORMAL}`,
		],
		['no world border', 'border_too_large', `w ${NORMAL}`],
		['a world border open on one side', 'border_too_large', `w _,100,-100,100 ${NORMAL}`],
		[
			'a world border past 64 bits',
			'border_too_large',
			`w ${-(2n ** 64n)},100,-100,100 ${NORMAL}`,
		],
	] as const)('refuses %s only against the engine', (_name, code, icn) => {
		expect(ask(icn, { engine: true })).toEqual(refused({ kind: 'engine', code }));
		expect(ask(icn)).toEqual(ACCEPTED);
	});

	it('accepts a normal position inside a border against the engine', () => {
		expect(ask(`w ${BORDER} ${NORMAL}`, { engine: true })).toEqual(ACCEPTED);
	});
});

describe('creating a seek', () => {
	const terms = { time: '-', color: null, mode: 'casual', private: false } as const;

	it('posts one only for an accepted position, judged with its modifiers', () => {
		const { ws, toasts } = connect('seeker');
		const variant = { kind: 'custom', position: FAR_CAPTURE } as const;
		createSeek.create(ws, { ...terms, variant });
		expect(toasts).toEqual(refused({ kind: 'position', code: 'king_capture_possible' }).toasts);
		expect(activeSeeks.getIDOfUser(ws.metadata.memberInfo)).toBeUndefined();

		toasts.length = 0;
		createSeek.create(ws, { ...terms, variant, modifiers: SLIDE_LIMIT });
		expect(toasts).toEqual([]);
		expect(activeSeeks.getIDOfUser(ws.metadata.memberInfo)).toBeDefined();
	});
});

describe('creating an engine game', () => {
	const terms = { time: '-', color: null, strengthLevel: 1 } as const;
	const variant = { kind: 'custom', position: `w ${BORDER} ${NORMAL}` } as const;

	it('starts one only for a position accepted against the engine', () => {
		const { ws, toasts } = connect('challenger');
		createEngineGame.create(ws, { ...terms, variant: { kind: 'custom', position: `${variant.position}|RQ20,-20` } }); // prettier-ignore
		expect(toasts).toEqual(refused({ kind: 'engine', code: 'unsupported_piece' }).toasts);
		expect(activePlayers.hasSocket(ws)).toBe(false);

		toasts.length = 0;
		createEngineGame.create(ws, { ...terms, variant });
		expect(toasts).toEqual([]);
		expect(activePlayers.hasSocket(ws)).toBe(true);
	});

	it.each([
		['a preset the engine lacks', { ...terms, variant: { kind: 'preset', code: '5D_Chess' } }],
		['a strength the engine lacks', { ...terms, variant, strengthLevel: 999 }],
	] as const)('starts none for %s', (name, message) => {
		const { ws } = connect(name);
		createEngineGame.create(ws, message);
		expect(activePlayers.hasSocket(ws)).toBe(false);
	});
});
