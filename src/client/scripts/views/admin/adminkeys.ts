// src/client/scripts/views/admin/adminkeys.ts

/**
 * Whether a key press is the admin panel's to take as a shortcut: not typed into a field, not
 * carrying a modifier, and not behind an open dialog.
 */

import docutil from '../../util/docutil.js';

/** Whether a key press should act as one of the page's shortcuts. */
export function isShortcut(event: KeyboardEvent): boolean {
	const isModified = event.metaKey || event.ctrlKey || event.altKey;
	const isDialogOpen = document.querySelector('dialog[open]') !== null;
	return !docutil.isTypingInTextField() && !isModified && !isDialogOpen;
}
