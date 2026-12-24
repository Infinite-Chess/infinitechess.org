// src/server/utility/newsUtil.ts

/**
 * Utility functions for handling news posts and tracking read status.
 */

import fs from 'fs';
import path from 'path';

import tconfig from '../config/translationConfig.js';

// Constants -------------------------------------------------------------------

/** The directory containing the news posts, which are files named like "2025-11-01.md". */
const NEWS_DIR = path.join(tconfig.NEWS_FOLDER, tconfig.DEFAULT_LANGUAGE);

// Functions -------------------------------------------------------------------

/** Every news post's date (YYYY-MM-DD), sorted from oldest to newest. */
function getAllNewsDates(): string[] {
	return fs
		.readdirSync(NEWS_DIR)
		.filter((file) => file.endsWith('.md'))
		.map((file) => file.replace('.md', ''))
		.sort();
}

/** The date of the latest news post (YYYY-MM-DD), or null if there are none. */
function getLatestNewsDate(): string | null {
	return getAllNewsDates().at(-1) ?? null;
}

/**
 * The dates of the news posts newer than the last one a user read.
 * @param lastReadDate - The date of the last news post the user read (YYYY-MM-DD).
 */
function getUnreadNewsDates(lastReadDate: string): string[] {
	return getAllNewsDates().filter((date) => date > lastReadDate);
}

// Exports ---------------------------------------------------------------------

export default { getLatestNewsDate, getUnreadNewsDates };
