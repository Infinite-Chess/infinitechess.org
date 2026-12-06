// src/server/api/adminLog.ts

/**
 * The audit trail of the admin panel: every action an admin takes, as one line of the
 * adminActions log naming who took it.
 */

import type { SignedInMemberInfo } from '../types.js';

import logEvents from '../utility/logEvents.js';

/** Records an action an admin took. */
function record(admin: SignedInMemberInfo, action: string): void {
	void logEvents.addAndPrint(`Admin "${admin.username}" (${admin.user_id}): ${logEvents.escapeLogNewlines(action)}`, 'adminActions'); // prettier-ignore
}

export default { record };
