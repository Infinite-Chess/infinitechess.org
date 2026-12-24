// src/client/scripts/views/admin/adminconfirm.ts

/**
 * The admin panel's confirmation step: one modal dialog, titled and explained by the chosen
 * button's `data-title` and `data-consequence`, coloured by its `data-tone`, and showing what the
 * action would act on when it has a preview. An action marked `data-irreversible` confirms only once
 * its button is held down until its fill completes; any other confirms on a click.
 */

import type { PendingAction } from './adminactions.js';

import { serverfetch } from '../../util/serverfetch.js';

// Elements --------------------------------------------------------------------

const dialog = document.querySelector<HTMLDialogElement>('.confirm-dialog')!;
const heading = dialog.querySelector<HTMLElement>('h2')!;
const consequenceText = dialog.querySelector<HTMLElement>('.confirm-text')!;
const preview = dialog.querySelector<HTMLElement>('.confirm-preview')!;
const irreversibleNote = dialog.querySelector<HTMLElement>('.confirm-warning')!;
const go = dialog.querySelector<HTMLButtonElement>('.confirm-go')!;
const fill = go.querySelector<HTMLElement>('.hold-fill')!;
const goLabel = go.querySelector<HTMLElement>('.confirm-label')!;

// Constants -------------------------------------------------------------------

/** Keys that press a focused button. */
const PRESS_KEYS = new Set(['Enter', ' ']);
/** Tones the dialog picks itself: the go button's default, a preview's, and a failed preview's. */
const TONES = { go: 'teal', preview: 'neutral', miss: 'amber' };

// Confirming ------------------------------------------------------------------

/** Opens the dialog for an action, resolving whether the admin went ahead. */
export function confirmAction(action: PendingAction): Promise<boolean> {
	const { title, consequence, tone } = action.button.dataset;
	const isIrreversible = action.button.hasAttribute('data-irreversible');
	heading.textContent = title!;
	consequenceText.textContent = consequence!;
	irreversibleNote.classList.toggle('hidden', !isIrreversible);
	goLabel.textContent = isIrreversible ? 'Hold to confirm' : 'Confirm';
	go.classList.toggle('holdable', isIrreversible);
	go.dataset['tone'] = tone ?? TONES.go;
	dialog.showModal();

	return new Promise((resolve) => {
		const controller = new AbortController();
		const { signal } = controller;
		const finish = (agreed: boolean): void => {
			controller.abort();
			go.classList.remove('holding');
			if (dialog.open) dialog.close();
			resolve(agreed);
		};
		dialog.addEventListener('close', () => finish(false), { signal });
		if (isIrreversible) listenForHold(signal, () => finish(true));
		else go.addEventListener('click', () => finish(true), { signal });
		void showPreview(action, signal);
	});
}

/** Fills the go button while it's held by pointer or key, confirming once the fill completes. */
function listenForHold(signal: AbortSignal, onHeld: () => void): void {
	const start = (): void => go.classList.add('holding');
	const stop = (): void => go.classList.remove('holding');
	go.addEventListener('pointerdown', start, { signal });
	go.addEventListener('pointerup', stop, { signal });
	go.addEventListener('pointerleave', stop, { signal });
	go.addEventListener('keydown', (event) => PRESS_KEYS.has(event.key) && !event.repeat && start(), { signal }); // prettier-ignore
	go.addEventListener('keyup', (event) => PRESS_KEYS.has(event.key) && stop(), { signal });
	go.addEventListener('blur', stop, { signal }); // A key released in another window sends no keyup.
	fill.addEventListener('animationend', onHeld, { signal });
}

/**
 * Shows what the action would act on, as its preview endpoint describes it: a miss, like no such
 * game, in the warning colour. Nothing shows for an action without one.
 */
async function showPreview(action: PendingAction, signal: AbortSignal): Promise<void> {
	preview.classList.toggle('hidden', action.preview === undefined);
	if (action.preview === undefined) return;
	preview.dataset['tone'] = TONES.preview;
	preview.textContent = 'Looking it up…';
	try {
		const response = await serverfetch(action.preview, {
			method: 'POST',
			headers: { 'Content-Type': 'application/json' },
			body: JSON.stringify(action.body),
			signal,
		});
		const { message } = (await response.json()) as { message: string };
		preview.textContent = message;
		if (!response.ok) preview.dataset['tone'] = TONES.miss;
	} catch {
		if (signal.aborted) return; // The dialog closed first.
		preview.textContent = t.shared.errors.network;
		preview.dataset['tone'] = TONES.miss;
	}
}
