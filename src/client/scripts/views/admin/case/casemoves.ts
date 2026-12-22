// src/client/scripts/views/admin/case/casemoves.ts

/**
 * A case page's move selection, per game: choosing a bar in its move strip or a row in its table
 * selects the other, and ← and → step through the shown game's moves. The strip scrolls smoothly
 * to centre the selected bar.
 */

import { isShortcut } from '../adminkeys.js';

// Init ------------------------------------------------------------------------

init();

// Selecting -------------------------------------------------------------------

/** Wires every game's strip and table to select moves together, and the arrow keys to step. */
function init(): void {
	const steppers = new Map<HTMLElement, (step: 1 | -1) => void>();
	for (const view of document.querySelectorAll<HTMLElement>('.game-view')) {
		const stepper = initGame(view);
		if (stepper) steppers.set(view, stepper);
	}
	document.addEventListener('keydown', (event) => {
		if ((event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') || !isShortcut(event)) return;
		const shown = document.querySelector<HTMLElement>('.game-view:not(.hidden)');
		const stepper = shown && steppers.get(shown);
		if (!stepper) return;
		event.preventDefault(); // The step scrolls the strip itself.
		stepper(event.key === 'ArrowRight' ? 1 : -1);
	});
}

/**
 * Wires one game's strip and table, each selecting the other's matching row.
 * @returns What steps its selection by one row, or undefined for a game with no rows.
 */
function initGame(view: HTMLElement): ((step: 1 | -1) => void) | undefined {
	const strip = view.querySelector<HTMLElement>('.strip');
	if (strip === null) return undefined; // A game with no scored moves or matches
	const cells = [...strip.querySelectorAll<HTMLElement>('[data-row]')];
	const rows = [...view.querySelectorAll<HTMLElement>('tbody [data-row]')];
	let selected: number | undefined;
	const select = (index: number): void => {
		selected = index;
		cells.forEach((cell, i) => cell.classList.toggle('active', i === index));
		rows.forEach((row, i) => row.classList.toggle('active', i === index));
		centerInStrip(strip, cells[index]!);
	};
	cells.forEach((cell, i) => cell.addEventListener('click', () => select(i)));
	rows.forEach((row, i) => row.addEventListener('click', () => select(i)));
	// With nothing selected yet, → starts from the first move and ← from the last.
	return (step) => {
		const next = selected === undefined ? (step === 1 ? 0 : cells.length - 1) : selected + step;
		if (next >= 0 && next < cells.length) select(next);
	};
}

/** Scrolls the strip smoothly to put the cell in its centre, as far as its ends allow. */
function centerInStrip(strip: HTMLElement, cell: HTMLElement): void {
	const left = cell.offsetLeft - (strip.clientWidth - cell.offsetWidth) / 2; // The strip positions its cells.
	strip.scrollTo({ left, behavior: 'smooth' });
}
