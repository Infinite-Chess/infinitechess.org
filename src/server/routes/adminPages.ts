// src/server/routes/adminPages.ts

/**
 * Router for the admin panel's pages: the hub, and each case's review page. Mounted at /admin by
 * the page table. Admins only, through requireAdmin.page.
 */

import type { Request, Response } from 'express';

import express from 'express';

import send404 from '../middleware/send404.js';
import resolveAuth from '../middleware/resolveAuth.js';
import requireAdmin from '../middleware/requireAdmin.js';
import renderContext from '../utility/renderContext.js';
import adminPageController from '../controllers/adminPageController.js';

const router = express.Router();

router.use(resolveAuth.resolve, renderContext.attach, requireAdmin.page);

router.get('/', (req: Request, res: Response) => res.render('admin.njk', adminPageController.getHubState(req))); // prettier-ignore
router.get('/engine-assistance/:caseId', (req: Request, res: Response) => {
	const state = adminPageController.getCheatCaseState(req);
	if (state === undefined) return send404(req, res); // Malformed or nonexistent id
	res.render('admin.njk', state);
});

export default router;
