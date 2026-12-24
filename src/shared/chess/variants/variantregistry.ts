// src/shared/chess/variants/variantregistry.ts

/**
 * Master registry of all variants.
 *
 * Pairs each {@link VariantCode} with its display name, group, and the dynamic
 * import that loads its script.
 *
 * Existing groups are: Standard, Horde, 4D, and Showcase.
 */

import type { VariantCode } from '../util/variantcodes.js';
import type { VariantModule } from '../logic/variantmodule.js';
import type { ScriptTranslations } from '../../types/script-translations.js';

import { VARIANT_CODES } from '../util/variantcodes.js';

// Types -----------------------------------------------------------------------

/** All valid variant group names. Does not include custom variants. */
export type VariantGroup = 'standard' | 'horde' | '4D' | 'showcase';

export type VariantInfo = {
	group: VariantGroup;
	code: VariantCode;
};

/** Entry in the variant registry. */
type VariantRegistryEntry = {
	/** The variant's group categorization. */
	group: VariantGroup;
	/**
	 * The English display name. Kept for ICN metadata
	 * serialization; display labels come from t.shared.variants.
	 */
	name: string;
	/** Dynamically imports the script for this variant. */
	loadVariant: () => Promise<VariantModule>;
	/** If true, the variant is excluded from variant-selection UI (e.g. deleted variants kept for notation support). */
	hidden?: true;
};

// Variant Group Registry ------------------------------------------------------

/** The SVG symbol each variant group is shown by, in display order. */
const VARIANT_GROUP_ICONS: Record<VariantGroup | 'custom', string> = {
	standard: 'svg-pawn',
	horde: 'svg-keypad',
	'4D': 'svg-tesseract',
	showcase: 'svg-trophy',
	custom: 'svg-wrench',
};

/**
 * What a custom position is named in notation. Hardcoded like every
 * {@link VariantRegistryEntry.name}: notation never translates.
 */
const CUSTOM_ENGLISH_NAME = 'Custom Variant';

// Variant Registry ------------------------------------------------------------

const REGISTRY = {
	// ---- Standard ----
	Classical: {
		group: 'standard',
		name: 'Classical',
		loadVariant: () => import('./variant_scripts/variants/var_classical.js'),
	},
	Core: {
		group: 'standard',
		name: 'Core',
		loadVariant: () => import('./variant_scripts/variants/var_core.js'),
	},
	Standarch: {
		group: 'standard',
		name: 'Standarch',
		loadVariant: () => import('./variant_scripts/variants/var_standarch.js'),
	},
	Space_Classic: {
		group: 'standard',
		name: 'Space Classic',
		loadVariant: () => import('./variant_scripts/variants/var_spaceclassic.js'),
	},
	CoaIP: {
		group: 'standard',
		name: 'Chess on an Infinite Plane',
		loadVariant: () => import('./variant_scripts/variants/var_coaip.js'),
	},
	Space: {
		group: 'standard',
		name: 'Space',
		loadVariant: () => import('./variant_scripts/variants/var_space.js'),
	},
	Obstocean: {
		group: 'standard',
		name: 'Obstocean',
		loadVariant: () => import('./variant_scripts/variants/var_obstocean.js'),
	},
	Chess: {
		group: 'standard',
		name: 'Chess',
		loadVariant: () => import('./variant_scripts/variants/var_chess.js'),
	},
	Confined_Classical: {
		group: 'standard',
		name: 'Confined Classical',
		loadVariant: () => import('./variant_scripts/variants/var_confinedclassical.js'),
	},
	Classical_Plus: {
		group: 'standard',
		name: 'Classical+',
		loadVariant: () => import('./variant_scripts/variants/var_classicalplus.js'),
	},
	Pawndard: {
		group: 'standard',
		name: 'Pawndard',
		loadVariant: () => import('./variant_scripts/variants/var_pawndard.js'),
	},
	Knightline: {
		group: 'standard',
		name: 'Knightline',
		loadVariant: () => import('./variant_scripts/variants/var_knightline.js'),
	},
	Palace: {
		group: 'standard',
		name: 'Palace',
		loadVariant: () => import('./variant_scripts/variants/var_palace.js'),
	},
	CoaIP_HO: {
		group: 'standard',
		name: 'Chess on an Infinite Plane - Huygens Option',
		loadVariant: () => import('./variant_scripts/variants/var_coaipho.js'),
	},
	CoaIP_RO: {
		group: 'standard',
		name: 'Chess on an Infinite Plane - Roses Option',
		loadVariant: () => import('./variant_scripts/variants/var_coaipro.js'),
	},
	CoaIP_NO: {
		group: 'standard',
		name: 'Chess on an Infinite Plane - Knightriders Option',
		loadVariant: () => import('./variant_scripts/variants/var_coaipno.js'),
	},
	// Deleted variants, kept to support pasting old game notation.
	Knighted_Chess: {
		group: 'standard',
		name: 'Knighted Chess',
		loadVariant: () => import('./variant_scripts/variants/var_knightedchess.js'),
		hidden: true,
	},
	Abundance: {
		group: 'standard',
		name: 'Abundance',
		loadVariant: () => import('./variant_scripts/variants/var_abundance.js'),
		hidden: true,
	},
	Amazon_Chandelier: {
		group: 'standard',
		name: 'Amazon Chandelier',
		loadVariant: () => import('./variant_scripts/variants/var_amazonchandelier.js'),
		hidden: true,
	},
	Containment: {
		group: 'standard',
		name: 'Containment',
		loadVariant: () => import('./variant_scripts/variants/var_containment.js'),
		hidden: true,
	},
	// ---- Horde ----
	Pawn_Horde: {
		group: 'horde',
		name: 'Pawn Horde',
		loadVariant: () => import('./variant_scripts/variants/var_pawnhorde.js'),
	},
	// ---- 4D ----
	'4x4x4x4_Chess': {
		group: '4D',
		name: '4×4×4×4 Chess',
		loadVariant: () => import('./variant_scripts/variants/var_4x4x4x4chess.js'),
	},
	'5D_Chess': {
		group: '4D',
		name: '5D Chess',
		loadVariant: () => import('./variant_scripts/variants/var_5dchess.js'),
	},
	// ---- Showcase ----
	Omega: {
		group: 'showcase',
		name: 'Omega',
		loadVariant: () => import('./variant_scripts/variants/var_omega.js'),
	},
	Omega_Squared: {
		group: 'showcase',
		name: 'Omega^2',
		loadVariant: () => import('./variant_scripts/variants/var_omegasquared.js'),
	},
	Omega_Cubed: {
		group: 'showcase',
		name: 'Omega^3',
		loadVariant: () => import('./variant_scripts/variants/var_omegacubed.js'),
	},
	Omega_Fourth: {
		group: 'showcase',
		name: 'Omega^4',
		loadVariant: () => import('./variant_scripts/variants/var_omegafourth.js'),
	},
} satisfies Record<VariantCode, VariantRegistryEntry>;

// Functions -------------------------------------------------------------------

/** Returns the id for the icon of the given variant group. */
function getGroupIconId(group: VariantGroup | 'custom'): string {
	return VARIANT_GROUP_ICONS[group];
}

/**
 * Resolves a variant string (English name or code) sourced from metadata into a {@link VariantCode}.
 * Warns if the variant is not recognized.
 * @param variantName - May be hand-crafted (a seek's ICN), so inherited keys mustn't match.
 */
function resolveCode(variantName: string | undefined): VariantCode | undefined {
	if (variantName === undefined) return undefined;
	// Direct code match
	if (Object.hasOwn(REGISTRY, variantName)) return variantName as VariantCode;
	// Search by English display name
	for (const [code, variantEntry] of Object.entries(REGISTRY) as [
		VariantCode,
		VariantRegistryEntry,
	][]) {
		if (variantEntry.name === variantName) return code;
	}
	console.warn(`Variant "${variantName}" is not recognized.`);
	return undefined;
}

/**
 * Returns the English name of the given variant code, for metadata and notation.
 * Use {@link getDisplayName} for anything a user reads.
 * @param variantCode - The variant code to look up. Null for a custom position.
 */
function getEnglishName(variantCode: VariantCode | null): string {
	return variantCode ? REGISTRY[variantCode].name : CUSTOM_ENGLISH_NAME;
}

/**
 * Returns the translated name a variant is shown by.
 * @param variantCode - The variant code to look up. Null for a custom position.
 */
function getDisplayName(
	variantCode: VariantCode | null,
	sharedT: ScriptTranslations['shared'],
): string {
	return variantCode
		? sharedT.variants[variantCode]
		: sharedT.variant_groups.custom.display_label;
}

/** Returns the group of the given variant code. */
function getGroup(variantCode: VariantCode): VariantGroup {
	return REGISTRY[variantCode].group;
}

/** Returns the dynamic import function for the given variant code. */
function getLoader(variantCode: VariantCode): () => Promise<VariantModule> {
	return REGISTRY[variantCode].loadVariant;
}

/**
 * Returns all variant groups in display order, each with their icon and the list
 * of non-hidden variant codes belonging to that group. The custom group has none.
 * Used for SSR'ing the variant selector.
 */
function getGroupsWithVariants(): {
	group: VariantGroup | 'custom';
	iconId: string;
	variants: VariantCode[];
}[] {
	const groups = Object.keys(VARIANT_GROUP_ICONS) as (keyof typeof VARIANT_GROUP_ICONS)[];
	return groups.map((group) => ({
		group,
		iconId: getGroupIconId(group),
		variants: getVariantsForGroup(group),
	}));
}

/** Returns all non-hidden variant codes belonging to the given group, in registry order. */
function getVariantsForGroup(group: VariantGroup | 'custom'): VariantCode[] {
	return VARIANT_CODES.filter((code) => {
		const entry = REGISTRY[code] as VariantRegistryEntry;
		return entry.group === group && !entry.hidden;
	});
}

// Exports ---------------------------------------------------------------------

export default {
	getGroupIconId,
	resolveCode,
	getEnglishName,
	getDisplayName,
	getGroup,
	getLoader,
	getGroupsWithVariants,
};
