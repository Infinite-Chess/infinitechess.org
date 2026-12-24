// src/shared/chess/variants/variant_scripts/gen4dposition.ts

/**
 * Generates the starting position of a 4D variant: a grid of 2D boards, each
 * populated from a position string or an explicit per-board dictionary.
 */

import type { CoordsKey } from '../../../util/coordutil.js';
import type { Dimensions } from '../../logic/fourdimensionalmoves.js';

import coordutil from '../../../util/coordutil.js';
import icnposition from '../../logic/icn/icnposition.js';
import { rawTypes as r, ext as e } from '../../util/typeutil.js';

// Functions -------------------------------------------------------------------

/** The coordinate extents a grid of 2D boards spans, anchored at the origin. */
function getDimensions(boards_x: bigint, boards_y: bigint, board_spacing: bigint): Dimensions {
	const MIN_X = 0n;
	const MIN_Y = 0n;
	return {
		BOARD_SPACING: board_spacing,
		MIN_X,
		MAX_X: MIN_X + boards_x * board_spacing,
		MIN_Y,
		MAX_Y: MIN_Y + boards_y * board_spacing,
	};
}

/**
 * Generate 4D chess position
 * @param boards_x - Number of 2D boards in x direction
 * @param boards_y - Number of 2D boards in y direction
 * @param board_spacing - The spacing of the 2D boards - should be equal to (sidelength of a 2D board) + 1
 * @param input_position - If this is a position string, populate all 2D boards with it. If it is a dictionary, populate the boards according to it
 */
function gen(
	boards_x: bigint,
	boards_y: bigint,
	board_spacing: bigint,
	input_position: string | { [key: string]: string },
): Map<CoordsKey, number> {
	const dim = getDimensions(boards_x, boards_y, board_spacing);
	const resultPos = new Map<CoordsKey, number>();

	for (let i = dim.MIN_X; i <= dim.MAX_X; i++) {
		for (let j = dim.MIN_Y; j <= dim.MAX_Y; j++) {
			const onVerticalEdge = i % dim.BOARD_SPACING === 0n;
			const onHorizontalEdge = j % dim.BOARD_SPACING === 0n;

			// Only the edges of boards should be voids
			if (!onVerticalEdge && !onHorizontalEdge) continue;
			resultPos.set(coordutil.getKeyFromCoords([i, j]), r.VOID + e.N);

			// Populate each board upon reaching its bottom-left corner
			if (!onVerticalEdge || !onHorizontalEdge) continue;
			if (i === dim.MAX_X || j === dim.MAX_Y) continue; // The far edges start no board
			const board_position =
				typeof input_position === 'string'
					? input_position
					: input_position[`${i / dim.BOARD_SPACING},${j / dim.BOARD_SPACING}`];
			if (board_position === undefined) continue; // Empty board
			for (const [key, value] of icnposition.parseShortFormPosition(board_position)
				.position) {
				const coords = coordutil.getCoordsFromKey(key);
				resultPos.set(coordutil.getKeyFromCoords([coords[0] + i, coords[1] + j]), value);
			}
		}
	}

	return resultPos;
}

// Exports ---------------------------------------------------------------------

export default { getDimensions, gen };
