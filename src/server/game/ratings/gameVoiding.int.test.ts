// src/server/game/ratings/gameVoiding.int.test.ts

/**
 * Pins voiding against a from-scratch replay: a rebuild leaves every rating where replaying the
 * whole history without the voided games puts it, voided games keep only the rating going in, a
 * later rebuild still skips earlier voided games, players who never met a voided game's players
 * keep their stored values untouched, and rating abuse stops reading voided games.
 */

import type { StoredRating } from '../../utility/ratingCalculation.js';
import type { Player, PlayerGroup } from '../../../shared/chess/util/typeutil.js';

import { describe, it, expect, beforeAll, beforeEach } from 'vitest';

import timeutil from '../../../shared/util/timeutil.js';
import leaderboardregistry from '../../../shared/chess/variants/leaderboardregistry.js';

import db from '../../database/database.js';
import gameVoiding from './gameVoiding.js';
import databaseInit from '../../database/databaseInit.js';
import memberManager from '../../database/memberManager.js';
import playerRatings from './playerRatings.js';
import databaseTables from '../../database/databaseTables.js';
import ratingCalculation from '../../utility/ratingCalculation.js';
import playerGamesManager from '../../database/playerGamesManager.js';

type GamePlayer = { user_id: number; player_number: Player; score: number | null };
type Game = { game_id: number; start: number; rated: boolean; players: GamePlayer[] };
/** A player_games row's rating columns, keyed by `game_id:user_id`. */
type RowValues = Map<string, Record<string, number | null>>;

/** Players who play only each other. The first is the cheater. */
const POOL_A = 4;
/** Players who never meet anyone from pool A. */
const POOL_B = 3;
const GAME_COUNT = 60;
/** Whole seconds, so the stored dates lose nothing. */
const GAME_MS = 600_000;
const HOUR_MS = 3_600_000;
const START = Date.UTC(2026, 9, 1);
const INFINITY = leaderboardregistry.IDS.INFINITY;
const NEWCOMER: StoredRating = { elo: ratingCalculation.DEFAULT_LEADERBOARD_ELO, rating_deviation: ratingCalculation.DEFAULT_LEADERBOARD_RD, rd_last_update_date: null }; // prettier-ignore

let poolA: number[];
let poolB: number[];
let games: Game[];

/** A deterministic history: rated, unrated and aborted games, each pool playing among itself. */
function buildHistory(): Game[] {
	let seed = 7;
	const next = (n: number): number => (seed = (seed * 1103515245 + 12345) % 2 ** 31) % n;
	return Array.from({ length: GAME_COUNT }, (_, i) => {
		const pool = i % 3 === 2 ? poolB : poolA;
		const white = pool[next(pool.length)]!;
		const others = pool.filter((user_id) => user_id !== white);
		const black = others[next(others.length)]!;
		const aborted = i % 11 === 10;
		const result = next(3); // 0 white wins, 1 black wins, 2 draw
		const score = (player: 1 | 2): number | null => aborted ? null : result === 2 ? 0.5 : result === player - 1 ? 1 : 0; // prettier-ignore
		return {
			game_id: i + 1,
			start: START + i * HOUR_MS,
			rated: i % 5 !== 4,
			players: [
				{ user_id: white, player_number: 1, score: score(1) },
				{ user_id: black, player_number: 2, score: score(2) },
			],
		};
	});
}

/** Replays the history from every player's first game, skipping the voided ones, as live logging would have rated it. */
function replay(skip: Set<number>): { rows: RowValues; ratings: Map<number, StoredRating> } {
	const rows: RowValues = new Map();
	const ratings = new Map<number, StoredRating>();
	for (const game of games) {
		const ended = game.start + GAME_MS;
		const going: PlayerGroup<StoredRating> = {};
		for (const player of game.players) going[player.player_number] = ratings.get(player.user_id) ?? NEWCOMER; // prettier-ignore
		const changes = game.rated && !skip.has(game.game_id) && game.players.every((player) => player.score !== null); // prettier-ignore
		const victor = changes ? (game.players.find((player) => player.score === 1)?.player_number ?? null) : undefined; // prettier-ignore
		const ratingData = ratingCalculation.rateGame(going, ended, victor);
		for (const player of game.players) {
			const data = ratingData[player.player_number]!;
			rows.set(`${game.game_id}:${player.user_id}`, {
				elo_at_game: data.elo_at_game,
				elo_change_from_game: data.elo_change_from_game ?? null,
				rating_deviation_at_game: data.rating_deviation_at_game,
				rating_deviation_after_game: data.rating_deviation_after_game ?? null,
			});
			if (changes)
				ratings.set(player.user_id, ratingCalculation.storedRatingAfter(data, ended));
		}
	}
	return { rows, ratings };
}

/** Logs the history as live logging stored it: every game's ratings, and each player's leaderboard row. */
function logHistory(): void {
	const { rows, ratings } = replay(new Set());
	for (const game of games) {
		db.run(`INSERT INTO games (game_id, date, variant, rated, leaderboard_id, private, result, termination, move_count, time_duration_millis, icn) VALUES (?, ?, 'Classical', ?, ?, 0, '*', 'checkmate', 2, ?, '')`, [game.game_id, timeutil.timestampToSqlite(game.start), game.rated ? 1 : 0, INFINITY, GAME_MS]); // prettier-ignore
		for (const player of game.players) {
			const v = rows.get(`${game.game_id}:${player.user_id}`)!;
			db.run('INSERT INTO player_games (user_id, game_id, player_number, score, elo_at_game, elo_change_from_game, rating_deviation_at_game, rating_deviation_after_game) VALUES (?, ?, ?, ?, ?, ?, ?, ?)', [player.user_id, game.game_id, player.player_number, player.score, v['elo_at_game']!, v['elo_change_from_game']!, v['rating_deviation_at_game']!, v['rating_deviation_after_game']!]); // prettier-ignore
		}
	}
	for (const [user_id, s] of ratings) {
		db.run('INSERT INTO leaderboards (user_id, leaderboard_id, elo, rating_deviation, rd_last_update_date) VALUES (?, ?, ?, ?, ?)', [user_id, INFINITY, s.elo, s.rating_deviation, s.rd_last_update_date]); // prettier-ignore
	}
}

/** Every stored player_games row's rating columns. */
function readRows(): RowValues {
	const rows = db.all<{ game_id: number; user_id: number } & Record<string, number | null>>('SELECT game_id, user_id, elo_at_game, elo_change_from_game, rating_deviation_at_game, rating_deviation_after_game FROM player_games'); // prettier-ignore
	return new Map(
		rows.map(({ game_id, user_id, ...values }) => [`${game_id}:${user_id}`, values]),
	);
}

/** Asserts every stored row and pool-A rating matches a from-scratch replay skipping `voided`. */
function expectReplayed(voided: number[]): void {
	const expected = replay(new Set(voided));
	for (const [key, values] of readRows()) {
		for (const [column, value] of Object.entries(expected.rows.get(key)!)) {
			if (value === null) expect(values[column], `${key} ${column}`).toBeNull();
			else expect(values[column], `${key} ${column}`).toBeCloseTo(value, 6);
		}
	}
	for (const user_id of poolA) {
		const stored = db.get<StoredRating>('SELECT * FROM leaderboards WHERE user_id = ?', [user_id])!; // prettier-ignore
		const want = expected.ratings.get(user_id)!;
		expect(stored.elo).toBeCloseTo(want.elo, 6);
		// Written grown up to the rebuild, which the stamp holds only to the second.
		const stamped = timeutil.sqliteToTimestamp(stored.rd_last_update_date!);
		expect(stored.rating_deviation).toBeGreaterThanOrEqual(playerRatings.toCurrent(want, stamped).rating_deviation - 1e-9); // prettier-ignore
		expect(stored.rating_deviation).toBeLessThanOrEqual(playerRatings.toCurrent(want, stamped + 1000).rating_deviation + 1e-9); // prettier-ignore
	}
}

/** The cheater's rated games from the `from`-th game of the history on. */
function cheaterGamesFrom(from: number): number[] {
	return games.slice(from).filter((game) => game.rated && game.players.some((player) => player.user_id === poolA[0])).map((game) => game.game_id); // prettier-ignore
}

describe('gameVoiding', () => {
	beforeAll(() => {
		databaseInit.buildSchema();
	});

	beforeEach(() => {
		databaseTables.clear();
		const add = (i: number): number => memberManager.add(`Player${i}`, `player${i}@example.com`, 'hash'); // prettier-ignore
		poolA = Array.from({ length: POOL_A }, (_, i) => add(i));
		poolB = Array.from({ length: POOL_B }, (_, i) => add(POOL_A + i));
		games = buildHistory();
		logHistory();
	});

	it('rebuilds every rating as a replay without the voided games would, and touches no one else', () => {
		const readPoolB = (): unknown[] => [
			[...readRows()].filter(([key]) => poolB.includes(Number(key.split(':')[1]))),
			db.all<{ user_id: number }>('SELECT * FROM leaderboards').filter((row) => poolB.includes(row.user_id)), // prettier-ignore
		];
		const poolBBefore = readPoolB();
		const voided = cheaterGamesFrom(GAME_COUNT / 3);

		gameVoiding.voidGames(voided, Date.now());

		expectReplayed(voided);
		expect(readPoolB()).toEqual(poolBBefore);
	});

	it("still skips an earlier verdict's voided games", () => {
		const earlier = cheaterGamesFrom(GAME_COUNT / 2);
		gameVoiding.voidGames(earlier, Date.now());
		const later = cheaterGamesFrom(GAME_COUNT / 4).filter(
			(game_id) => !earlier.includes(game_id),
		);

		gameVoiding.voidGames(later, Date.now());

		expectReplayed([...earlier, ...later]);
	});

	it('hides voided games from rating abuse', () => {
		const recent = (): number[] => playerGamesManager.getRecentNRatedForUser(poolA[0]!, INFINITY, 3, ['game_id']).map((row) => row.game_id); // prettier-ignore
		const voided = recent();

		gameVoiding.voidGames(voided, Date.now());

		expect(recent().some((game_id) => voided.includes(game_id))).toBe(false);
	});
});
