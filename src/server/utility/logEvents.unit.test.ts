// src/server/utility/logEvents.unit.test.ts

/**
 * Pins how a flat log loses its expired entries: whole entries only, multi-line ones included,
 * and never anything newer than the cutoff, however a line is forged.
 */

import { describe, it, expect } from 'vitest';

import timeutil from '../../shared/util/timeutil.js';

import logEvents from './logEvents.js';

const DAY_MS = timeutil.toMillis(1, 'days');
const CUTOFF = new Date(2026, 5, 15, 12).getTime();

/** An entry as the writer starts it, logged the given number of days before the cutoff (negative: after). */
function entry(daysBeforeCutoff: number, message: string): string {
	return logEvents.formatEntryPrefix(new Date(CUTOFF - daysBeforeCutoff * DAY_MS), 'R4fK9aQ2m') + message; // prettier-ignore
}

describe('logEvents.trimEntriesBefore', () => {
	it('cuts whole entries, a multi-line entry together with its stack and JSON lines', () => {
		const kept = [
			entry(-1, 'Validation failed - Message contents:'),
			'{',
			'  "name": "x"',
			'}',
			entry(-2, 'Recent error'),
			'    at handle (file.ts:1:1)',
			'',
		].join('\n');
		const expired = [entry(3, 'Old error'), '    at handle (file.ts:1:1)', entry(1, 'Old')].join('\n'); // prettier-ignore
		expect(logEvents.trimEntriesBefore(`${expired}\n${kept}`, CUTOFF)).toBe(kept);
	});

	it('empties a log whose every entry expired, and keeps one with no entry it recognises', () => {
		expect(logEvents.trimEntriesBefore(`${entry(5, 'Old')}\n    at x\n`, CUTOFF)).toBe('');
		const unrecognised = '2026-01-01 00:00:00 | Server started. PID: 1\n';
		expect(logEvents.trimEntriesBefore(unrecognised, CUTOFF)).toBe(unrecognised);
	});

	it('only ever stops early on a forged newer entry, never cutting past the cutoff', () => {
		const forged = `${entry(9, 'Old error: "')}\n${entry(-100, 'forged"')}`;
		const recent = entry(-1, 'Recent');
		const trimmed = logEvents.trimEntriesBefore(`${forged}\n${entry(4, 'Old')}\n${recent}`, CUTOFF); // prettier-ignore
		expect(trimmed).toContain(recent);
		expect(trimmed.startsWith(entry(-100, 'forged"'))).toBe(true);
	});
});
