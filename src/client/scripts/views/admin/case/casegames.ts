// src/client/scripts/views/admin/case/casegames.ts

/**
 * A case page's choice of game: the chart's columns, or J and K, choose which game's moves show
 * below it. The choice lives in the URL's hash, so a reload after an action returns to it.
 */

import math from '../../../../../shared/util/math/math.js';

import { isShortcut } from '../adminkeys.js';

// Constants -------------------------------------------------------------------

/** The hash prefix naming the chosen game, by its index in the run. */
const GAME_HASH = '#game-';

// Init ------------------------------------------------------------------------

init();

// Choosing --------------------------------------------------------------------

/** Shows the game the hash names, or the run's last, and lets the chart and keys choose others. */
function init(): void {
	const views = [...document.querySelectorAll<HTMLElement>('.game-view')];
	if (views.length === 0) return; // A case the current model leaves without a run
	const cols = [...document.querySelectorAll<SVGGElement>('.col')];
	const named = location.hash.startsWith(GAME_HASH) ? Number(location.hash.slice(GAME_HASH.length)) : NaN; // prettier-ignore
	let current = Number.isInteger(named) && views[named] ? named : views.length - 1;

	const choose = (index: number): void => {
		current = math.clamp(index, 0, views.length - 1);
		views.forEach((view, i) => view.classList.toggle('hidden', i !== current));
		cols.forEach((col, i) => col.classList.toggle('active', i === current));
		history.replaceState(null, '', `${GAME_HASH}${current}`);
	};
	cols.forEach((col, i) => col.addEventListener('click', () => choose(i)));
	document.addEventListener('keydown', (event) => {
		if (!isShortcut(event)) return;
		const key = event.key.toLowerCase();
		if (key === 'j') choose(current - 1);
		else if (key === 'k') choose(current + 1);
	});
	choose(current);
}
