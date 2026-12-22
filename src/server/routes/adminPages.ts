// src/server/routes/adminPages.ts

/**
 * Router for the admin panel's pages: one per panel, and each case's review page. Mounted at
 * /admin by the page table, whose own root leads to the engine-assistance panel. Admins only,
 * through requireAdmin.page.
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

router.get('/', (_req: Request, res: Response) => res.redirect('/admin/engine-assistance'));
router.get('/engine-assistance', (req: Request, res: Response) => res.render('admin/engine-assistance.njk', adminPageController.getPanelState('engine-assistance', req))); // prettier-ignore
router.get('/engine-assistance/:caseId', (req: Request, res: Response) => {
	const state = adminPageController.getCheatCaseState(req);
	if (state === undefined) return send404(req, res); // Malformed or nonexistent id
	res.render('admin/case.njk', state);
});
router.get('/rating-abuse', (req: Request, res: Response) => res.render('admin/rating-abuse.njk', adminPageController.getPanelState('rating-abuse', req))); // prettier-ignore
router.get('/members', (req: Request, res: Response) => res.render('admin/members.njk', adminPageController.getPanelState('members', req))); // prettier-ignore
router.get('/tools', (req: Request, res: Response) => res.render('admin/tools.njk', adminPageController.getPanelState('tools', req))); // prettier-ignore

export default router;
