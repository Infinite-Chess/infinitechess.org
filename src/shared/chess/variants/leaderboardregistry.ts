// src/shared/chess/variants/leaderboardregistry.ts

/**
 * The leaderboards a rated game can count towards, which variants belong to each,
 * and what else a seek must satisfy to be rated at all.
 */

import type { Player } from '../util/typeutil.js';
import type { TimeControl } from '../util/clockutil.js';
import type { VariantCode } from '../util/variantcodes.js';
import type { GameModifier } from '../util/modutil.js';
import type { SeekVariant, OutSeekVariant } from '../util/variantselection.js';

import clockutil from '../util/clockutil.js';

// Types -----------------------------------------------------------------------

export type Leaderboard = (typeof IDS)[keyof typeof IDS];

// Constants -------------------------------------------------------------------

/** Every leaderboard, by name. */
const IDS = {
	/**
	 * The main leaderboard for all same-ish, infinity, variants.
	 * Doesn't include any finite variants, or non-symmetrical ones.
	 */
	INFINITY: 0,
	// Add more leaderboards here as needed
} as const;

/** Maps variants to the leaderboard they belong to, if they have one. */
const BY_VARIANT: Partial<Record<VariantCode, Leaderboard>> = {
	Classical: IDS.INFINITY,
	Confined_Classical: IDS.INFINITY,
	Classical_Plus: IDS.INFINITY,
	CoaIP: IDS.INFINITY,
	CoaIP_HO: IDS.INFINITY,
	CoaIP_RO: IDS.INFINITY,
	CoaIP_NO: IDS.INFINITY,
	Palace: IDS.INFINITY,
	Pawndard: IDS.INFINITY,
	Core: IDS.INFINITY,
	Standarch: IDS.INFINITY,
	Space_Classic: IDS.INFINITY,
	Space: IDS.INFINITY,
	Abundance: IDS.INFINITY,
	// Add more variants and their corresponding leaderboard here
};

// Functions -------------------------------------------------------------------

/** A leaderboard's name, as {@link IDS} keys it. */
function getName(leaderboard: Leaderboard): string {
	return Object.keys(IDS).find((name) => IDS[name as keyof typeof IDS] === leaderboard)!;
}

/**
 * The leaderboard a seek or game belongs to, or `undefined` if it belongs to none.
 * Only preset variants can: a custom position is unique to its game.
 */
function ofVariant(variant: OutSeekVariant): Leaderboard | undefined {
	return variant.kind === 'preset' ? BY_VARIANT[variant.code] : undefined;
}

/** The leaderboard a player's rating in a variant is read from: its own, else INFINITY. */
function ratingSourceOf(variant: OutSeekVariant): Leaderboard {
	return ofVariant(variant) ?? IDS.INFINITY;
}

/** Returns `true` if the given seek options are eligible for a rated game. */
function isRatedAllowed(
	variant: SeekVariant | null,
	time: TimeControl,
	color: Player | null,
	modifiers: GameModifier[] | undefined,
	isPrivate: boolean,
): boolean {
	if (variant === null) return false;
	if (variant.kind !== 'preset') return false; // Custom variants are never rated
	if (!(variant.code in BY_VARIANT)) return false; // Variant needs a leaderboard
	if (clockutil.isUntimed(time)) return false;
	// A picked color may be rated only in private games, where a tournament bracket may assign it
	if (color !== null && !isPrivate) return false;
	if ((modifiers?.length ?? 0) > 0) return false; // No modifiers for rated
	return true;
}

// Exports ---------------------------------------------------------------------

export default {
	// Constants
	IDS,
	BY_VARIANT,
	// Functions
	getName,
	ofVariant,
	ratingSourceOf,
	isRatedAllowed,
};
