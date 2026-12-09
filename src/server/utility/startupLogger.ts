// src/server/utility/startupLogger.ts

/**
 * This module logs server startup and shutdown events to a log file.
 */

import fs from 'fs';
import path from 'path';

import logEvents from './logEvents.js';
import requestContext from './requestContext.js';

// API -------------------------------------------------------------------------

/** Logs a server startup entry to logs/startupLog.txt. */
function started(): void {
	writeStartupLog('🟢 Server started');
}

/**
 * Logs a server shutdown entry to logs/startupLog.txt.
 * Uses synchronous I/O so the write completes before process.exit().
 * @param signal - The signal that triggered the shutdown (e.g. 'SIGTERM').
 */
function stopped(signal: string): void {
	writeStartupLog(`🔴 Server stopped (${signal})`);
}

// Helpers ---------------------------------------------------------------------

/** Writes an entry to logs/startupLog.txt, prefixed like every other log's so it's trimmed alike. */
function writeStartupLog(message: string): void {
	const prefix = logEvents.formatEntryPrefix(new Date(), requestContext.REQUEST_ID_PLACEHOLDER);
	const line = `${prefix}${message}. PID: ${process.pid}\n`;
	try {
		fs.mkdirSync(logEvents.LOGS_DIR, { recursive: true });
		fs.appendFileSync(path.join(logEvents.LOGS_DIR, 'startupLog.txt'), line);
	} catch (err) {
		console.error('Failed to write to startupLog.txt:', err);
	}
}

// Exports ---------------------------------------------------------------------

export default { started, stopped };
