// src/client/scripts/views/admin/admin.ts

/**
 * The admin panel's panels: formats their times and scores, guards their actions with the
 * confirmation dialog, and lets the keys 1 to 4 follow the sidebar's links.
 */

import { isShortcut } from './adminkeys.js';

import './adminformat.js';
import './adminactions.js';

const links = [...document.querySelectorAll<HTMLAnchorElement>('.side-link')];
document.addEventListener('keydown', (event) => {
	const link = links[Number(event.key) - 1];
	if (link && isShortcut(event)) location.href = link.href;
});
