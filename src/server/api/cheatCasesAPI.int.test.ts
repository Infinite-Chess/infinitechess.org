// src/server/api/cheatCasesAPI.int.test.ts

/**
 * Integration tests for engine-assistance cases: deciding one (`POST /api/admin/engine-assistance/:caseId/verdict`),
 * and its review page. Only admins reach the verdict, none may decide a case on an equal or higher
 * role, a closed case can't be decided again, a deleted account's case can still be decided, a
 * dismissal ends the evidence it judged and voids nothing, a warning voids the case's run and queued
 * games (if it has any) and keeps its review once its evidence is pruned, and a ban deletes and bans
 * the account. A review's moves and matches add up to its score. An open case's page renders, and a
 * decided one's from a review stored in any past shape.
 */

import type { Interaction } from '../game/cheatdetection/cheatDetectionTypes.js';

import { describe, it, expect, beforeAll, beforeEach } from 'vitest';

import { testRequest } from '../../tests/testRequest.js';
import integrationUtils from '../../tests/integrationUtils.js';

import db from '../database/database.js';
import roles from '../auth/roles.js';
import caseReview from '../game/cheatdetection/caseReview.js';
import gamesManager from '../database/gamesManager.js';
import databaseInit from '../database/databaseInit.js';
import bettingScore from '../game/cheatdetection/bettingScore.js';
import memberManager from '../database/memberManager.js';
import databaseTables from '../database/databaseTables.js';
import playerEvidence from '../game/cheatdetection/playerEvidence.js';
import blacklistManager from '../database/blacklistManager.js';
import cheatCasesManager from '../database/cheatCasesManager.js';

/** Two pawn moves: the case review reads each game's moves from its ICN. */
const ICN = 'w 0/100 1 (8|1) 1,2>1,4|1,7>1,5';
/** An analysis match on the suspect's account, so their case has a run to void, as a real one does. */
const SUSPECT_INTERACTION: Interaction = { away: [], matches: [{ ply: 30, link: 'account' }] };
/**
 * A decided case's review in the shape a verdict stored it in 2026-12, its values made up: never
 * regenerate it. When the shape changes, add the new shape's beside it, so every shape ever stored
 * keeps rendering. One game before the run, and one in it with a scored move and every kind of match.
 */
const REVIEW_2026_12 = JSON.stringify({
	games: [
		{ game_id: 101, player_number: 1, beforeOpening: true, playedAt: 1792000000000, result: 0, opponent_id: 9001, elo_at_game: 1500, rating_deviation_at_game: 350, matches: [], score: { moves: [0, 0, 0, 0], matchLogWeight: 0, networkMatched: false }, scoreAfter: 0, movesLogScore: 0, moves: [] },
		{
			game_id: 102, player_number: 2, beforeOpening: true, playedAt: 1792100000000, result: 1, opponent_id: 9002, elo_at_game: 1524, rating_deviation_at_game: 145,
			matches: [
				{ ply: 30, link: 'account', logWeight: 9.9, isStrongest: true },
				{ ply: 12, link: 'network', sharedWithOpponent: true, isStrongest: false },
				{ ply: 31, link: 'network', sharedWithOpponent: false, isStrongest: false },
			],
			score: { moves: [0.1, 0.2, 0.3, 0.4], matchLogWeight: 9.9, networkMatched: true }, scoreAfter: 10.3, movesLogScore: 0.4,
			moves: [{ ply: 5, outcome: 'top', difficulty: { goodMoves: 1, shallowFinds: false, deepFind: true, bestCaptures: false, forcingGoodMove: false, inCheck: false, opponentBlunder: 0.1, imbalance: 0.2 }, token: '1,2>1,4', logRatio: 0.4, goodGroup: 0 }],
		},
	],
	atOpening: { logScore: 10.3, start: 1, movesLogScore: 0.4, matchesLogScore: 9.9, networkLogScore: 0 },
	now: { logScore: 10.3, start: 1, movesLogScore: 0.4, matchesLogScore: 9.9, networkLogScore: 0 },
	runStart: 1,
	caseLogScore: 6.907755278982137,
	detector: { goodLoss: 0.02, shallowDepth: 3, deepFindDepth: 7, lines: 5, goodMoveGroups: [[1], [2], [3, 4], [5]] },
}); // prettier-ignore

/** The signed-in sessions that act, made once: logging in hashes, which is slow. */
let sessions: Record<'member' | 'admin' | 'owner', { user_id: number; cookie: string }>;
/** Each test's own suspect, games and case, so no test needs the tables cleared. */
let suspect: number;
let assessedGame: number;
let queuedGame: number;
let case_id: number;
let caseCount = 0;

/**
 * Opens a case on a new suspect over one rated game assessed just before the case opened, beside
 * a second still queued for assessment.
 */
function openCase(): void {
	caseCount++;
	assessedGame = 2 * caseCount;
	queuedGame = assessedGame + 1;
	const now = Date.now();
	suspect = memberManager.add(`Suspect${caseCount}`, `suspect${caseCount}@example.com`, 'hash');
	const opponent = memberManager.add(`Opponent${caseCount}`, `opponent${caseCount}@example.com`, 'hash'); // prettier-ignore
	for (const [game_id, outcome] of [
		[assessedGame, 'analysed'],
		[queuedGame, 'queued'],
	] as const) {
		db.run(`INSERT INTO games (game_id, date, rated, leaderboard_id, private, result, termination, move_count, icn) VALUES (?, '2026-10-20 00:00:00', 1, 0, 0, '1-0', 'checkmate', 2, ?)`, [game_id, ICN]); // prettier-ignore
		for (const [user_id, number, score] of [
			[suspect, 1, 1],
			[opponent, 2, 0],
		] as const) {
			db.run('INSERT INTO player_games (user_id, game_id, player_number, score, elo_at_game, elo_change_from_game, rating_deviation_at_game, rating_deviation_after_game) VALUES (?, ?, ?, ?, 1500, 0, 100, 100)', [user_id, game_id, number, score]); // prettier-ignore
			db.run('INSERT INTO cheat_assessments (game_id, user_id, updated_at, outcome, evidence) VALUES (?, ?, ?, ?, ?)', [game_id, user_id, now - 1, outcome, outcome === 'analysed' ? '[]' : null]); // prettier-ignore
			const interaction = user_id === suspect ? SUSPECT_INTERACTION : bettingScore.EMPTY_INTERACTION; // prettier-ignore
			db.run('INSERT INTO cheat_interactions (game_id, user_id, interaction) VALUES (?, ?, ?)', [game_id, user_id, JSON.stringify(interaction)]); // prettier-ignore
		}
	}
	case_id = cheatCasesManager.open(suspect, now);
}

/** When a game was voided, or null if it never was. */
function getVoidedAt(game_id: number): number | null {
	return gamesManager.getData(game_id, ['voided_at'])!.voided_at;
}

/** How many of the suspect's games would count toward a new case now. */
function countedGames(): number {
	const now = Date.now();
	return playerEvidence.read(suspect, playerEvidence.windowStart(cheatCasesManager.getOfUser(suspect), now)).length; // prettier-ignore
}

/** Posts a verdict on this test's case, as the session given, if any. */
function postVerdict(
	verdict: string,
	cookie?: string,
): ReturnType<ReturnType<typeof testRequest>['post']> {
	const request = testRequest().post(`/api/admin/engine-assistance/${case_id}/verdict`).send({ verdict }); // prettier-ignore
	return cookie === undefined ? request : request.set('Cookie', cookie);
}

/** Gets this test's case's review page, as an admin. */
function getCasePage(): ReturnType<ReturnType<typeof testRequest>['get']> {
	return testRequest().get(`/admin/engine-assistance/${case_id}`).set('Cookie', sessions.admin.cookie).set('Accept', 'text/html'); // prettier-ignore
}

describe('Cheat cases', () => {
	beforeAll(async () => {
		databaseInit.buildSchema();
		databaseTables.clear();
		sessions = {
			member: await integrationUtils.createAndLoginUser(),
			admin: await integrationUtils.createAndLoginUser(['admin']),
			owner: await integrationUtils.createAndLoginUser(['admin', 'owner']),
		};
	});

	beforeEach(() => openCase());

	it('answers anyone but an admin as if it did not exist', async () => {
		expect((await postVerdict('dismissed')).status).toBe(404);
		expect((await postVerdict('dismissed', sessions.member.cookie)).status).toBe(404);
		expect(cheatCasesManager.get(case_id)!.closed_at).toBeNull();
	});

	it('refuses a verdict on a member of equal role, and a second verdict on a closed case', async () => {
		roles.add(suspect, 'admin');
		expect((await postVerdict('banned', sessions.admin.cookie)).status).toBe(403);
		expect((await postVerdict('dismissed', sessions.owner.cookie)).status).toBe(200);
		expect((await postVerdict('banned', sessions.owner.cookie)).status).toBe(409);
		expect(cheatCasesManager.get(case_id)!.verdict).toBe('dismissed');
	});

	it('records a dismissal, ending the evidence it judged, and voids nothing', async () => {
		expect(countedGames()).toBe(1);
		expect((await postVerdict('dismissed', sessions.admin.cookie)).status).toBe(200);
		expect(cheatCasesManager.getOfUser(suspect)).toMatchObject([{ verdict: 'dismissed', closed_by: sessions.admin.user_id }]); // prettier-ignore
		expect(countedGames()).toBe(0);
		expect([getVoidedAt(assessedGame), getVoidedAt(queuedGame)]).toEqual([null, null]);
	});

	it("voids a warned case's run and the player's queued games, and still lists them once pruned", async () => {
		const before = caseReview.build(cheatCasesManager.get(case_id)!).review;
		expect((await postVerdict('warned', sessions.admin.cookie)).status).toBe(200);
		const record = cheatCasesManager.get(case_id)!;
		expect([getVoidedAt(assessedGame), getVoidedAt(queuedGame)]).toEqual([record.closed_at, record.closed_at]); // prettier-ignore
		db.run('DELETE FROM cheat_assessments WHERE user_id = ?', [suspect]);
		const { review } = caseReview.build(record);
		expect(review.games.map((game) => game.game_id)).toEqual([assessedGame]);
		expect(review.now).toEqual(before.now);
	});

	it('warns a case with no run left and nothing queued, voiding nothing', async () => {
		db.run('UPDATE cheat_interactions SET interaction = ? WHERE user_id = ?', [JSON.stringify(bettingScore.EMPTY_INTERACTION), suspect]); // prettier-ignore
		db.run('DELETE FROM cheat_assessments WHERE game_id = ?', [queuedGame]);
		expect((await postVerdict('warned', sessions.admin.cookie)).status).toBe(200);
		expect(getVoidedAt(assessedGame)).toBeNull();
	});

	it('still decides a case on an account deleted since it opened', async () => {
		memberManager.remove(suspect, 'user request');
		expect((await postVerdict('banned', sessions.admin.cookie)).status).toBe(200);
		expect(cheatCasesManager.get(case_id)!.verdict).toBe('banned');
	});

	it('bans: deletes the account and bans its email', async () => {
		expect((await postVerdict('banned', sessions.admin.cookie)).status).toBe(200);
		expect(memberManager.getDataByCriteria(['user_id'], 'user_id', suspect)).toBeUndefined();
		expect(blacklistManager.isBlacklisted(`suspect${caseCount}@example.com`)).toBe(true);
	});

	it('reviews moves and matches by what they add to the score, summing to it after every game', () => {
		const difficulty = { goodMoves: 1, shallowFinds: false, deepFind: true, bestCaptures: false, forcingGoodMove: false, inCheck: false, opponentBlunder: 0.1, imbalance: 0.2 }; // prettier-ignore
		const evidence = ['miss', 'top', 'top', 'miss', 'top'].map((outcome) => ({ ply: 0, outcome, difficulty })); // prettier-ignore
		db.run(`UPDATE cheat_assessments SET outcome = 'analysed', evidence = ? WHERE user_id = ?`, [JSON.stringify(evidence), suspect]); // prettier-ignore
		const { review } = caseReview.build(cheatCasesManager.get(case_id)!);
		expect(review.games.length).toBe(2);
		let score = 0;
		for (const game of review.games) {
			score += game.score.matchLogWeight;
			for (const move of game.moves) score += move.logRatio;
			expect(score).toBeCloseTo(game.scoreAfter);
		}
		expect(score).toBeCloseTo(review.now.logScore);
	});

	it("renders an open case's page, and a decided one's from a review stored in any past shape", async () => {
		expect((await getCasePage()).status).toBe(200);
		cheatCasesManager.close(case_id, 'banned', sessions.admin.user_id, Date.now(), REVIEW_2026_12); // prettier-ignore
		expect((await getCasePage()).status).toBe(200);
	});
});
