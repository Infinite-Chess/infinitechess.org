// src/server/game/cheatdetection/gameReplay.ts

/**
 * Builds a stored game's board at its start position, so each position's board facts can be
 * read at the front of the game, where they are defined, as the game is played forward:
 * whether the side to move is in check, and whether a move captures or checks. Also writes each
 * position as the ICN the engine is handed, and says which plies each player moves at.
 */

import type { GameFile } from '../../../shared/chess/logic/gamefile.js';
import type { MoveParsed } from '../../../shared/chess/logic/icn/icnmoves.js';
import type { StoredGame } from './cheatDetectionTypes.js';
import type { VariantCode } from '../../../shared/chess/util/variantcodes.js';
import type { LongFormatIn, LongFormatOut } from '../../../shared/chess/logic/icn/icnconverter.js';
import type { GameConstructionOptions, StaticGameSetup } from '../../../shared/chess/game/gameformulator.js'; // prettier-ignore

import timeutil from '../../../shared/util/timeutil.js';
import movepiece from '../../../shared/chess/logic/movepiece.js';
import engineicn from '../../../shared/chess/logic/icn/engineicn.js';
import icnconverter from '../../../shared/chess/logic/icn/icnconverter.js';
import gameformulator from '../../../shared/chess/game/gameformulator.js';
import variantregistry from '../../../shared/chess/variants/variantregistry.js';

// Types -----------------------------------------------------------------------

/** A stored game, parsed, with a board standing at its start position. */
export interface GameAtStart {
	longformat: LongFormatOut;
	options: GameConstructionOptions;
	gamefile: GameFile;
}

// Functions -------------------------------------------------------------------

/**
 * Parses a stored game's ICN and builds its board at the start position. Untimed, as detection
 * uses no clocks, and without game modifiers: fine while rated games can't have any.
 */
async function loadAtStart({ icn, variant, date }: StoredGame): Promise<GameAtStart> {
	const longformat = icnconverter.ShortToLong_Format(icn);
	const setup: StaticGameSetup = {
		variant: variant !== null ? { kind: 'preset', code: variant as VariantCode } : { kind: 'custom' }, // prettier-ignore
		timeControl: '-',
		timeCreated: timeutil.sqliteToTimestamp(date),
	};
	const options = await gameformulator.constructionOptionsFromLoggedGame(longformat, setup);
	const gamefile = gameformulator.constructGame({ ...options, additional: { ...options.additional!, moves: undefined } }); // prettier-ignore
	return { longformat, options, gamefile };
}

/** The engine's ICN of the game's start position followed by `moves`. */
function engineIcn(game: GameAtStart, moves: MoveParsed[]): string {
	const { longformat, options } = game;
	const variantOptions = options.additional!.variantOptions!;
	const longform: LongFormatIn = {
		metadata: options.variant ? { Variant: variantregistry.getEnglishName(options.variant.code) } : {}, // prettier-ignore
		gameRules: longformat.gameRules,
		fullMove: longformat.fullMove,
		position: variantOptions.position,
		state_global: variantOptions.state_global,
		moves,
	};
	engineicn.prepareForEngine(longform);
	return engineicn.serialize(longform);
}

/** Whether the side to move is in check. */
function isInCheck(gamefile: GameFile): boolean {
	return gamefile.state.local.inCheck !== false;
}

/** Whether a move from the current position captures (en passant included) and whether it checks. */
function moveFacts(gamefile: GameFile, token: string): { captures: boolean; checks: boolean } {
	const move = movepiece.calculateAndMakeMove(gamefile, { token });
	movepiece.rewindMove(gamefile);
	return { captures: move.flags.capture, checks: move.flags.check };
}

/** Whether player number `player` moves at a stored game's even plies (0) or odd (1), by its turn order. */
function parityOf(icn: string, player: number): 0 | 1 {
	const { turnOrder } = icnconverter.ShortToLong_Format(icn).gameRules;
	return turnOrder[0] === player ? 0 : 1;
}

// Exports ---------------------------------------------------------------------

export default {
	loadAtStart,
	engineIcn,
	isInCheck,
	moveFacts,
	parityOf,
};
