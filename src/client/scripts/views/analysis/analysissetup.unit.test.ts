// src/client/scripts/views/analysis/analysissetup.unit.test.ts

/**
 * Catches a pasted or saved position being built, or its ICN read, a second time to load it onto
 * the analysis board. The page around the real setup and loader is stubbed.
 */

import type { GameFile } from '../../../../shared/chess/logic/gamefile.js';
import type { LoadOptions } from '../../game/chess/gameslot.js';
import type { PrebuiltSource } from '../../board/variantselector/variantselector.js';

import { it, expect, vi, afterEach } from 'vitest';

import gamefile from '../../../../shared/chess/logic/gamefile.js';
import icnimport from '../../../../shared/chess/logic/icn/icnimport.js';
import icnconverter from '../../../../shared/chess/logic/icn/icnconverter.js';
import gameformulator from '../../../../shared/chess/game/gameformulator.js';

import analysissetup from './analysissetup.js';

/** What the stubs below read and record. Hoisted above the mocks that use it. */
const page = vi.hoisted(() => ({
	/** Accepts the current selection, as a paste or a picked save does. */
	commit: undefined as (() => void) | undefined,
	custom: undefined as unknown,
	loads: [] as LoadOptions[],
}));

vi.mock('../../board/variantselector/variantselector.js', () => ({
	default: {
		initVariantGroupDropdown: (config: { onCommit: () => void }) =>
			(page.commit = config.onCommit),
		initIcnValidation: () => {},
		getSelection: () => ({ kind: 'icn' }),
		getCustomPosition: () => page.custom,
		snapshotAccepted: () => {},
	},
}));
vi.mock('../../board/variantselector/modifierselector.js', () => ({
	default: { initModifierSelector: () => {}, getGameModifiers: () => [] },
}));
vi.mock('../../game/chess/gamesession.js', () => ({
	default: {
		isLoading: () => false,
		loadGame: (options: LoadOptions) => page.loads.push(options),
	},
}));
vi.mock('../../game/chess/gameslot.js', () => ({ default: { getGamefile: () => undefined } }));
vi.mock('../../components/toast.js', () => ({ default: {} }));
vi.mock('../../util/docutil.js', () => ({ default: {} }));
vi.mock('../../util/servertime.js', () => ({ default: { now: () => 0 } }));
vi.mock('./gui/guianalysisview.js', () => ({ default: {} }));

afterEach(() => vi.restoreAllMocks());

it.each(['icn', 'options'] as const)(
	'loads the very game judging an accepted %s built',
	async (kind) => {
		const longFormat = icnconverter.ShortToLong_Format(
			'w K5,1|R1,1|P2,2|k5,8|r8,8|p7,7 2,2>2,3',
		);
		const options = icnimport.variantOptionsFromLongFormat(longFormat);
		const judged: GameFile = await gameformulator.constructGameFromLongFormat(longFormat, 0);
		const source: PrebuiltSource = kind === 'icn' ? { kind, longFormat } : { kind, options };
		page.custom = { gamefile: judged, source };
		page.loads = [];

		vi.stubGlobal('document', { addEventListener: () => {} });
		analysissetup.init();
		const build = vi.spyOn(gamefile, 'initGameFile');
		const read = vi.spyOn(icnconverter, 'ShortToLong_Format');
		page.commit!();
		await new Promise((resolve) => setTimeout(resolve)); // Lets a load that builds first get there.

		expect(page.loads).toHaveLength(1);
		expect(page.loads[0]).toMatchObject({ kind: 'prebuilt' });
		expect((page.loads[0] as { gamefile: GameFile }).gamefile).toBe(judged);
		expect(build).not.toHaveBeenCalled();
		expect(read).not.toHaveBeenCalled();
	},
);
