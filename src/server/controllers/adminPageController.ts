// src/server/controllers/adminPageController.ts

/**
 * Supplies the admin panel's pages their state, as plain data: the hub's open and recently
 * closed cases and its member lookup, and a case's review page.
 */

import type { Request } from 'express';
import type { CaseView } from '../game/cheatdetection/caseReview.js';
import type { MemberRecord } from '../database/memberManager.js';
import type { CheatCasesRecord, ClosedCase } from '../database/cheatCasesManager.js';

import caseReview from '../game/cheatdetection/caseReview.js';
import bettingScore from '../game/cheatdetection/bettingScore.js';
import memberManager from '../database/memberManager.js';
import blacklistManager from '../database/blacklistManager.js';
import cheatCasesManager from '../database/cheatCasesManager.js';
import playerStatsManager from '../database/playerStatsManager.js';

// Types -----------------------------------------------------------------------

/** The member columns the lookup shows. */
type LookupColumn = (typeof LOOKUP_COLUMNS)[number];

/** A closed case, with the names behind its ids: undefined once that account is deleted. */
interface ClosedCaseSummary {
	record: ClosedCase;
	player: string | undefined;
	closedBy: string | undefined;
}

/** A member the lookup found, and what about them. */
interface FoundMember extends Pick<MemberRecord, LookupColumn> {
	/** What the lookup matched them by. */
	matched: 'username' | 'user id';
	/** Unaborted games played. */
	games: number;
	emailBanned: boolean;
	cases: CheatCasesRecord[];
}

// Constants -------------------------------------------------------------------

/** How many recently closed cases the hub lists. */
const CLOSED_CASES_SHOWN = 20;
/** The member columns the lookup shows. */
const LOOKUP_COLUMNS = ['user_id', 'username', 'email', 'roles', 'joined', 'last_seen', 'login_count', 'username_history'] as const satisfies readonly (keyof MemberRecord)[]; // prettier-ignore

// Hub -------------------------------------------------------------------------

/**
 * The hub's state: every open case, the latest closed ones, and the members the query finds.
 * @throws If a database error occurs.
 */
function getHubState(req: Request): {
	openCases: CaseView[];
	closedCases: ClosedCaseSummary[];
	lookup: string;
	members: FoundMember[];
	deleteReasons: typeof memberManager.ADMIN_DELETE_REASONS;
} {
	const lookup = typeof req.query['member'] === 'string' ? req.query['member'].trim() : '';
	return {
		openCases: cheatCasesManager.getOpen().map((record) => caseReview.build(record)),
		closedCases: cheatCasesManager.getRecentlyClosed(CLOSED_CASES_SHOWN).map((record) => ({
			record,
			player: memberManager.getDataByCriteria(['username'], 'user_id', record.user_id)
				?.username,
			closedBy: memberManager.getDataByCriteria(['username'], 'user_id', record.closed_by)
				?.username,
		})),
		lookup,
		members: lookup === '' ? [] : lookUpMembers(lookup),
		deleteReasons: memberManager.ADMIN_DELETE_REASONS,
	};
}

/**
 * Every member the lookup names: by username, and by user id if it's a number. A username may be
 * all digits, so both can match, different members.
 * @throws If a database error occurs.
 */
function lookUpMembers(lookup: string): FoundMember[] {
	const byUsername = memberManager.getDataByCriteria([...LOOKUP_COLUMNS], 'username', lookup);
	const byId = /^\d+$/.test(lookup) ? memberManager.getDataByCriteria([...LOOKUP_COLUMNS], 'user_id', Number(lookup)) : undefined; // prettier-ignore
	const found: FoundMember[] = [];
	if (byUsername) found.push(describeMember(byUsername, 'username'));
	if (byId && byId.user_id !== byUsername?.user_id) found.push(describeMember(byId, 'user id'));
	return found;
}

/**
 * A found member, with what else the lookup shows of them.
 * @throws If a database error occurs.
 */
function describeMember(
	member: Pick<MemberRecord, LookupColumn>,
	matched: FoundMember['matched'],
): FoundMember {
	return {
		...member,
		matched,
		// Read in the same synchronous pass as the member, so their account still exists.
		games: playerStatsManager.getUnabortedGameCount(member.user_id)!,
		emailBanned: blacklistManager.isBlacklisted(member.email),
		cases: cheatCasesManager.getOfUser(member.user_id),
	};
}

// Case Page -------------------------------------------------------------------

/**
 * A case's review page state, or undefined if the request names no case.
 * @throws If a database error occurs.
 */
function getCheatCaseState(
	req: Request,
): { view: CaseView; closedBy: string | undefined; caseLine: number } | undefined {
	const case_id = Number(req.params['caseId']);
	if (!Number.isInteger(case_id)) return undefined;
	const record = cheatCasesManager.get(case_id);
	if (record === undefined) return undefined;
	return {
		view: caseReview.build(record),
		closedBy:
			record.closed_by === null
				? undefined
				: memberManager.getDataByCriteria(['username'], 'user_id', record.closed_by)
						?.username,
		caseLine: Math.exp(bettingScore.CASE_LOG_SCORE),
	};
}

// Exports ---------------------------------------------------------------------

export default { getHubState, getCheatCaseState };
