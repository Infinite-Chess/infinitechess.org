// src/server/routes/admin.ts

/**
 * Router for the admin panel's endpoints: deciding cases, and the member, game and maintenance
 * tools. Mounted at /api/admin. Admins only, through requireAdmin.api.
 */

import express from 'express';

import resolveAuth from '../middleware/resolveAuth.js';
import requireAdmin from '../middleware/requireAdmin.js';
import cheatCasesAPI from '../api/cheatCasesAPI.js';
import adminToolsAPI from '../api/adminToolsAPI.js';

const router = express.Router();

router.use(resolveAuth.resolve, requireAdmin.api);

router.post('/engine-assistance/:caseId/verdict', cheatCasesAPI.postVerdict);
router.post('/members/:userId/logout', adminToolsAPI.logoutMember);
router.post('/members/:userId/delete', adminToolsAPI.deleteMember);
router.post('/emails/ban', adminToolsAPI.banEmail);
router.post('/emails/unban', adminToolsAPI.unbanEmail);
router.post('/emails/preview', adminToolsAPI.previewEmail);
router.post('/games/:gameId/delete-chat', adminToolsAPI.deleteChat);
router.post('/games/:gameId/preview', adminToolsAPI.previewGame);
router.post('/contributors/refresh', adminToolsAPI.refreshContributors);

export default router;
