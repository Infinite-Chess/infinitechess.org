// src/server/controllers/adminPageController.ts

/**
 * Supplies the admin panel's pages their state, as plain data: each panel's (the sidebar's list of
 * panels, the engine-assistance cases, the member lookup), and a case's review page.
 */

import type { Request } from 'express';
import type { Role } from '../types.js';
import type { BestRun } from '../game/cheatdetection/bettingScore.js';
import type { MoveOutcome } from '../game/cheatdetection/moveEvidence.js';
import type { MemberRecord } from '../database/memberManager.js';
import type { CaseReview, CaseView } from '../game/cheatdetection/caseReview.js';
import type { CheatCasesRecord, ClosedCase } from '../database/cheatCasesManager.js';

import gameurl from '../../shared/chess/util/gameurl.js';
import timeutil from '../../shared/util/timeutil.js';
import moveutil from '../../shared/chess/logic/moveutil.js';
import adminurl from '../../shared/util/adminurl.js';

import roles from '../auth/roles.js';
import caseReview from '../game/cheatdetection/caseReview.js';
import memberManager from '../database/memberManager.js';
import blacklistManager from '../database/blacklistManager.js';
import cheatCasesManager from '../database/cheatCasesManager.js';
import playerStatsManager from '../database/playerStatsManager.js';
import { getDeletedLabel } from '../utility/deletedLabel.js';

// Types -----------------------------------------------------------------------

/** One of the admin panel's panels. */
interface Panel {
	/** Its path under /admin, and its template's name. */
	name: string;
	/** Its sidebar entry's title. */
	title: string;
	/** The count its sidebar entry shows, if it shows one. */
	getBadge?: () => number;
	/** Its own state, past what every panel shares. */
	getState: (req: Request) => object;
}

/** A panel's entry in the sidebar. */
interface SidebarEntry {
	title: string;
	url: string;
	badge: number | undefined;
	isActive: boolean;
}

/** The member columns the lookup shows. */
type LookupColumn = (typeof LOOKUP_COLUMNS)[number];

/** A closed case, with the names behind its ids: undefined once that account is deleted. */
interface ClosedCaseSummary {
	record: ClosedCase;
	player: string | undefined;
	closedBy: string | undefined;
}

/** A member the lookup found, and what about them. Their dates are epoch ms. */
interface FoundMember extends Pick<
	MemberRecord,
	'user_id' | 'username' | 'email' | 'login_count' | 'username_history'
> {
	roles: Role[];
	joined: number;
	last_seen: number;
	/** What the lookup matched them by. */
	matched: 'username' | 'user id';
	/** Unaborted games played. */
	games: number;
	emailBanned: boolean;
	cases: CheatCasesRecord[];
}

/** One game of a case. */
type CaseGame = CaseReview['games'][number];

/** One game of a case's run, as its page shows it. */
interface RunGame {
	game: CaseGame;
	/** Undefined once their account is deleted. */
	opponent: string | undefined;
	/** The game's page, from the player's side. */
	url: string;
	/** Its own natural-log score: its moves in the case's strongest bet, and its strongest match. */
	logScore: number;
	/** Its scored moves and analysis matches, in the order the game reached them. */
	rows: CaseRow[];
	/** How many of its scored moves had each outcome. */
	tally: Record<MoveOutcome, number>;
}

/** A score's natural log, by its terms. */
interface ScoreTerms {
	/** The run's moves in the case's strongest bet: the sum of their weights. */
	moves: number;
	/** How far the four bets' average lands from the case's bet: below it unless another bet led then. */
	averaging: number;
	matches: number;
	network: number;
	total: number;
}

/** One row of a game's moves, labelled by its move list cell. */
type CaseRow = MoveRow | MatchRow;

/** What every row of a game's moves shows first: its move list cell. */
interface RowLabel {
	label: string;
	title: string;
}

/** A scored move. */
interface MoveRow extends RowLabel {
	move: CaseGame['moves'][number];
}

/** An analysis match, labelled by the cell of the move that reached its position. */
interface MatchRow extends RowLabel {
	match: CaseGame['matches'][number];
}

// Constants -------------------------------------------------------------------

/** How many recently closed cases the engine-assistance panel lists. */
const CLOSED_CASES_SHOWN = 20;
/** The member columns the lookup shows. */
const LOOKUP_COLUMNS = ['user_id', 'username', 'email', 'roles', 'joined', 'last_seen', 'login_count', 'username_history'] as const satisfies readonly (keyof MemberRecord)[]; // prettier-ignore

/** Every panel, in sidebar order. */
const PANELS: readonly Panel[] = [
	{ name: 'engine-assistance', title: 'Engine assistance', getBadge: () => cheatCasesManager.getOpen().length, getState: () => getEngineAssistanceState() }, // prettier-ignore
	{ name: 'rating-abuse', title: 'Rating abuse', getState: () => ({}) },
	{ name: 'members', title: 'Members', getState: (req) => getMembersState(req) },
	{ name: 'tools', title: 'Tools', getState: () => ({}) },
];

// Panels ----------------------------------------------------------------------

/**
 * A panel's page state: its own, its title and the sidebar, and how deleted accounts are named.
 * @param name - The panel's name, as its route names it.
 * @throws If no panel has that name, or a database error occurs.
 */
function getPanelState(
	name: string,
	req: Request,
): { title: string; sidebar: SidebarEntry[]; deletedLabel: string } {
	const panel = PANELS.find((entry) => entry.name === name);
	if (panel === undefined) throw Error(`No admin panel is named "${name}".`);
	const sidebar = PANELS.map((entry) => ({ title: entry.title, url: adminurl.getPanelUrl(entry.name), badge: entry.getBadge?.(), isActive: entry === panel })); // prettier-ignore
	return { ...panel.getState(req), title: panel.title, sidebar, deletedLabel: getDeletedLabel() }; // prettier-ignore
}

/**
 * The engine-assistance panel's state: every open case, and the latest closed ones.
 * @throws If a database error occurs.
 */
function getEngineAssistanceState(): {
	openCases: CaseView[];
	closedCases: ClosedCaseSummary[];
} {
	return {
		openCases: cheatCasesManager.getOpen().map((record) => caseReview.build(record)),
		closedCases: cheatCasesManager.getRecentlyClosed(CLOSED_CASES_SHOWN).map((record) => ({
			record,
			player: memberManager.getUsername(record.user_id),
			closedBy: memberManager.getUsername(record.closed_by),
		})),
	};
}

/**
 * The members panel's state: the members its query finds.
 * @throws If a database error occurs.
 */
function getMembersState(req: Request): {
	lookup: string;
	members: FoundMember[];
	deleteReasons: typeof memberManager.ADMIN_DELETE_REASONS;
} {
	const lookup = typeof req.query['member'] === 'string' ? req.query['member'].trim() : '';
	return {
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
		roles: roles.parse(member.roles) ?? [],
		joined: timeutil.sqliteToTimestamp(member.joined),
		last_seen: timeutil.sqliteToTimestamp(member.last_seen),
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
function getCheatCaseState(req: Request):
	| {
			view: CaseView;
			run: RunGame[];
			/** How many of the run's games were assessed by the time the case opened. */
			runGamesBeforeOpening: number;
			scores: { atOpening: ScoreTerms; now: ScoreTerms };
			closedBy: string | undefined;
			/** Every verdict, as the page offers them, in order. */
			verdicts: typeof cheatCasesManager.CASE_VERDICTS;
			deletedLabel: string;
	  }
	| undefined {
	const case_id = Number(req.params['caseId']);
	if (!Number.isInteger(case_id)) return undefined;
	const record = cheatCasesManager.get(case_id);
	if (record === undefined) return undefined;
	const view = caseReview.build(record);
	const { review } = view;
	return {
		view,
		run: describeRun(review),
		runGamesBeforeOpening: review.games.slice(review.runStart).filter((game) => game.beforeOpening).length, // prettier-ignore
		scores: {
			atOpening: termsOf(
				review.atOpening,
				review.games.filter((game) => game.beforeOpening),
			),
			now: termsOf(review.now, review.games),
		},
		closedBy:
			record.closed_by === null ? undefined : memberManager.getUsername(record.closed_by),
		verdicts: cheatCasesManager.CASE_VERDICTS,
		deletedLabel: getDeletedLabel(),
	};
}

/**
 * Each game of a case's run, as its page shows it.
 * @throws If a database error occurs.
 */
function describeRun(review: CaseReview): RunGame[] {
	return review.games.slice(review.runStart).map((game) => ({
		game,
		opponent: memberManager.getUsername(game.opponent_id),
		url: gameurl.getGameUrl(game.game_id, game.player_number),
		logScore: game.movesLogScore + game.score.matchLogWeight,
		rows: toRows(game),
		tally: tallyOutcomes(game),
	}));
}

/** A game's scored moves and analysis matches, in the order the game reached them. */
function toRows(game: CaseGame): CaseRow[] {
	// A match at position p comes after the move into it (ply index p - 1), before the move out.
	const keyed: { key: number; row: CaseRow }[] = [
		...game.moves.map((move) => ({ key: move.ply + 0.5, row: { label: moveutil.formatPlyLabel(move.ply), title: moveutil.describePly(move.ply), move } })), // prettier-ignore
		...game.matches.map((match) => ({ key: match.ply, row: { ...labelPosition(match.ply), match } })), // prettier-ignore
	];
	return keyed.sort((a, b) => a.key - b.key).map((entry) => entry.row);
}

/** The label of the position reached after `ply` plies: that of the move into it. */
function labelPosition(ply: number): RowLabel {
	if (ply === 0) return { label: 'start', title: 'The starting position' };
	const description = moveutil.describePly(ply - 1);
	return { label: moveutil.formatPlyLabel(ply - 1), title: `Position after ${description[0]!.toLowerCase()}${description.slice(1)}` }; // prettier-ignore
}

/** How many of a game's scored moves had each outcome. */
function tallyOutcomes(game: CaseGame): Record<MoveOutcome, number> {
	const tally: Record<MoveOutcome, number> = { top: 0, good: 0, miss: 0 };
	for (const move of game.moves) tally[move.outcome]++;
	return tally;
}

/**
 * A score's terms. Its moves come apart into the run's moves in the case's strongest bet, which the
 * whole page shows its moves by, and how far the four bets' average lands from them.
 * @param games - The games the score was taken over, its run starting at `run.start`.
 */
function termsOf(run: BestRun, games: CaseGame[]): ScoreTerms {
	const moves = games.slice(run.start).reduce((sum, game) => sum + game.movesLogScore, 0);
	return {
		moves,
		averaging: run.movesLogScore - moves,
		matches: run.matchesLogScore,
		network: run.networkLogScore,
		total: run.logScore,
	};
}

// Exports ---------------------------------------------------------------------

export default {
	// Panels
	getPanelState,
	// Case Page
	getCheatCaseState,
};
