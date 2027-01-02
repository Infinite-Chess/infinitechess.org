// src/client/scripts/board/variantselector/positionjudge.ts

/**
 * Judges whether a custom position, pasted as an ICN or saved, may be loaded or played from,
 * keeping the game it built to find out so nothing downstream builds it again.
 *
 * Reads nothing off the page, so tests can count the work it does on a huge paste.
 */

import type { MetaData } from '../../../../shared/chess/util/metadatautil.js';
import type { BoundingBox } from '../../../../shared/util/math/bounds.js';
import type { GameModifier } from '../../../../shared/chess/util/modutil.js';
import type { GameFile, VariantOptions } from '../../../../shared/chess/logic/gamefile.js';

import bounds from '../../../../shared/util/math/bounds.js';
import coordutil from '../../../../shared/util/coordutil.js';
import apeironborder from '../../../../shared/chess/logic/apeironborder.js';
import { validatePosition } from '../../../../shared/chess/logic/positionlegality.js';
import icnconverter, { PresetAnnotes } from '../../../../shared/chess/logic/icn/icnconverter.js';
import playability, { PositionRejection } from '../../../../shared/chess/game/playability.js';
import gameformulator, { PositionedConstructionOptions } from '../../../../shared/chess/game/gameformulator.js'; // prettier-ignore

import gamecompressor from '../../chess/gamecompressor.js';
import clientmetadatautil from '../../chess/clientmetadatautil.js';

// Types -----------------------------------------------------------------------

/** What a position is judged for. */
export interface JudgeContext {
	/** Whether a game is to be started from it, vs. loading it for analysis. */
	seek: boolean;
	/** Whether the engine is to be the opponent. */
	engine: boolean;
	/** The modifiers the game will be built with. */
	modifiers: GameModifier[];
	/** The server's current time, dating the game and the engine's border. */
	timestamp: number;
}

/** A judged position, holding everything judging it already produced. */
interface Judgement {
	/** Why the position was refused, or null if it's fine. */
	rejection: PositionRejection | null;
	/** The flattened position a seek starts from. */
	played: VariantOptions;
	/** That position serialized. Only built for a seek. */
	seekIcn: string | undefined;
}

/** A judged save. Its game is only built once the position is legal. */
interface SaveJudgement extends Judgement {
	gamefile: GameFile | undefined;
}

/** A judged ICN, whose game is the one its moves were applied on, or the error building it threw. */
type IcnJudgement =
	| ({ built: true; gamefile: GameFile } & Judgement)
	| { built: false; rejection: PositionRejection; error: unknown };

// Judging ---------------------------------------------------------------------

/** Judges a saved position. */
function ofSave(options: VariantOptions, context: JudgeContext): SaveJudgement {
	const played = withEngineBorder(options, context);
	// Saved positions are authored in the editor, so they were never
	// sourced from a variant, and store no preset annotations.
	const { rejection, seekIcn } = judgeOptions(played, {}, undefined, context);
	if (rejection !== null) return { rejection, played, seekIcn, gamefile: undefined };
	// Legal position; it still has to be playable from here. Every context rejects a position
	// whose king can be captured, and a seek context has further rules on top. Only then do we
	// construct the gamefile those checks read off of — kept, so a board can load it as judged.
	const gamefile = gameformulator.constructGameFromPosition(played, context.timestamp, undefined, context.modifiers); // prettier-ignore
	return { rejection: playability.getRejection(gamefile, context), played, seekIcn, gamefile };
}

/**
 * Judges the position a parsed ICN's moves lead to, along with the one they start from.
 * @param options - What the ICN resolved to, already carrying the context's modifiers.
 * @param presetAnnotes - The preset annotations a seek's ICN will carry.
 */
function ofIcn(
	options: PositionedConstructionOptions,
	presetAnnotes: PresetAnnotes | undefined,
	context: JudgeContext,
): IcnJudgement {
	/** The position as written, which building leaves untouched. */
	const written = options.additional.variantOptions;

	// Built through the same path the board loads by, so the gate validates the exact game that
	// will be loaded — and hands that very game over to be loaded. Built regardless of
	// play-legality, so the preview always reflects the moves — a play-illegal position
	// (e.g. king capturable) still previews faithfully once they're applied.
	let gamefile: GameFile;
	try {
		gamefile = gameformulator.constructGame(options);
	} catch (error) {
		// Construction crashed — the position can't be previewed or played.
		const code = validatePosition(written, undefined) ?? 'moves_invalid';
		return { built: false, rejection: { kind: 'position', code }, error };
	}

	// Validate the flattened position the moves lead to — the exact position a seek plays from and
	// the server re-validates, judged on the board it gets rather than the one the moves ran on.
	// Without moves that's the position as written, sparing copying every piece of a huge one.
	const hasMoves = gamefile.moves.length > 0;
	const flattened = hasMoves ? gamecompressor.gamefileToPositionOptions(gamefile) : written;
	const played = withEngineBorder(flattened, context);
	const metadata = clientmetadatautil.buildSourceVariantMetadata(gamefile);
	const { rejection: playedRejection, seekIcn } = judgeOptions(played, metadata, presetAnnotes, context); // prettier-ignore
	// The moves can hide what's wrong with the position as written, and the built game they're
	// flattened from may have had its checkmate swapped for royal capture.
	const writtenCode = hasMoves ? validatePosition(written, undefined) : null;
	let rejection: PositionRejection | null =
		writtenCode === null ? playedRejection : { kind: 'position', code: writtenCode };
	if (rejection === null) {
		// A seek starts a FRESH game from the flattened position, so it judges that board. Outside a
		// seek the only check reads the board's front, so the moves-applied game analysis loads will do.
		const judged = context.seek
			? gameformulator.constructGameFromPosition(played, context.timestamp, gamefile.variant, context.modifiers) // prettier-ignore
			: gamefile;
		rejection = playability.getRejection(judged, context);
	}
	return { built: true, rejection, played, seekIcn, gamefile };
}

// Helpers ---------------------------------------------------------------------

/**
 * Validates a flattened position's legality, plus its ICN size in a seek context.
 * @param metadata - The tags the seek's ICN will carry — measured here so the size
 * checked is the size sent, which the server re-checks against the same threshold.
 * @param presetAnnotes - The preset annotations the seek's ICN will carry, measured likewise.
 * @returns The rejection, or null if legal, alongside the ICN built to measure. That string
 * is also the one the seek sends, so it's kept rather than serialized a second time on the way out.
 */
function judgeOptions(
	options: VariantOptions,
	metadata: MetaData,
	presetAnnotes: PresetAnnotes | undefined,
	context: JudgeContext,
): { rejection: PositionRejection | null; seekIcn: string | undefined } {
	// Serialize only for seeks — that's the sole consumer of the ICN here.
	const seekIcn = context.seek
		? icnconverter.LongToShort_Format(
				{ metadata, presetAnnotes, ...options },
				icnconverter.COMPACT_FORMAT_OPTIONS,
			)
		: undefined;
	const code = validatePosition(options, seekIcn);
	return { rejection: code === null ? null : { kind: 'position', code }, seekIcn };
}

/**
 * The position as it would be played against the engine: its own world border held to the
 * engine-game play cap, or one spaced around it when it declares none. The single point a custom
 * seek's border is decided, so its validation, its preview, and the ICN sent all judge the exact
 * board the game loads on. Derived rather than written onto the caller's position, which stays
 * the pristine one the engine restriction may be lifted from later.
 */
function withEngineBorder(options: VariantOptions, context: JudgeContext): VariantOptions {
	if (!context.engine) return options;
	const declared = options.gameRules.worldBorder;
	// An empty position has no box to space a border around; validation rejects it regardless.
	if (declared === undefined && options.position.size === 0) return options;
	let worldBorder: BoundingBox;
	if (declared !== undefined) worldBorder = apeironborder.clampToCap(declared, context.timestamp);
	else {
		const coords = [...options.position.keys()].map((key) => coordutil.getCoordsFromKey(key));
		const box = bounds.getBoxFromCoordsList(coords);
		worldBorder = apeironborder.forBox(box, context.timestamp);
	}
	return { ...options, gameRules: { ...options.gameRules, worldBorder } };
}

// Exports ---------------------------------------------------------------------

export default {
	// Judging
	ofSave,
	ofIcn,
	// Helpers
	withEngineBorder,
};
