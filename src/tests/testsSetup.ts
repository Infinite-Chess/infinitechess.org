// src/tests/testsSetup.ts

/**
 * Runs inside every test process, before each test file: silences console output,
 * stubs the log functions so tests never write log files, and makes password hashing cheap.
 */

import bcrypt from 'bcrypt';
import { vi, afterAll } from 'vitest';

import logEvents from '../server/utility/logEvents.js';

// Stop Console Bloat
// Store the original functions so we can restore them after
const originalLog = console.log;
const originalError = console.error;
const originalWarn = console.warn;
// Redirect console functions to empty functions
console.log = vi.fn();
console.error = vi.fn();
console.warn = vi.fn();

// The replacements below are plain assignments. A test calling vi.restoreAllMocks() would undo a
// spy, and a module mock goes on silently doing nothing once what it names is renamed.

// Only the file-writing log functions, so tests never touch logs/.
logEvents.add = async () => {};
logEvents.addAndPrint = async () => {};

// Hash at bcrypt's minimum cost; PASSWORD_SALT_ROUNDS spends ~120 ms per test user.
const bcryptHash = bcrypt.hash.bind(bcrypt);
bcrypt.hash = (data: string | Buffer) => bcryptHash(data, 4);

// Restore console functions after tests finish so Vitest can print the summary
afterAll(() => {
	console.log = originalLog;
	console.error = originalError;
	console.warn = originalWarn;
});
