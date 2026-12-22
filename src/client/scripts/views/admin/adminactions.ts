// src/client/scripts/views/admin/adminactions.ts

/**
 * The admin panel's actions. Each is a `form[data-action]` whose submit buttons name their
 * endpoint in `data-url`, and optionally one previewing what they'd act on in `data-preview`, which
 * is posted the same JSON body. A `:param` left in either is filled from the form's field of that
 * name, and those in the endpoint leave the body. No action is posted until the admin confirms,
 * unless its button is `data-immediate`.
 * A success reloads the page to show its result, its message shown once it has; a failure's message
 * shows at once.
 */

import toast from '../../components/toast.js';
import flashtoast from '../../components/flashtoast.js';
import { serverfetch } from '../../util/serverfetch.js';
import { confirmAction } from './adminconfirm.js';

// Types -----------------------------------------------------------------------

/** An action the admin has asked for, awaiting confirmation. */
export interface PendingAction {
	form: HTMLFormElement;
	/** The submit button that asked for it, whose `data-` attributes describe it. */
	button: HTMLButtonElement;
	url: string;
	/** The endpoint previewing what it would act on, if it has one. */
	preview: string | undefined;
	body: Record<string, string>;
}

// Constants -------------------------------------------------------------------

/** A `:param` in an endpoint, as its router names it. */
const URL_PARAM = /:(\w+)/g;

// Init ------------------------------------------------------------------------

init();

// Submitting ------------------------------------------------------------------

/** Guards the page's actions with their confirmation, and shows the last success's message. */
function init(): void {
	flashtoast.consume();
	for (const form of document.querySelectorAll<HTMLFormElement>('form[data-action]')) {
		form.addEventListener('submit', (event) => void submit(event, form));
	}
}

/** Confirms, then posts, the action a submit asks for. */
async function submit(event: SubmitEvent, form: HTMLFormElement): Promise<void> {
	event.preventDefault();
	if (!(event.submitter instanceof HTMLButtonElement)) throw Error('Actions submit by a button.');
	const action = read(form, event.submitter);
	if (action.button.hasAttribute('data-immediate') || (await confirmAction(action))) {
		await post(action);
	}
}

/** The action a form's button asks for, its endpoints' placeholders filled from the form. */
function read(form: HTMLFormElement, button: HTMLButtonElement): PendingAction {
	const fields: Record<string, string> = {};
	for (const [name, value] of new FormData(form, button)) fields[name] = String(value);
	const fill = (template: string): string => template.replace(URL_PARAM, (_, name: string) => encodeURIComponent(fields[name]!)); // prettier-ignore
	const { url, preview } = button.dataset;
	const body = { ...fields };
	for (const [, name] of url!.matchAll(URL_PARAM)) delete body[name!];
	return { form, button, url: fill(url!), preview: preview && fill(preview), body };
}

/** Posts a confirmed action, then shows its answer, reloading on success. */
async function post(action: PendingAction): Promise<void> {
	const buttons = action.form.querySelectorAll('button');
	buttons.forEach((button) => (button.disabled = true));
	try {
		const response = await serverfetch(action.url, {
			method: 'POST',
			headers: { 'Content-Type': 'application/json' },
			body: JSON.stringify(action.body),
		});
		const { message } = (await response.json()) as { message: string };
		if (response.ok) {
			flashtoast.queue(message);
			return location.reload();
		}
		toast.show(message, { error: true });
	} catch {
		toast.show(t.shared.errors.network, { error: true });
	}
	buttons.forEach((button) => (button.disabled = false));
}
