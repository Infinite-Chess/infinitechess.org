// src/server/game/gamemanager/deadGameState.ts

/**
 * Builds the {@link StaticGameState} / {@link DeadGameState} of a concluded game from DB.
 *
 * This is the READ side; `gameLogger.ts` is the WRITE
 * side that persists these columns when a game ends.
 */

import type { VariantCode } from '../../../shared/chess/util/variantcodes.js';
import type { GamesRecord } from '../../database/gamesManager.js';
import type { ValidEngine } from '../../../shared/chess/util/engineregistry.js';
import type { GameConclusion } from '../../../shared/chess/util/typeschemas.js';
import type { RecordMetaData } from '../../../shared/chess/util/metadatautil.js';
import type { PlayerGamesRecord } from '../../database/playerGamesManager.js';
import type { Player, PlayerGroup } from '../../../shared/chess/util/typeutil.js';
import type {
	DeadGameState,
	EngineGamePageInfo,
	GameStateCore,
	Participant,
	StaticGameState,
} from '../../../shared/transport/domain.js';

import uuid from '../../../shared/util/uuid.js';
import timeutil from '../../../shared/util/timeutil.js';
import clockutil from '../../../shared/chess/util/clockutil.js';
import { players } from '../../../shared/chess/util/typeutil.js';
import metadatautil from '../../../shared/chess/util/metadatautil.js';
import engineregistry from '../../../shared/chess/util/engineregistry.js';
import variantregistry from '../../../shared/chess/variants/variantregistry.js';

import urlUtils from '../../utility/urlUtils.js';
import gameUtility from './gameUtility.js';
import gamesManager from '../../database/gamesManager.js';
import memberManager from '../../database/memberManager.js';
import modifierColumns from './modifierColumns.js';
import ratingCalculation from '../../utility/ratingCalculation.js';
import playerGamesManager from '../../database/playerGamesManager.js';
import engineGamesManager from '../../database/engineGamesManager.js';

// Types -----------------------------------------------------------------------

/** The engine participant of a concluded engine game, as stored in `engine_games`. */
type EngineParticipant = {
	color: Player;
	engine: ValidEngine;
	strengthLevel: number;
};

// Constants -------------------------------------------------------------------

/** The `games` columns needed to assemble a {@link StaticGameState}. */
const STATIC_GAME_COLUMNS = ['variant', 'rated', 'date', 'base_time_seconds', 'increment_seconds', 'result', 'termination', 'mod_slide_limit', 'voided_at'] as const; // prettier-ignore
/** The `player_games` columns needed to assemble a {@link StaticGameState}. */
const STATIC_PLAYER_COLUMNS = ['player_number', 'user_id', 'elo_at_game', 'rating_deviation_at_game'] as const; // prettier-ignore

// Building the game states ----------------------------------------------------

/**
 * Returns the color a signed-in user played in a concluded game, or `undefined` if they
 * weren't a participant. Dead guests aren't identifiable (their browser-id isn't stored).
 * @throws If a database error occurs.
 */
function resolveParticipantColor(game_id: number, user_id: number): Player | undefined {
	const rows = playerGamesManager.getOfGame(game_id, ['player_number', 'user_id']);
	return rows.find((r) => r.user_id === user_id)?.player_number as Player | undefined;
}

/**
 * Builds the {@link StaticGameState} of a concluded game — the static
 * side bar info — plus its ply count, ICN, engine participant page info, and rating deltas.
 * @returns The state (+ deltas), or `undefined` if no such game row exists.
 * @throws If a database error occurs.
 */
function produceStaticState(game_id: number):
	| {
			state: StaticGameState;
			moveCount: number;
			/** The game's ICN. The only record of a custom game's start position and rules. */
			icn: string;
			engineGame?: EngineGamePageInfo;
			ratingChanges?: PlayerGroup<number>;
	  }
	| undefined {
	const game = gamesManager.getData(game_id, [...STATIC_GAME_COLUMNS, 'move_count', 'icn']);
	if (game === undefined) return undefined;
	const playerRows = playerGamesManager.getOfGame(game_id, [...STATIC_PLAYER_COLUMNS]);
	const engineParticipant = getEngineParticipant(game_id);

	const state = assembleStaticGameState(game, playerRows, engineParticipant);

	return {
		state,
		moveCount: game.move_count,
		icn: game.icn,
		engineGame: engineParticipant
			? {
					engine: engineParticipant.engine,
					strengthLevel: engineParticipant.strengthLevel,
				}
			: undefined,
		ratingChanges: readRatingChanges(game_id),
	};
}

/**
 * Each signed-in player's rating change in a game, or undefined unless it's logged and rated.
 * @throws If a database error occurs.
 */
function readRatingChanges(game_id: number): PlayerGroup<number> | undefined {
	const rows = playerGamesManager.getOfGame(game_id, ['player_number', 'elo_change_from_game']);
	let ratingChanges: PlayerGroup<number> | undefined;
	for (const row of rows) {
		if (row.elo_change_from_game === null) continue;
		ratingChanges ??= {};
		ratingChanges[row.player_number as Player] = row.elo_change_from_game;
	}
	return ratingChanges;
}

/**
 * Reads the engine participant of a concluded game.
 * @returns The participant, or `undefined` if the game had no engine (human vs human).
 * @throws If a database error occurs.
 */
function getEngineParticipant(game_id: number): EngineParticipant | undefined {
	const row = engineGamesManager.getOfGame(game_id, [
		'player_number',
		'engine',
		'strength_level',
	])[0];
	if (!row) return undefined;
	return {
		color: row.player_number as Player,
		engine: row.engine as ValidEngine,
		strengthLevel: row.strength_level,
	};
}

/** Maps a `games` row into its {@link GameStateCore}. */
function assembleGameStateCore(
	game: Pick<GamesRecord, (typeof STATIC_GAME_COLUMNS)[number]>,
): GameStateCore {
	return {
		setup: {
			// A null `variant` column marks a custom game; its position comes from the ICN (parsed client-side), never here.
			variant:
				game.variant !== null
					? { kind: 'preset', code: game.variant as VariantCode }
					: { kind: 'custom' },
			timeControl: clockutil.buildTimeControl(game.base_time_seconds, game.increment_seconds),
			timeCreated: timeutil.sqliteToTimestamp(game.date),
			modifiers: modifierColumns.fromColumns(game),
		},
		gameConclusion: decodeConclusion(game),
	};
}

/** Maps already-fetched DB rows into the {@link StaticGameState} the SSR'd side bar renders. */
function assembleStaticGameState(
	game: Pick<GamesRecord, (typeof STATIC_GAME_COLUMNS)[number]>,
	playerRows: Pick<PlayerGamesRecord, (typeof STATIC_PLAYER_COLUMNS)[number]>[],
	engineParticipant: EngineParticipant | undefined,
): StaticGameState {
	/** Per-color participant; a color absent from `playerRows` -> guest. */
	const participants: PlayerGroup<Participant> = {};
	for (const color of [players.WHITE, players.BLACK]) {
		if (engineParticipant?.color === color) {
			const { engine, strengthLevel } = engineParticipant;
			participants[color] = { type: 'engine', engine, strengthLevel };
			continue;
		}
		const row = playerRows.find((r) => r.player_number === color);
		if (row === undefined) {
			// No row -> this color was a guest.
			participants[color] = { type: 'guest' };
			continue;
		}

		const rating = ratingCalculation.toRating(row.elo_at_game, row.rating_deviation_at_game);
		// A deleted account keeps its row but loses its members lookup.
		const username = memberManager.getUsername(row.user_id);
		participants[color] = username
			? { type: 'player', username, rating }
			: { type: 'deleted', rating };
	}

	return {
		...assembleGameStateCore(game),
		rated: Boolean(game.rated),
		voided: game.voided_at !== null,
		players: participants,
	};
}

/** Rebuilds the {@link GameConclusion} a games row was logged from. */
function decodeConclusion(game: Pick<GamesRecord, 'termination' | 'result'>): GameConclusion {
	// The columns are plain TEXT, but are only ever written by gameLogger's encodeConclusion.
	return {
		condition: game.termination,
		victor: metadatautil.getVictorFromResult(game.result),
	} as GameConclusion;
}

/**
 * Builds the full {@link DeadGameState} of a concluded game.
 * @returns The state, or `undefined` if no such game row exists.
 * @throws If a database error occurs.
 */
function produceGameState(game_id: number): DeadGameState | undefined {
	const dead = produceStaticState(game_id);
	if (dead === undefined) return undefined;
	const { state, icn, ratingChanges } = dead;

	return {
		setup: state.setup,
		gameConclusion: state.gameConclusion,
		icn,
		recordMetadata: buildRecordMetadata(game_id, state, ratingChanges),
	};
}

/**
 * Builds the ICN tags identifying a concluded game's record, in English.
 * @throws If a database error occurs.
 */
function buildRecordMetadata(
	game_id: number,
	state: StaticGameState,
	ratingChanges: PlayerGroup<number> | undefined,
): RecordMetaData {
	const variantName = variantregistry.getEnglishName(gameUtility.getVariantCode(state.setup.variant)); // prettier-ignore
	const white = state.players[players.WHITE]!;
	const black = state.players[players.BLACK]!;
	const isEngineGame = white.type === 'engine' || black.type === 'engine';

	const metadata: RecordMetaData = {
		Event: `${state.rated ? 'Rated' : 'Casual'} ${variantName} infinite chess game${isEngineGame ? ' against an engine' : ''}`,
		Site: urlUtils.getAbsoluteGameUrl(game_id),
		GameId: uuid.base10ToBase62(game_id),
		White: getEnglishName(white),
		Black: getEnglishName(black),
	};
	// Guests and engines have no row, so no ID or rating.
	const rows = playerGamesManager.getOfGame(game_id, ['player_number', 'user_id']);
	for (const { player_number, user_id } of rows) {
		const color = player_number === players.WHITE ? 'White' : 'Black';
		const participant = player_number === players.WHITE ? white : black;
		metadata[`${color}ID`] = uuid.base10ToBase62(user_id);
		if ('rating' in participant && participant.rating)
			metadata[`${color}Elo`] = metadatautil.getFormattedElo(participant.rating);
		const change = ratingChanges?.[player_number as Player];
		if (change !== undefined)
			metadata[`${color}RatingDiff`] = metadatautil.getWhiteBlackRatingDiff(change);
	}
	return metadata;
}

/** A participant's name in ICN metadata. `playername.ts` derives the one shown to viewers. */
function getEnglishName(participant: Participant): string {
	switch (participant.type) {
		case 'player':
			return participant.username;
		case 'guest':
			return metadatautil.GUEST_NAME_ICN_METADATA;
		case 'deleted':
			return metadatautil.DELETED_NAME_ICN_METADATA;
		case 'engine':
			return engineregistry.getEnglishName(participant.engine, participant.strengthLevel);
	}
}

// Exports ---------------------------------------------------------------------

export default {
	resolveParticipantColor,
	produceStaticState,
	readRatingChanges,
	decodeConclusion,
	produceGameState,
};
