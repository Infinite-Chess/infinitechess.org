// src/shared/chess/util/clockutil.unit.test.ts

/**
 * Catches a hand-crafted time control being accepted, or throwing while its message is validated.
 */

import type { TimeControl } from './clockutil.js';

import { describe, it, expect } from 'vitest';

import clockutil from './clockutil.js';

describe('isTimeControlValid', () => {
	it.each<TimeControl>(['-', clockutil.DEFAULT_TIME_CONTROL])('accepts %s', (time) => {
		expect(clockutil.isTimeControlValid(time)).toBe(true);
	});

	it.each<TimeControl>(['0+5', '-60+0', '60+-1', '060+0'])('rejects %s', (time) => {
		expect(clockutil.isTimeControlValid(time)).toBe(false);
	});
});
