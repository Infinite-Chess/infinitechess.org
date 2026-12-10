// src/server/api/cheatCasesAPI.ts

/**
 * The admin panel's endpoint for deciding an engine-assistance case. A verdict closes the case,
 * which ends the evidence it judged. A warning or ban also voids the case's games and rebuilds the
 * ratings they touched. A ban deletes and bans the account, and tells them why; a warning keeps
 * the account and tells them so. Any error reaches the error handler, which logs it.
 *
 * English only: only admins call it.
 */

import type { Request, Response } from 'express';
import type { MemberRecord } from '../database/memberManager.js';
import type { SignedInMemberInfo } from '../types.js';
import type { CaseVerdict, CheatCasesRecord } from '../database/cheatCasesManager.js';

import * as z from 'zod';

import leaderboardregistry from '../../shared/chess/variants/leaderboardregistry.js';

import db from '../database/database.js';
import roles from '../auth/roles.js';
import tconfig from '../config/translationConfig.js';
import adminLog from './adminLog.js';
import logEvents from '../utility/logEvents.js';
import zodLogger from '../utility/zodLogger.js';
import caseReview from '../game/cheatdetection/caseReview.js';
import gameVoiding from '../game/ratings/gameVoiding.js';
import emailService from '../utility/emailService.js';
import memberManager from '../database/memberManager.js';
import emailTemplates from '../utility/emailTemplates.js';
import memberInfoUtil from '../auth/memberInfoUtil.js';
import blacklistManager from '../database/blacklistManager.js';
import cheatCasesManager from '../database/cheatCasesManager.js';
import translationLoader from '../config/translationLoader.js';
import cheatAssessmentsManager from '../database/cheatAssessmentsManager.js';
import deleteAccountController from '../controllers/deleteAccountController.js';

// Types -----------------------------------------------------------------------

/** The member a case is on, while their account exists. */
type CaseMember = Pick<MemberRecord, 'username' | 'email' | 'roles'>;

/** How many games a confirmed verdict voided, and the ratings that rebuilt. */
type Voiding = { voided: number } & ReturnType<typeof gameVoiding.voidGames>;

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
	const voiding = decide(record, verdict, admin, member);
	if (voiding === false) {
		res.status(409).json({ message: describeClosed(cheatCasesManager.get(case_id)!) });
		return;
	}
	const action = `Gave case ${case_id} on ${member?.username ?? getDeletedLabel()} (${record.user_id}) the verdict "${verdict}".`; // prettier-ignore
	adminLog.record(admin, action);
	if (voiding !== undefined) logVoiding(admin, case_id, voiding);
	res.status(200).json({ message: action });
}

// Verdicts --------------------------------------------------------------------

/**
 * Closes the case, voiding a confirmed one's games and rebuilding the ratings they touched in the
 * same transaction, then carries out its verdict.
 * @param member - Undefined if their account was deleted since the case opened.
 * @returns How many games it voided and what that rebuilt, undefined if it voided none, or false
 * if another admin closed the case first.
 * @throws If a database error occurs.
 */
function decide(
	record: CheatCasesRecord,
	verdict: CaseVerdict,
	admin: SignedInMemberInfo,
	member: CaseMember | undefined,
): Voiding | undefined | false {
	const now = Date.now();
	const voiding = db.transaction((): Voiding | undefined | false => {
		if (!cheatCasesManager.close(record.case_id, verdict, admin.user_id, now)) return false;
		if (verdict === 'dismissed') return undefined;
		const game_ids = getGamesToVoid(record);
		if (game_ids.length === 0) return undefined; // A retuned model can leave a case no run, and nothing may be queued.
		return { voided: game_ids.length, ...gameVoiding.voidGames(game_ids, now) };
	})();
	if (voiding === false) return false;
	if (member === undefined) return voiding; // Nothing more is possible without the account.
	if (verdict === 'warned') void emailService.sendFairPlayWarningEmail(member.email, member.username); // prettier-ignore
	if (verdict === 'banned') {
		deleteAccountController.deleteAccount(record.user_id, 'engine assistance');
		blacklistManager.add(member.email, 'banned');
		void emailService.sendFairPlayBanEmail(member.email, member.username);
	}
	return voiding;
}

/**
 * The games a confirmed case voids: its run, and the player's games still queued for assessment.
 * A game still in play is left alone.
 * @param record - The case as it stood open.
 * @throws If a database error occurs.
 */
function getGamesToVoid(record: CheatCasesRecord): number[] {
	const view = caseReview.build(record);
	const run = view.games.slice(view.runStart).map((game) => game.game_id);
	return [...run, ...cheatAssessmentsManager.getQueuedGameIdsOfUser(record.user_id)];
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

// Logging ---------------------------------------------------------------------

/** Logs what a verdict voided: a summary to the admin log, then each changed rating to leaderboardLog. */
function logVoiding(admin: SignedInMemberInfo, case_id: number, voiding: Voiding): void {
	const lines = voiding.rebuilt.map((rebuilt) => describeRebuilt(case_id, rebuilt)).filter((line) => line !== undefined); // prettier-ignore
	adminLog.record(admin, `Voided ${voiding.voided} games of case ${case_id}; rebuilt the ratings of ${lines.length} players from ${voiding.from.split(' ')[0]}.`); // prettier-ignore
	for (const line of lines) void logEvents.add(line, 'leaderboardLog');
}

/**
 * A rebuilt rating as its log line. Undefined if neither the rating nor the deviation changed by a
 * shown decimal, or the account is gone, as a ban deletes the player's own after the rebuild.
 */
function describeRebuilt(case_id: number, rebuilt: Voiding['rebuilt'][number]): string | undefined {
	const { user_id, leaderboard_id, before, after } = rebuilt;
	if (before.elo.toFixed(1) === after.elo.toFixed(1) && before.rating_deviation.toFixed(1) === after.rating_deviation.toFixed(1)) return undefined; // prettier-ignore
	const username = memberManager.getUsername(user_id);
	if (username === undefined) return undefined;
	return `Rebuilt ${username} (${user_id}) on ${leaderboardregistry.getName(leaderboard_id)} after case ${case_id}: rating ${formatChange(before.elo, after.elo)}, RD ${formatChange(before.rating_deviation, after.rating_deviation)}.`; // prettier-ignore
}

/** A value before and after, to one decimal, like `1734.2 → 1712.0 (-22.2)`. The change is the shown values'. */
function formatChange(before: number, after: number): string {
	const change = Number(after.toFixed(1)) - Number(before.toFixed(1));
	return `${before.toFixed(1)} → ${after.toFixed(1)} (${change >= 0 ? '+' : ''}${change.toFixed(1)})`;
}

// Exports ---------------------------------------------------------------------

export default { postVerdict };
