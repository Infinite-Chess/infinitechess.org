// src/server/middleware/requireAdmin.ts

/**
 * Lets only admins through to the admin panel and its endpoints. Anyone else is answered as if
 * it didn't exist, except a signed-out visitor to a panel page, who is sent to log in first.
 * resolveAuth.resolve must run before either.
 */

import type { Request, Response, NextFunction } from 'express';

import send404 from './send404.js';
import memberInfoUtil from '../auth/memberInfoUtil.js';

/** Gates a panel page: signed out, to the login page and back; signed in as a non-admin, a 404. */
function page(req: Request, res: Response, next: NextFunction): void {
	if (memberInfoUtil.isAdmin(req.memberInfo)) return next();
	if (req.memberInfo?.signedIn) return send404(req, res);
	res.redirect(`/login?redirect=${encodeURIComponent(req.originalUrl)}`);
}

/** Gates a panel endpoint: anyone not an admin gets a 404. */
function api(req: Request, res: Response, next: NextFunction): void {
	if (memberInfoUtil.isAdmin(req.memberInfo)) next();
	else send404(req, res);
}

export default { page, api };
