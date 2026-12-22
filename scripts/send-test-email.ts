// scripts/send-test-email.ts

/**
 * Sends one of the user-facing emails to any address, for checking its templates in a real
 * inbox. Uses the .env's SES credentials, so it really sends. A link's token is a placeholder, so
 * the link renders like a real one but leads nowhere. Nothing is written to the database.
 * With `--screenshot`, it sends nothing: it screenshots the email instead, with headless Chrome.
 *
 * Usage:
 *   npx tsx scripts/send-test-email.ts <verify|reset|changed|ban|warning> <to> [lang] [--screenshot]
 */

import fs from 'node:fs';
import path from 'node:path';

import mailer from '../src/server/utility/mailer.js';
import urlUtils from '../src/server/utility/urlUtils.js';
import emailService from '../src/server/utility/emailService.js';
import translationLoader from '../src/server/config/translationLoader.js';

import capture from './lib/capture.js';

// Constants -------------------------------------------------------------------

const PLACEHOLDER_TOKEN = 'test-email-placeholder-token';
const RESET_URL = `${urlUtils.getAppBase()}/reset-password/${PLACEHOLDER_TOKEN}`;
/** Where screenshots are written: gitignored. */
const OUT_DIR = path.resolve('sandbox/screenshots');
/** The 600px email card plus a margin around it, as an inbox shows it. */
const EMAIL_WIDTH = 660;
/** Shorter than any email, so none is stretched. */
const WINDOW_HEIGHT = 100;

/** Sends each email kind to `to`, in `lang`. The fair-play emails are English only. */
const SENDERS: Record<string, (to: string, lang: string) => Promise<void>> = {
	verify: (to, lang) =>
		emailService.sendEmailConfirmation(to, 'TestUser', PLACEHOLDER_TOKEN, lang),
	reset: (to, lang) => emailService.sendPasswordResetEmail(to, RESET_URL, lang),
	changed: (to, lang) => emailService.sendPasswordChangedEmail(to, lang),
	ban: (to) => emailService.sendFairPlayBanEmail(to, 'TestUser'),
	warning: (to) => emailService.sendFairPlayWarningEmail(to, 'TestUser'),
};

// Arguments -------------------------------------------------------------------

const screenshot = process.argv.includes('--screenshot');
const [kind, to, lang = 'en-US'] = process.argv.slice(2).filter((arg) => !arg.startsWith('--'));
const sender = kind !== undefined && Object.hasOwn(SENDERS, kind) ? SENDERS[kind] : undefined;
if (sender === undefined || to === undefined) {
	console.error('Usage: npx tsx scripts/send-test-email.ts <verify|reset|changed|ban|warning> <to> [lang] [--screenshot]'); // prettier-ignore
	process.exit(1);
}

// Send ------------------------------------------------------------------------

translationLoader.load();
if (screenshot) {
	mailer.send = async (_type, options): Promise<boolean> => {
		fs.mkdirSync(OUT_DIR, { recursive: true });
		const htmlPath = path.join(OUT_DIR, `email-${kind}.html`);
		// Mail clients drop the browser's default body margin; so does the capture.
		fs.writeFileSync(htmlPath, `<style>body { margin: 0; }</style>${options.html}`);
		capture.capture(htmlPath, path.join(OUT_DIR, `email-${kind}.png`), EMAIL_WIDTH, WINDOW_HEIGHT); // prettier-ignore
		return true;
	};
}
await sender(to, lang);
// emailService prints any failure itself; only a sent email is logged with SES's message id.
if (screenshot) console.log(path.join(OUT_DIR, `email-${kind}.png`));
else console.log(`Done. If sent, the ${kind} email has a line in logs/sentEmailsLog.txt.`);
