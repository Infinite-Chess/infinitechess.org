// src/server/api/adminToolsAPI.ts

/**
 * The admin panel's tools, one endpoint each: logging a member out, deleting their account,
 * banning or unbanning an email, erasing a game's chat, and refreshing the contributors list.
 * Each answers with what actually happened, and each action taken is recorded to the adminActions
 * log. The email and game tools each have a read-only preview of what they'd act on, which their
 * confirmation shows. Any error reaches the error handler, which logs it.
 *
 * English only: only admins call it.
 */

import type { Request, Response } from 'express';
import type { Player } from '../../shared/chess/util/typeutil.js';
import type { MemberRecord } from '../database/memberManager.js';

import * as z from 'zod';

import validators from '../../shared/util/validators.js';
import socketutil from '../../shared/util/socketutil.js';
import { players as p } from '../../shared/chess/util/typeutil.js';

import roles from '../auth/roles.js';
import adminLog from './adminLog.js';
import zodLogger from '../utility/zodLogger.js';
import activeGames from '../game/gamemanager/activeGames.js';
import contributors from './contributors.js';
import gamesManager from '../database/gamesManager.js';
import memberManager from '../database/memberManager.js';
import memberInfoUtil from '../auth/memberInfoUtil.js';
import socketRegistry from '../socket/socketRegistry.js';
import blacklistManager from '../database/blacklistManager.js';
import playerGamesManager from '../database/playerGamesManager.js';
import chatEntriesManager from '../database/chatEntriesManager.js';
import { getDeletedLabel } from '../utility/deletedLabel.js';
import refreshTokenManager from '../database/refreshTokenManager.js';
import deleteAccountController from '../controllers/deleteAccountController.js';

// Types -----------------------------------------------------------------------

/** The member an action targets. */
type TargetMember = Pick<MemberRecord, 'user_id' | 'username'>;

// Schemas ---------------------------------------------------------------------

/** Schema for validating the body of an account deletion. */
const DeleteBodySchema = z.strictObject({ reason: z.enum(memberManager.ADMIN_DELETE_REASONS) });

/** Schema for validating the body of an email tool. */
const EmailBodySchema = z.strictObject({
	email: z.string().refine((email) => validators.validateEmail(email) === validators.EmailValidationResult.Ok), // prettier-ignore
});

// Members ---------------------------------------------------------------------

/** `POST /api/admin/members/:userId/logout` — ends every session of a member. */
function logoutMember(req: Request, res: Response): void {
	const member = findTargetMember(req, res);
	if (member === undefined) return; // Response already sent
	refreshTokenManager.removeAllForUser(member.user_id);
	socketRegistry.closeAllOfMember(member.user_id, 1008, socketutil.CLOSURE_REASONS.LOGGED_OUT);
	succeed(req, res, `Logged out ${member.username} (${member.user_id}).`);
}

/** `POST /api/admin/members/:userId/delete` — deletes a member's account. Body: `{ reason }`. */
function deleteMember(req: Request, res: Response): void {
	const parseResult = DeleteBodySchema.safeParse(req.body);
	if (!parseResult.success) return sendInvalid(req, res, parseResult.error);
	const { reason } = parseResult.data;
	const member = findTargetMember(req, res);
	if (member === undefined) return; // Response already sent
	deleteAccountController.deleteAccount(member.user_id, reason);
	succeed(req, res, `Deleted ${member.username} (${member.user_id}) for "${reason}".`);
}

/**
 * The member the request names by `:userId`, if the admin outranks them.
 * Otherwise answers the request, and returns undefined.
 * @throws If a database error occurs.
 */
function findTargetMember(req: Request, res: Response): TargetMember | undefined {
	const user_id = Number(req.params['userId']);
	if (!Number.isInteger(user_id)) {
		res.status(400).json({ message: 'The request was invalid.' });
		return undefined;
	}
	const member = memberManager.getDataByCriteria(['user_id', 'username', 'roles'], 'user_id', user_id); // prettier-ignore
	if (member === undefined) {
		res.status(404).json({ message: `There is no member ${user_id}.` });
		return undefined;
	}
	return doesOutrank(req, res, member) ? member : undefined;
}

/** Whether the admin outranks a member. If not, answers the request. */
function doesOutrank(
	req: Request,
	res: Response,
	member: Pick<MemberRecord, 'username' | 'roles'>,
): boolean {
	const admin = memberInfoUtil.asAdmin(req.memberInfo);
	if (roles.areHigherInPriority(admin.roles, roles.parse(member.roles))) return true;
	res.status(403).json({ message: `Only someone who outranks ${member.username} can act on them.` }); // prettier-ignore
	return false;
}

// Emails ----------------------------------------------------------------------

/**
 * `POST /api/admin/emails/ban` — bans an email from registering. Body: `{ email }`.
 * Refused on a member's the admin doesn't outrank: a ban also blocks some of their account emails.
 */
function banEmail(req: Request, res: Response): void {
	const parseResult = EmailBodySchema.safeParse(req.body);
	if (!parseResult.success) return sendInvalid(req, res, parseResult.error);
	const { email } = parseResult.data;
	const member = memberManager.getDataByCriteria(['username', 'roles'], 'email', email.toLowerCase()); // prettier-ignore
	if (member !== undefined && !doesOutrank(req, res, member)) return; // Response already sent
	if (!blacklistManager.add(email, 'banned')) {
		res.status(409).json({ message: `That email was already blacklisted, for "${blacklistManager.getReason(email)}".` }); // prettier-ignore
		return;
	}
	succeed(req, res, 'Banned an email.');
}

/**
 * `POST /api/admin/emails/unban` — lifts an email's ban, whatever its reason. Body: `{ email }`.
 * Needs no rank: the owner's own email can bounce, and no one outranks them to lift it.
 */
function unbanEmail(req: Request, res: Response): void {
	const parseResult = EmailBodySchema.safeParse(req.body);
	if (!parseResult.success) return sendInvalid(req, res, parseResult.error);
	const { email } = parseResult.data;
	if (!blacklistManager.remove(email)) {
		res.status(404).json({ message: "That email wasn't blacklisted." });
		return;
	}
	succeed(req, res, 'Unbanned an email.');
}

/**
 * `POST /api/admin/emails/preview` — previews an email: whose account uses it, and whether it's
 * blacklisted. Body: `{ email }`.
 */
function previewEmail(req: Request, res: Response): void {
	const parseResult = EmailBodySchema.safeParse(req.body);
	if (!parseResult.success) {
		res.status(400).json({ message: "That isn't a valid email." });
		return;
	}
	const email = parseResult.data.email.toLowerCase();
	const owner = memberManager.getDataByCriteria(['user_id', 'username'], 'email', email);
	const reason = blacklistManager.getReason(email);
	const ownerText = owner ? `Belongs to ${owner.username} (#${owner.user_id}).` : 'No account uses it.'; // prettier-ignore
	const banText = reason === undefined ? 'Not blacklisted.' : `Blacklisted, for "${reason}".`;
	res.json({ message: `${ownerText} ${banText}` });
}

// Games -----------------------------------------------------------------------

/**
 * `POST /api/admin/games/:gameId/delete-chat` — erases a game's typed messages, leaving its
 * notices. Refused while the game is in memory: erasing rows renumbers what clients render by.
 */
function deleteChat(req: Request, res: Response): void {
	const game_id = Number(req.params['gameId']);
	if (!Number.isInteger(game_id)) {
		res.status(400).json({ message: 'The request was invalid.' });
		return;
	}
	const refusal = getChatRefusal(game_id);
	if (refusal !== undefined) {
		res.status(refusal.status).json({ message: refusal.message });
		return;
	}
	const erased = chatEntriesManager.removeMessagesOfGame(game_id);
	if (erased === 0) {
		res.status(404).json({ message: `Game ${game_id} has no chat messages.` });
		return;
	}
	succeed(req, res, `Deleted ${erased} chat messages of game ${game_id}.`);
}

/**
 * `POST /api/admin/games/:gameId/preview` — previews a game's chat for erasing: who played it, and
 * how many messages it holds.
 */
function previewGame(req: Request, res: Response): void {
	const game_id = Number(req.params['gameId']);
	if (!Number.isInteger(game_id)) {
		res.status(400).json({ message: "That isn't a numeric game id." });
		return;
	}
	const refusal = getChatRefusal(game_id);
	if (refusal !== undefined) {
		res.status(refusal.status).json({ message: refusal.message });
		return;
	}
	const messages = chatEntriesManager.countMessagesOfGame(game_id);
	res.json({ message: `${describePlayers(game_id)}. ${messages} chat message${messages === 1 ? '' : 's'}.` }); // prettier-ignore
}

/**
 * Why a game's chat can't be erased, if it can't: there's no such game, or it's still in memory,
 * where erasing rows would renumber what clients render by.
 * @throws If a database error occurs.
 */
function getChatRefusal(game_id: number): { status: number; message: string } | undefined {
	if (activeGames.getByID(game_id) !== undefined) return { status: 409, message: `Game ${game_id} is still in memory. Try again once both players have left it.` }; // prettier-ignore
	if (!gamesManager.isLogged(game_id)) return { status: 404, message: `There is no game ${game_id}.` }; // prettier-ignore
	return undefined;
}

/**
 * Who played a logged game, White first, like `Opponent9 vs Suspect`. Guests have no record.
 * @throws If a database error occurs.
 */
function describePlayers(game_id: number): string {
	const seats = playerGamesManager.getOfGame(game_id, ['player_number', 'user_id']);
	const nameOf = (player: Player): string => {
		const seat = seats.find((s) => s.player_number === player);
		return seat === undefined ? 'a guest' : (memberManager.getUsername(seat.user_id) ?? getDeletedLabel()); // prettier-ignore
	};
	return `${nameOf(p.WHITE)} vs ${nameOf(p.BLACK)}`;
}

// Maintenance -----------------------------------------------------------------

/** `POST /api/admin/contributors/refresh` — refetches the contributors list from GitHub. */
function refreshContributors(req: Request, res: Response): void {
	contributors.refresh();
	succeed(req, res, 'Refreshed the contributors list.');
}

// Responses -------------------------------------------------------------------

/** Records a done action to the adminActions log, and answers with what was done. */
function succeed(req: Request, res: Response, action: string): void {
	adminLog.record(memberInfoUtil.asAdmin(req.memberInfo), action);
	res.status(200).json({ message: action });
}

/** Answers a request whose body failed its schema. Our client only ever sends valid ones. */
function sendInvalid(req: Request, res: Response, error: z.ZodError): void {
	res.status(400).json({ message: 'The request was invalid.' });
	zodLogger.log(req.body, error, 'Invalid admin tool body.');
}

// Exports ---------------------------------------------------------------------

export default {
	// Members
	logoutMember,
	deleteMember,
	// Emails
	banEmail,
	unbanEmail,
	previewEmail,
	// Games
	deleteChat,
	previewGame,
	// Maintenance
	refreshContributors,
};
