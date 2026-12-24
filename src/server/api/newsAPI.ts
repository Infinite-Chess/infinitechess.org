// src/server/api/newsAPI.ts

/**
 * API endpoints for news-related functionality.
 */

import type { Request, Response } from 'express';

import newsUtil from '../utility/newsUtil.js';
import memberManager from '../database/memberManager.js';

// Functions -------------------------------------------------------------------

/** `GET /api/news/unread-count` — returns `{ count }` of the signed-in user's unread news posts. */
function getUnreadCount(req: Request, res: Response): void {
	try {
		res.json({ count: readUnreadDates(req).length });
	} catch {
		// DB error (already logged)
		res.sendStatus(500);
	}
}

/** `GET /api/news/unread-dates` — returns `{ dates }`, the signed-in user's unread news dates (YYYY-MM-DD). */
function getUnreadDates(req: Request, res: Response): void {
	try {
		res.json({ dates: readUnreadDates(req) });
	} catch {
		// DB error (already logged)
		res.sendStatus(500);
	}
}

/**
 * The dates of the requester's unread news posts: none if they're signed out, or have no last
 * read date to compare against.
 * @throws If a database error occurs.
 */
function readUnreadDates(req: Request): string[] {
	if (!req.memberInfo?.signedIn) return [];
	const record = memberManager.getDataByCriteria(['last_read_news_date'], 'user_id', req.memberInfo.user_id); // prettier-ignore
	if (!record?.last_read_news_date) return [];
	return newsUtil.getUnreadNewsDates(record.last_read_news_date);
}

/** `PATCH /api/news/read` — marks news read up to the latest post for the signed-in user. */
function markAsRead(req: Request, res: Response): void {
	// Not logged in - nothing to update
	if (!req.memberInfo?.signedIn) {
		res.sendStatus(200);
		return;
	}

	const latestNewsDate = newsUtil.getLatestNewsDate();

	try {
		memberManager.updateColumns(req.memberInfo.user_id, {
			last_read_news_date: latestNewsDate,
		});
		res.sendStatus(200);
	} catch {
		// DB error (already logged)
		res.status(500).json({ message: `Server error updating last read news date` });
	}
}

// Exports ---------------------------------------------------------------------

export default { getUnreadCount, getUnreadDates, markAsRead };
