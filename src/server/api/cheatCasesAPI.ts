// src/server/api/cheatCasesAPI.ts

/**
 * The admin panel's endpoint for deciding an engine-assistance case. A verdict closes the case,
 * which ends the evidence it judged. A ban also deletes and bans the account, and tells them why;
 * a warning keeps the account and tells them so. Any error reaches the error handler, which logs it.
 *
 * English only: only admins call it.
 */

import type { Request, Response } from 'express';
import type { MemberRecord } from '../database/memberManager.js';
import type { SignedInMemberInfo } from '../types.js';
import type { CaseVerdict, CheatCasesRecord } from '../database/cheatCasesManager.js';

import * as z from 'zod';

import roles from '../auth/roles.js';
import tconfig from '../config/translationConfig.js';
import adminLog from './adminLog.js';
import zodLogger from '../utility/zodLogger.js';
import emailService from '../utility/emailService.js';
import memberManager from '../database/memberManager.js';
import emailTemplates from '../utility/emailTemplates.js';
import memberInfoUtil from '../auth/memberInfoUtil.js';
import blacklistManager from '../database/blacklistManager.js';
import cheatCasesManager from '../database/cheatCasesManager.js';
import translationLoader from '../config/translationLoader.js';
import deleteAccountController from '../controllers/deleteAccountController.js';

// Types -----------------------------------------------------------------------

/** The member a case is on, while their account exists. */
type CaseMember = Pick<MemberRecord, 'username' | 'email' | 'roles'>;

// Schemas ---------------------------------------------------------------------

/** Schema for validating the body of a verdict. */
const VerdictBodySchema = z.strictObject({ verdict: z.enum(cheatCasesManager.CASE_VERDICTS) });

// API Endpoints ---------------------------------------------------------------

/**
 * `POST /api/admin/engine-assistance/:caseId/verdict` — decides an open case.
 * Body: `{ verdict }`. Refused if the case is closed, or on someone of the admin's role or higher.
 */
function postVerdict(req: Request, res: Response): void {
	const case_id = Number(req.params['caseId']);
	const parseResult = VerdictBodySchema.safeParse(req.body);
	if (!Number.isInteger(case_id) || !parseResult.success) {
		res.status(400).json({ message: 'The request was invalid.' });
		if (!parseResult.success) zodLogger.log(req.body, parseResult.error, 'Invalid cheat case verdict body.'); // prettier-ignore
		return;
	}
	const { verdict } = parseResult.data;
	const admin = memberInfoUtil.asAdmin(req.memberInfo);

	const record = cheatCasesManager.get(case_id);
	if (record === undefined) {
		res.status(404).json({ message: `There is no case ${case_id}.` });
		return;
	}
	const member = memberManager.getDataByCriteria(['username', 'email', 'roles'], 'user_id', record.user_id); // prettier-ignore
	if (
		member !== undefined &&
		!roles.areHigherInPriority(admin.roles, roles.parse(member.roles))
	) {
		res.status(403).json({ message: `Only someone of a higher role than yours can decide a case on ${member.username}.` }); // prettier-ignore
		return;
	}
	if (!decide(record, verdict, admin, member)) {
		res.status(409).json({ message: describeClosed(cheatCasesManager.get(case_id)!) });
		return;
	}
	const action = `Gave case ${case_id} on ${member?.username ?? getDeletedLabel()} (${record.user_id}) the verdict "${verdict}".`; // prettier-ignore
	adminLog.record(admin, action);
	res.status(200).json({ message: action });
}

// Verdicts --------------------------------------------------------------------

/**
 * Closes the case and carries out its verdict.
 * @param member - Undefined if their account was deleted since the case opened.
 * @returns Whether the case was still open: false if another admin closed it first.
 * @throws If a database error occurs.
 */
function decide(
	record: CheatCasesRecord,
	verdict: CaseVerdict,
	admin: SignedInMemberInfo,
	member: CaseMember | undefined,
): boolean {
	if (!cheatCasesManager.close(record.case_id, verdict, admin.user_id, Date.now())) return false;
	if (member === undefined) return true; // Nothing more is possible without the account.
	if (verdict === 'warned') void emailService.sendFairPlayWarningEmail(member.email, member.username); // prettier-ignore
	if (verdict === 'banned') {
		deleteAccountController.deleteAccount(record.user_id, 'engine assistance');
		blacklistManager.add(member.email, 'banned');
		void emailService.sendFairPlayBanEmail(member.email, member.username);
	}
	return true;
}

/** Who closed a case, with what verdict, and when. */
function describeClosed(record: CheatCasesRecord): string {
	if (record.closed_at === null) throw Error(`Case ${record.case_id} is open.`);
	const admin = memberManager.getUsername(record.closed_by) ?? getDeletedLabel();
	return `${admin} (${record.closed_by}) already closed this case as "${record.verdict}", ${emailTemplates.formatMoment(record.closed_at)}.`; // prettier-ignore
}

/** How a deleted account is named, in the admin panel's language. */
function getDeletedLabel(): string {
	return translationLoader.getScript('shared', tconfig.DEFAULT_LANGUAGE).user_status.deleted_indicator; // prettier-ignore
}

// Exports ---------------------------------------------------------------------

export default { postVerdict };
