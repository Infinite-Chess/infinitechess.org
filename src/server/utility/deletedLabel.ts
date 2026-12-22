// src/server/utility/deletedLabel.ts

/**
 * How a deleted account is named to staff: in the default language, as the admin panel, its
 * endpoints and the alerts to the site inbox show it, the same label games give it.
 */

import tconfig from '../config/translationConfig.js';
import translationLoader from '../config/translationLoader.js';

/** How a deleted account is named to staff. */
export function getDeletedLabel(): string {
	return translationLoader.getScript('shared', tconfig.DEFAULT_LANGUAGE).user_status.deleted_indicator; // prettier-ignore
}
