// src/server/database/cleanupTasks.ts

/**
 * Periodically deletes expired login sessions, password reset tokens and pending registrations.
 */

import timeutil from '../../shared/util/timeutil.js';

import logEvents from '../utility/logEvents.js';
import refreshTokenManager from './refreshTokenManager.js';
import pendingRegistrationManager from './pendingRegistrationManager.js';
import passwordResetTokensManager from './passwordResetTokensManager.js';

// Constants -------------------------------------------------------------------

const CLEANUP_INTERVAL_MS = timeutil.toMillis(24, 'hours');

/** Each sweep: how the log names its rows, and what deletes them, returning how many. */
const SWEEPS: readonly { rows: string; removeExpired: () => number }[] = [
	{ rows: 'expired password reset tokens', removeExpired: passwordResetTokensManager.removeExpired }, // prettier-ignore
	{ rows: 'expired/consumed refresh tokens', removeExpired: refreshTokenManager.removeExpired },
	{ rows: 'expired pending registrations', removeExpired: pendingRegistrationManager.removeExpired }, // prettier-ignore
];

// Functions -------------------------------------------------------------------

/** Runs every sweep now, then once a day. */
function startPeriodic(): void {
	runSweeps();
	setInterval(() => runSweeps(), CLEANUP_INTERVAL_MS);
}

/** Runs every sweep, in order. */
function runSweeps(): void {
	for (const { rows, removeExpired } of SWEEPS) {
		try {
			const deleted = removeExpired();
			if (deleted > 0)
				logEvents.addAndPrint(`Cleanup: Deleted ${deleted} ${rows}.`, 'cleanupLog');
		} catch {
			// Already logged to errLog by the manager. Swallowed so the remaining sweeps still run.
		}
	}
}

// Exports ---------------------------------------------------------------------

export default { startPeriodic };
