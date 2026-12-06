// scripts/lib/capture.ts

/**
 * Captures an HTML file as a PNG with headless Chrome, for the screenshot scripts. Chrome must be
 * installed at its default macOS location.
 */

import fs from 'node:fs';
import { execFileSync } from 'node:child_process';

// Constants -------------------------------------------------------------------

const CHROME = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const FLAGS = ['--headless=new', '--disable-gpu', '--hide-scrollbars', '--allow-file-access-from-files']; // prettier-ignore

// Functions -------------------------------------------------------------------

/** Screenshots `htmlPath` to `pngPath`, `width` pixels wide and as tall as its content. */
function capture(htmlPath: string, pngPath: string, width: number): void {
	const height = measureHeight(htmlPath, width);
	execFileSync(CHROME, [...FLAGS, `--window-size=${width},${height}`, `--screenshot=${pngPath}`, `file://${htmlPath}`], { stdio: 'ignore' }); // prettier-ignore
}

/**
 * How tall `htmlPath` renders at `width`: Chrome prints the DOM of a copy that writes its height into
 * its title, measured in a window too short to stretch it.
 */
function measureHeight(htmlPath: string, width: number): number {
	const probePath = htmlPath.replace(/\.html$/, '.probe.html');
	fs.writeFileSync(probePath, `${fs.readFileSync(htmlPath, 'utf8')}<script>addEventListener('load', () => (document.title = 'height:' + document.documentElement.scrollHeight))</script>`); // prettier-ignore
	const dom = execFileSync(CHROME, [...FLAGS, `--window-size=${width},100`, '--dump-dom', `file://${probePath}`], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }); // prettier-ignore
	fs.rmSync(probePath);
	const height = Number(/<title>height:(\d+)<\/title>/.exec(dom)?.[1]);
	if (!height) throw Error(`Couldn't measure ${htmlPath}'s height.`);
	return height;
}

// Exports ---------------------------------------------------------------------

export default { capture };
