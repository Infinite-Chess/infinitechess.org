// src/client/scripts/views/admin/adminformat.ts

/**
 * Fills in the admin panel's server-rendered numbers: every `time[data-ms]` with its moment in the
 * admin's time zone, and every `[data-ln]` with the score that natural log is, both in the page's
 * language.
 */

import timeutil from '../../../../shared/util/timeutil.js';

// Constants -------------------------------------------------------------------

/** The page's language, which its dates and numbers are formatted in. */
const LOCALE = document.documentElement.lang;
/** Scores past this read in scientific notation. */
const PLAIN_SCORE_LIMIT = 1e6;

// Init ------------------------------------------------------------------------

init();

// Formatting ------------------------------------------------------------------

/** Formats every time and score on the page. */
function init(): void {
	for (const time of document.querySelectorAll<HTMLTimeElement>('time[data-ms]')) formatTime(time); // prettier-ignore
	for (const element of document.querySelectorAll<HTMLElement>('[data-ln]')) {
		formatScore(element, Number(element.dataset['ln']));
	}
}

/**
 * Shows a time by its `data-style`: as a date, as how long ago (`relative`), or as both (`aged`),
 * like `Dec 13, 2026, 1:13 PM (2 hours ago)`. The date is always on hover.
 */
function formatTime(time: HTMLTimeElement): void {
	const ms = Number(time.dataset['ms']);
	const date = new Date(ms);
	const absolute = date.toLocaleString(LOCALE, { dateStyle: 'medium', timeStyle: 'short' });
	const relative = timeutil.getRelativeTimeString(ms, Date.now(), LOCALE);
	const style = time.dataset['style'];
	time.dateTime = date.toISOString();
	time.title = absolute;
	time.textContent = style === 'relative' ? relative : style === 'aged' ? `${absolute} (${relative})` : absolute; // prettier-ignore
}

/** Writes a score from its natural log: `×1,055`, or past a million `×1.7 × 10<sup>18</sup>`. */
function formatScore(element: HTMLElement, ln: number): void {
	const score = Math.exp(ln);
	if (score < PLAIN_SCORE_LIMIT) {
		const digits = score < 10 ? 2 : 0;
		element.textContent = `×${score.toLocaleString(LOCALE, { minimumFractionDigits: digits, maximumFractionDigits: digits })}`; // prettier-ignore
		return;
	}
	// From the log, since a long enough run's score overflows a double.
	const log10 = ln / Math.LN10;
	let exponent = Math.floor(log10);
	let mantissa = Number((10 ** (log10 - exponent)).toFixed(1));
	if (mantissa === 10) [mantissa, exponent] = [1, exponent + 1];
	const sup = document.createElement('sup');
	sup.textContent = String(exponent);
	const digits = { minimumFractionDigits: 1, maximumFractionDigits: 1 };
	element.replaceChildren(`×${mantissa.toLocaleString(LOCALE, digits)} × 10`, sup);
}
