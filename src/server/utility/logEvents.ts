// src/server/utility/logEvents.ts

/**
 * The server's log files: writes each entry to the right file, in the order it was logged,
 * and expires entries older than {@link LOG_RETENTION_MS}. (The trigger entries themselves are
 * written by reqLogger.ts for HTTP and socketLogger.ts for websockets.)
 *
 * Each entry is tagged with the correlation ID of the trigger that caused it:
 * 'R…' = an HTTP request, 'W…' = an incoming websocket message (see
 * requestContext.ts). Every entry one trigger produces — across ALL log files —
 * shares its ID. The trigger's own entry is in reqLog/ (R) or wsInLog/ (W).
 *
 * An entry timestamped well after its trigger is a DEFERRED effect, fired by a
 * timer the trigger scheduled. An all-dashes ID means no request caused the
 * entry: startup, scheduled tasks, network-initiated closes.
 *
 * Don't confuse correlation IDs with socket IDs (`of ID "..."`), which tie a
 * CONNECTION's messages together rather than one trigger's effects.
 */

import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'node:url';
import { promises as fsPromises } from 'fs';
import { format, isValid, parse, startOfISOWeek } from 'date-fns';

import jsutil from '../../shared/util/jsutil.js';
import timeutil from '../../shared/util/timeutil.js';

import requestContext from './requestContext.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

// Constants -------------------------------------------------------------------

/** Untrusted text longer than this is cut down before it reaches a log entry. */
const MAX_LOGGED_TEXT_LENGTH = 2048;

/**
 * Control characters no log entry may contain verbatim: C0, DEL and C1, minus the
 * `\t`, `\n` and `\r` that trusted content legitimately uses. Logs are read in a
 * terminal, where a raw ESC from untrusted data would recolor it, clear it, or
 * overwrite text to hide a record.
 */
// eslint-disable-next-line no-control-regex
const UNSAFE_LOG_CHARACTERS = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F]/g;

/** Absolute path to the project-root `logs/` directory. */
const LOGS_DIR = path.join(__dirname, '..', '..', '..', 'logs');

/**
 * Base names of high-volume logs that rotate weekly into their own dir.
 * Everything else is one flat file at the {@link LOGS_DIR} root.
 */
const ROTATED_LOGS: readonly string[] = ['reqLog', 'wsInLog', 'wsOutLog'];

/** The date and time every entry starts with. */
const ENTRY_TIME_FORMAT = 'yyyy/MM/dd  HH:mm:ss';

/** How long a log entry is kept. */
const LOG_RETENTION_MS = timeutil.toMillis(180, 'days');

/** How often expired entries are cleaned up. */
const CLEANUP_INTERVAL_MS = timeutil.toMillis(24, 'hours');

// State -----------------------------------------------------------------------

/** Each log file's latest pending write. Chaining onto it keeps writes to one file from overlapping. */
const writeQueues = new Map<string, Promise<void>>();

// Text ------------------------------------------------------------------------

/**
 * Prepares untrusted, client-controlled text for a log entry: capped first, then
 * newline-escaped, so the cap counts the client's characters, not our escaping of them.
 *
 * The standard path for anything a client supplied. Reach for {@link truncate} or
 * {@link escapeLogNewlines} alone only where one of the two is deliberately unwanted.
 */
function escapeUntrusted(str: string): string {
	return escapeLogNewlines(truncate(str));
}

/**
 * Escapes `\r`/`\n` to their literal forms so a raw newline in untrusted,
 * client-controlled data can't end the entry early and forge another (log injection).
 *
 * Call on the untrusted value alone, never the assembled entry, so trusted
 * multi-line content (e.g. stack traces) beside it stays readable.
 */
function escapeLogNewlines(str: string): string {
	return str.replace(/\r/g, '\\r').replace(/\n/g, '\\n');
}

/**
 * Caps untrusted text at {@link MAX_LOGGED_TEXT_LENGTH}, marking how much was cut,
 * so one client-supplied string can't bloat a log file.
 *
 * Call BEFORE escaping, so the cap counts the client's own characters, and on the
 * untrusted value alone, never the assembled entry, so the rest of it survives a cut.
 */
function truncate(str: string): string {
	if (str.length <= MAX_LOGGED_TEXT_LENGTH) return str;
	const omitted = str.length - MAX_LOGGED_TEXT_LENGTH;
	return `${str.slice(0, MAX_LOGGED_TEXT_LENGTH)}…[truncated, ${omitted} more chars]`;
}

// Writing ---------------------------------------------------------------------

/**
 * Logs an entry to the named log, and prints it to the console: errLog's to the error stream.
 * @param logName - The base name of the log file, without the `.txt` extension.
 */
async function addAndPrint(message: string, logName: string): Promise<void> {
	// Sanitized here too — the console is a terminal, and `add` can't reach what it prints.
	// Sanitizing the same text twice is a no-op; the first pass leaves nothing to escape.
	const sanitized = sanitizeLogText(message);
	if (logName === 'errLog') console.error(sanitized);
	else console.log(sanitized); // Prevents non error logs from going to PM2's error logs.

	await add(sanitized, logName);
}

/**
 * Logs an entry to the named log, after every entry logged to it before.
 * @param logName - The base name of the log file, without the `.txt` extension.
 */
async function add(message: string, logName: string): Promise<void> {
	// Tag the entry with the ID of the request/socket-message that triggered
	// it, if any, so all entries it produced (across files) can be joined.
	const requestID = requestContext.getID() ?? requestContext.REQUEST_ID_PLACEHOLDER;
	const entry = `${formatEntryPrefix(new Date(), requestID)}${sanitizeLogText(message)}\n`;
	const filePath = resolveLogPath(logName);
	await enqueueWrite(filePath, async () => {
		fs.mkdirSync(path.dirname(filePath), { recursive: true });
		await fsPromises.appendFile(filePath, entry);
	});
}

/** The prefix every entry starts with. {@link getEntryTime} recognises it by rebuilding it. */
function formatEntryPrefix(time: Date, requestID: string): string {
	return `${format(time, ENTRY_TIME_FORMAT)}  ${requestID}   `;
}

/**
 * Renders control characters inert as their `\uXXXX` form. Applied to every entry
 * at the sink, so no caller can forget it, and whitespace-only escaping stays a
 * separate, opt-in concern — see {@link escapeLogNewlines}.
 */
function sanitizeLogText(str: string): string {
	return str.replace(
		UNSAFE_LOG_CHARACTERS,
		(char) => `\\u${char.charCodeAt(0).toString(16).padStart(4, '0')}`,
	);
}

/**
 * The absolute path an entry goes to: its log's one file, or a rotated log's file for this week.
 * @param logName - The base name of the log file, without the `.txt` extension.
 */
function resolveLogPath(logName: string): string {
	if (!ROTATED_LOGS.includes(logName)) return path.join(LOGS_DIR, `${logName}.txt`);

	const bucketDate = format(startOfISOWeek(new Date()), 'yyyy-MM-dd'); // ISO weeks start on Monday.
	return path.join(LOGS_DIR, logName, `${bucketDate}.txt`);
}

/**
 * Runs a write once every earlier write to the same file has finished.
 * A failed write is printed, never thrown, so it can't stall the writes queued behind it.
 */
function enqueueWrite(filePath: string, write: () => Promise<void>): Promise<void> {
	const queued = (writeQueues.get(filePath) ?? Promise.resolve())
		.then(write)
		.catch((err: unknown) => console.error('Error logging event:', err));
	writeQueues.set(filePath, queued);
	void queued.then(() => {
		if (writeQueues.get(filePath) === queued) writeQueues.delete(filePath);
	});
	return queued;
}

// Cleanup ---------------------------------------------------------------------

/** Cleans up expired entries now, then daily. */
function startCleanup(): void {
	cleanUp();
	setInterval(() => cleanUp(), CLEANUP_INTERVAL_MS);
}

/** Drops every log entry older than {@link LOG_RETENTION_MS}. */
function cleanUp(): void {
	const cutoff = Date.now() - LOG_RETENTION_MS;
	purgeRotatedLogs(cutoff);
	trimFlatLogs(cutoff);
}

/** Deletes each rotated log's weekly files last written before the cutoff. */
function purgeRotatedLogs(cutoff: number): void {
	for (const base of ROTATED_LOGS) {
		const dir = path.join(LOGS_DIR, base);
		let files: string[];
		try {
			files = fs.readdirSync(dir);
		} catch {
			continue; // Directory doesn't exist — nothing to purge.
		}
		for (const file of files) {
			if (!file.endsWith('.txt')) continue;
			const filePath = path.join(dir, file);
			try {
				if (fs.statSync(filePath).mtimeMs < cutoff) fs.unlinkSync(filePath);
			} catch (err: unknown) {
				const detail = jsutil.getErrorStack(err);
				void addAndPrint(`Error purging old log file '${filePath}': ${detail}`, 'errLog');
			}
		}
	}
}

/** Trims each flat log's entries from before the cutoff, queued behind its pending appends. */
function trimFlatLogs(cutoff: number): void {
	let files: string[];
	try {
		files = fs.readdirSync(LOGS_DIR);
	} catch {
		return; // Nothing has been logged yet.
	}
	for (const file of files) {
		if (!file.endsWith('.txt')) continue; // The rotated logs' directories.
		const filePath = path.join(LOGS_DIR, file);
		void enqueueWrite(filePath, () => trimFile(filePath, cutoff));
	}
}

/** Rewrites one flat log without its entries from before the cutoff, if it has any. */
async function trimFile(filePath: string, cutoff: number): Promise<void> {
	try {
		const contents = await fsPromises.readFile(filePath);
		const text = contents.toString('utf8');
		const trimmed = trimEntriesBefore(text, cutoff);
		if (trimmed === text) return;
		// Replaced whole by a rename, so a crash mid-write can't leave the log half-written.
		const tempPath = `${filePath}.tmp`;
		await fsPromises.writeFile(tempPath, trimmed);
		// Synchronous, so startupLogger's writes, which skip the queue, can't land between the two.
		// A file that grew since it was read is left for tomorrow's trim.
		if (fs.statSync(filePath).size !== contents.length) return fs.unlinkSync(tempPath);
		fs.renameSync(tempPath, filePath);
	} catch (err: unknown) {
		// Not awaited: if this is errLog itself, its append queues behind this very trim.
		void addAndPrint(`Error trimming old log file '${filePath}': ${jsutil.getErrorStack(err)}`, 'errLog'); // prettier-ignore
	}
}

/**
 * A log's text, cut right before its first entry at or after the cutoff. Fail-safe: a line
 * forged to look like a newer entry can only stop the cut early, and text in which no entry
 * is recognised is kept whole.
 */
function trimEntriesBefore(text: string, cutoff: number): string {
	const lines = text.split('\n');
	let hasExpiredEntry = false;
	for (let i = 0; i < lines.length; i++) {
		const time = getEntryTime(lines[i]!);
		if (time === undefined) continue; // A later line of a multi-line entry.
		if (time >= cutoff) return hasExpiredEntry ? lines.slice(i).join('\n') : text;
		hasExpiredEntry = true;
	}
	return hasExpiredEntry ? '' : text;
}

/**
 * When the entry a line starts was logged, or undefined if it starts none. Rebuilds the
 * line's prefix from its own date and request ID, so it follows any change to {@link formatEntryPrefix}.
 */
function getEntryTime(line: string): number | undefined {
	const time = parse(line.slice(0, ENTRY_TIME_FORMAT.length), ENTRY_TIME_FORMAT, new Date());
	if (!isValid(time)) return undefined;
	const requestID = line.slice(ENTRY_TIME_FORMAT.length).trimStart().split(' ', 1)[0]!;
	return line.startsWith(formatEntryPrefix(time, requestID)) ? time.getTime() : undefined;
}

// Exports ---------------------------------------------------------------------

export default {
	LOGS_DIR,
	// Text
	escapeUntrusted,
	escapeLogNewlines,
	truncate,
	// Writing
	addAndPrint,
	add,
	formatEntryPrefix,
	// Cleanup
	startCleanup,
	trimEntriesBefore, // Only its unit test calls it outside this module.
};
