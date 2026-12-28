// src/shared/chess/util/winchance.ts

/**
 * Converts engine scores into win probabilities: the curve the eval gauge, Game Review
 * and engine-assistance detection all read evaluations through.
 */

// Constants -------------------------------------------------------------------

/** Effective cp a forced mate maps to for win-probability purposes (mate-in-1 equivalent). */
const MATE_CP = 1800;

// Functions -------------------------------------------------------------------

/**
 * Maps a cp score to a win probability [0, 1] from its POV, by the engine's own definition of its
 * scores: at +100 it scores 75% of the points against itself, a draw counting as half.
 */
function cpToWinProbability(cp: number): number {
	return 1 / (1 + 3 ** (-cp / 100));
}

// Exports ---------------------------------------------------------------------

export default {
	// Constants
	MATE_CP,
	// Functions
	cpToWinProbability,
};
