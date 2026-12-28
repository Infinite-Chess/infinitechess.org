// src/client/scripts/views/game/tabnameflash.ts

/**
 * Flashes the tab name "YOUR MOVE" when it becomes your turn while you're in another tab,
 * and plays a reminder sound if you stay away.
 */

import timeutil from '../../../../shared/util/timeutil.js';

import gameslot from '../../game/chess/gameslot.js';
import gamesound from '../../board/gamesound.js';
import { GameBus } from '../../board/GameBus.js';
import gamesession from '../../game/chess/gamesession.js';

// Constants -------------------------------------------------------------------

/** Number of millis to wait before reminding us a 2nd time it's our move by playing a sound effect. */
const MOVE_SOUND_REMINDER_MS: number = timeutil.toMillis(20, 'seconds');

/** The original tab title, restored after flashing it. */
const ORIGINAL_TITLE: string = document.title;

/** How rapidly the tab title should flash "YOUR MOVE" */
const FLASH_INTERVAL_MS = 1500;

// State -----------------------------------------------------------------------

/** The timer that next flips the tab title between "YOUR MOVE" and the original. */
let flashTimeoutID: ReturnType<typeof setTimeout> | undefined;

/** The timer that plays the reminder sound. */
let reminderTimeoutID: ReturnType<typeof setTimeout> | undefined;

// Listeners -------------------------------------------------------------------

GameBus.addEventListener('game-loaded', () => updateAlert());
GameBus.addEventListener('moves-changed', () => updateAlert());
GameBus.addEventListener('game-concluded', () => stopAlert());
document.addEventListener('visibilitychange', () => {
	// Leaving on our turn doesn't alert us: we already know it's our move.
	if (!document.hidden) stopAlert();
});

// Functions -------------------------------------------------------------------

/** Alerts us if it's our turn and we're in another tab, else stops any alert. */
function updateAlert(): void {
	stopAlert();
	if (!document.hidden || !gameslot.isGameLive() || !gamesession.isItOurTurn()) return;
	flashTitle(true);
	reminderTimeoutID = setTimeout(() => gamesound.playSoundEffect('move'), MOVE_SOUND_REMINDER_MS);
}

/**
 * Sets the tab title, and a timer to flip it.
 * @param parity - If true, the title becomes "YOUR MOVE", otherwise it reverts to the original.
 */
function flashTitle(parity: boolean): void {
	document.title = parity ? t.game.your_move : ORIGINAL_TITLE;
	flashTimeoutID = setTimeout(() => flashTitle(!parity), FLASH_INTERVAL_MS);
}

/** Stops flashing, restoring the original tab title, and cancels the reminder sound. */
function stopAlert(): void {
	document.title = ORIGINAL_TITLE;
	clearTimeout(flashTimeoutID);
	clearTimeout(reminderTimeoutID);
}
