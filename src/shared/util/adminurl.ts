// src/shared/util/adminurl.ts

/**
 * The `/admin/:panel` and `/admin/engine-assistance/:caseId` page URLs, built in one place. Its
 * router registers the same paths.
 */

// Functions -------------------------------------------------------------------

/** Builds a panel's `/admin/:panel` URL, by its name. */
function getPanelUrl(name: string): string {
	return `/admin/${name}`;
}

/** Builds an engine-assistance case's `/admin/engine-assistance/:caseId` URL. */
function getCheatCaseUrl(case_id: number): string {
	return `/admin/engine-assistance/${case_id}`;
}

// Exports ---------------------------------------------------------------------

export default {
	getPanelUrl,
	getCheatCaseUrl,
};
