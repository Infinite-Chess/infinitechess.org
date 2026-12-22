// scripts/screenshot.ts

/**
 * Screenshots a page as the server renders it, without a server running: fetched through the app
 * in-process on the dev database, optionally signed in as a seeded dev account, its assets pointed
 * at the built `dist/client`. Its scripts run, but nothing they fetch or receive over the socket
 * appears. `--click` first clicks the element its selector matches.
 *
 * Needs `npm run build` and Chrome. Usage:
 *   npx tsx scripts/screenshot.ts <path> [--as=<dev account>] [--click=<selector>] [--light]
 */

import fs from 'node:fs';
import path from 'node:path';
import request from 'supertest';

import variantcache from '../src/shared/chess/variants/variantcache.js';

import app from '../src/server/app.js';
import databaseInit from '../src/server/database/databaseInit.js';

import capture from './lib/capture.js';

// Constants -------------------------------------------------------------------

/** Every seeded dev account's password (setupDev.ts). */
const DEV_PASSWORD = '1';
/** Where screenshots are written: gitignored. */
const OUT_DIR = path.resolve('sandbox/screenshots');
/** The built client, which the page's site-root links are pointed into. */
const ASSETS = path.resolve('dist/client');
/** Wide enough for the site's desktop layouts. */
const WIDTH = 1440;
/** Tall enough for the pages that size themselves to the window, like the game page. */
const WINDOW_HEIGHT = 1000;
/** The headers the server requires of a request reaching it through Cloudflare, as testRequest.ts sets them. */
const HEADERS = { 'X-Forwarded-Proto': 'https', 'User-Agent': 'screenshot' };

// Arguments -------------------------------------------------------------------

const [pagePath] = process.argv.slice(2).filter((arg) => !arg.startsWith('--'));
/** A `--name=value` flag's value, if given. */
const flag = (name: string): string | undefined => process.argv.find((arg) => arg.startsWith(`--${name}=`))?.slice(`--${name}=`.length); // prettier-ignore
if (pagePath === undefined) {
	console.error('Usage: npx tsx scripts/screenshot.ts <path> [--as=<dev account>] [--click=<selector>] [--light]'); // prettier-ignore
	process.exit(1);
}
const account = flag('as');
const selector = flag('click');
const theme = process.argv.includes('--light') ? 'light' : 'dark';

// Render ----------------------------------------------------------------------

databaseInit.buildSchema();
await variantcache.loadAllVariants();
let cookie = '';
if (account !== undefined) {
	const login = await request(app).post('/api/auth').set(HEADERS).send({ username: account, password: DEV_PASSWORD }); // prettier-ignore
	if (login.status !== 200) throw Error(`Couldn't sign in as ${account}: ${login.text}`);
	cookie = (login.headers['set-cookie'] as unknown as string[]).map((c) => c.split(';')[0]).join('; '); // prettier-ignore
}
const page = await request(app).get(pagePath).set(HEADERS).set('Cookie', cookie).set('Sec-Fetch-Mode', 'navigate').set('Accept', 'text/html'); // prettier-ignore
if (page.status >= 400) console.warn(`The page answered ${page.status}.`);

// A failed click shows its error in place of the page.
const click = selector === undefined ? '' : `<script>addEventListener('load', () => { try { document.querySelector(${JSON.stringify(selector)}).click(); } catch (error) { document.body.textContent = error; } })</script>`; // prettier-ignore
// The page's site-root links, made files; and the theme saved before the page's own script reads it.
const html = page.text
	.replace(/(href|src)="\/(?!\/)/g, `$1="file://${ASSETS}/`)
	.replace('<head>', `<head><script>localStorage.setItem('color-scheme', '${theme}')</script>`)
	.concat(click);

fs.mkdirSync(OUT_DIR, { recursive: true });
const name = pagePath.replace(/\W+/g, '_').replace(/^_|_$/g, '') || 'index';
const htmlPath = path.join(OUT_DIR, `${name}.html`);
const pngPath = path.join(OUT_DIR, `${name}.png`);
fs.writeFileSync(htmlPath, html);
capture.capture(htmlPath, pngPath, WIDTH, WINDOW_HEIGHT);
console.log(pngPath);
process.exit(0);
