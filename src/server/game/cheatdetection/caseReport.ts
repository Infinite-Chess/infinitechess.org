// src/server/game/cheatdetection/caseReport.ts

/**
 * Renders the alert an engine-assistance case sends the admins when it opens: who, and how
 * strongly, with a button to the case's review page, which holds its evidence.
 */

import type { CaseView } from './caseReview.js';
import type { AlertView } from '../../utility/emailTemplates.js';

import { formatDistanceStrict } from 'date-fns';

import jsutil from '../../../shared/util/jsutil.js';

import tconfig from '../../config/translationConfig.js';
import urlUtils from '../../utility/urlUtils.js';
import logEvents from '../../utility/logEvents.js';
import caseReview from './caseReview.js';
import bettingScore from './bettingScore.js';
import emailService from '../../utility/emailService.js';
import emailTemplates from '../../utility/emailTemplates.js';
import cheatCasesManager from '../../database/cheatCasesManager.js';
import translationLoader from '../../config/translationLoader.js';

// Reports ---------------------------------------------------------------------

/** Emails the admins that a case opened. A failure is logged, never thrown: the case is open regardless. */
function reportOpened(case_id: number): void {
	try {
		const caseView = caseReview.build(cheatCasesManager.get(case_id)!);
		void emailService.sendAlertToSelf('cheat-case', buildView(caseView));
	} catch (error) {
		void logEvents.addAndPrint(`Couldn't report opening cheat case ${case_id}: ${jsutil.getErrorMessage(error)}`, 'errLog'); // prettier-ignore
	}
}

/** A newly opened case as its alert. */
function buildView(caseView: CaseView): AlertView {
	const { record, atOpening, username, games } = caseView;
	// Reachable: an account can be deleted while its game awaits assessment.
	const name = username ?? translationLoader.getScript('shared', tconfig.DEFAULT_LANGUAGE).user_status.deleted_indicator; // prettier-ignore
	const runGames = games.filter((game) => game.beforeOpening).length - atOpening.start;
	// Only a run scoring above 1 opens a case, so it has a first game.
	const span = formatDistanceStrict(games[atOpening.start]!.playedAt, record.opened_at);
	return {
		title: `Engine Assistance Case: ${name}`,
		sections: [
			{
				kind: 'rows',
				rows: [
					{ label: 'Opened', value: emailTemplates.formatMoment(record.opened_at) },
					username === undefined
						? { label: 'Player', value: name }
						: { label: 'Player', value: `${username} (${record.user_id})`, link: urlUtils.getAbsoluteMemberUrl(username) }, // prettier-ignore
					{ label: 'Score', value: `${times(atOpening.logScore)} (case line ${times(bettingScore.CASE_LOG_SCORE)})` }, // prettier-ignore
					{ label: 'Over', value: `${runGames} rated game${runGames === 1 ? '' : 's'} (${span})` }, // prettier-ignore
				],
			},
			{ kind: 'button', label: 'Review Case', url: urlUtils.getAbsoluteCheatCaseUrl(record.case_id) }, // prettier-ignore
		],
	};
}

/** A natural-log score as the ratio it stands for, every digit: `1,056×`. */
function times(logScore: number): string {
	return `${Math.round(Math.exp(logScore)).toLocaleString('en-US')}×`;
}

// Exports ---------------------------------------------------------------------

export default { reportOpened };
