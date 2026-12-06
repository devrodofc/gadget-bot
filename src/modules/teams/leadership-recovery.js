import { randomUUID } from 'node:crypto';
import { DiscordAPIError, PermissionFlagsBits, PermissionsBitField, Routes } from 'discord.js';
import { isSnowflake } from '../../config/env.js';
import { immediateTransaction } from '../../database/transaction.js';
import { logger } from '../../services/logger.js';
import { managementMessage } from '../../templates/team-management.js';
import { assignedRoles, compareRoles } from './creation.js';
import { isUnprivilegedTeamRole } from './creation-rules.js';
import { createTeamCooldowns } from './cooldowns.js';
import { DeletionSafetyError } from './deletion-discord.js';
import { fetchGuildMember } from './member-presence.js';

export const recoveryPrefix = 'teams:access:';
export const leadershipGraceMs = 24 * 60 * 60 * 1_000;
const rejected = (error) => error instanceof DiscordAPIError && [400, 401, 403, 404].includes(error.status);
const stamp = (time) => new Date(time).toISOString();

export function createLeadershipRecovery(db, {
  guildId, rest, writer, deletion, botUserId, recruitmentRoleIds = [], checkTeamPrivacy, available, clock, audit, recordAbsence,
}) {
  const cooldowns = createTeamCooldowns(db);
  const tx = (run) => immediateTransaction(db, run);
  const find = db.prepare(`SELECT t.*, m.joined_at AS binding FROM teams t JOIN team_members m
    ON m.team_id = t.id AND m.guild_id = t.guild_id AND m.user_id = t.leader_id
    WHERE t.guild_id = ? AND t.leader_id = ? AND t.leadership_review_at IS NOT NULL`);
  const reviews = db.prepare(`SELECT leader_id FROM teams WHERE guild_id = ? AND state = 'active'
    AND leadership_review_until IS NOT NULL ORDER BY leadership_review_until, id`);
  const candidates = db.prepare(`SELECT user_id, joined_at FROM team_members WHERE guild_id = ? AND team_id = ? AND user_id <> ?
    ORDER BY joined_at, user_id`);
  const departed = db.prepare('SELECT 1 FROM team_member_departures WHERE guild_id = ? AND team_id = ? AND user_id = ? AND binding = ?');
  const pending = db.prepare('SELECT 1 FROM team_participation_operations WHERE guild_id = ? AND team_id = ?');
  const reservation = db.prepare('SELECT * FROM team_leadership_recoveries WHERE team_id = ?');
  const reserve = db.prepare(`INSERT INTO team_leadership_recoveries VALUES (?, ?, 'applying')
    ON CONFLICT (team_id) DO UPDATE SET id = excluded.id, state = 'applying' WHERE state = 'needs_review'`);
  const keep = db.prepare("UPDATE team_leadership_recoveries SET state = 'needs_review' WHERE team_id = ? AND id = ?");
  const release = db.prepare('DELETE FROM team_leadership_recoveries WHERE team_id = ? AND id = ?');
  const sharedRole = db.prepare(`SELECT 1 FROM team_recruitment_roles WHERE role_id = ?
    UNION ALL SELECT 1 FROM teams WHERE role_id = ? AND id <> ?`);
  const recordReturn = db.prepare(`UPDATE teams SET leadership_returned_at = ?, leadership_notice_pending = 0,
    leadership_version = leadership_version + 1 WHERE id = ?`);
  const resolve = db.prepare(`UPDATE teams SET leader_id = ?, leadership_review_at = NULL, leadership_review_until = NULL,
    leadership_returned_at = ?, leadership_abandoned = 0, leadership_notice_pending = 0, leadership_version = leadership_version + 1,
    updated_at = ? WHERE id = ?`);
  const remove = db.prepare('DELETE FROM team_members WHERE guild_id = ? AND team_id = ? AND user_id = ? AND joined_at = ?');
  const invalidate = db.prepare(`UPDATE team_invites SET state = 'CANCELLED', responded_at = ?
    WHERE guild_id = ? AND team_id = ? AND leader_id = ? AND state = 'PENDING'`);
  const pauseDeletion = db.prepare('UPDATE teams SET leadership_review_until = NULL, leadership_notice_pending = 0 WHERE id = ?');
  const general = db.prepare("SELECT channel_id FROM team_channels WHERE team_id = ? AND purpose = 'general'");

  const fetch = (user) => fetchGuildMember(rest, guildId, user);
  const current = (user) => find.get(guildId, user);
  const usable = (team) => available() && isSnowflake(team?.leader_id) && team.state === 'active' && Boolean(team.leadership_review_until);
  const same = (before, after) => after?.id === before.id && after.binding === before.binding &&
    after.leadership_version === before.leadership_version && after.role_id === before.role_id;
  const row = (team) => ({ team_id: team.id, user_id: team.leader_id, binding: team.leadership_review_at });
  const event = (team, kind, reason, details) => audit(row(team), team, kind, reason, details);

  function confirmReturn(server, user, joined, expected) {
    if (server !== guildId || !isSnowflake(user) || !Number.isFinite(joined) || joined > clock()) return;
    return tx(() => {
      const team = current(user);
      if (!team?.leadership_review_until || (expected && !same(expected, team))) return;
      if (joined < Date.parse(team.leadership_review_at) || joined <= Date.parse(team.binding) ||
          joined >= Date.parse(team.leadership_review_until)) return;
      const returned = stamp(joined);
      if (team.leadership_returned_at === returned) return team;
      recordReturn.run(returned, team.id);
      return current(user);
    });
  }

  const isReturn = (team, member) => member && !member.user.bot && !member.pending &&
    team.leadership_returned_at && Date.parse(member.joined_at) === Date.parse(team.leadership_returned_at);

  async function checkRole(team) {
    const botId = botUserId();
    if (!isSnowflake(botId) || !isSnowflake(team.role_id) || recruitmentRoleIds.includes(team.role_id) ||
        sharedRole.get(team.role_id, team.role_id, team.id)) return false;
    const [bot, roles, privacyIssue] = await Promise.all([
      fetch(botId),
      rest.get(Routes.guildRoles(guildId), { signal: AbortSignal.timeout(5_000) }),
      checkTeamPrivacy(team, { strict: true }),
    ]);
    const role = roles.find(({ id }) => id === team.role_id);
    if (!bot || privacyIssue || !isUnprivilegedTeamRole(role, team.role_id, guildId) || bot.roles.includes(role.id)) return false;
    const botRoles = assignedRoles(roles, bot, guildId);
    return new PermissionsBitField(botRoles.map((entry) => BigInt(entry.permissions))).has(PermissionFlagsBits.ManageRoles) &&
      botRoles.some((entry) => entry.id !== guildId && compareRoles(entry, role) > 0);
  }

  async function canRefresh(guild, user, teamId) {
    if (guild !== guildId || !isSnowflake(user)) return false;
    const before = current(user);
    if (!usable(before) || before.id !== teamId || pending.get(guildId, teamId) || reservation.get(teamId)?.state === 'applying') return false;
    try {
      const member = await fetch(user);
      const team = current(user);
      if (!member || member.user.bot || member.pending || !usable(team) || !same(before, team)) return false;
      const returned = confirmReturn(guildId, user, Date.parse(member.joined_at), team) ?? team;
      return isReturn(returned, member) && !member.roles.includes(team.role_id) ? returned.leadership_version : false;
    } catch {
      return false;
    }
  }

  async function recover(before, source, requireMissing = false) {
    const { leader_id: user, id: teamId, role_id: role } = before;
    const id = randomUUID();
    let applying = false;
    let confirmed = false;
    try {
      if (!await checkRole(before)) return 'access_check_failed';
      let member = await fetch(user);
      if (!isReturn(before, member) || (requireMissing && member.roles.includes(role))) return 'denied';

      const ready = tx(() => {
        const team = current(user);
        if (!usable(team) || !same(before, team) || pending.get(guildId, teamId) ||
            reservation.get(teamId)?.state === 'applying') return false;
        if (member.roles.includes(role)) {
          resolve.run(user, team.leadership_returned_at, stamp(clock()), teamId);
          const prior = reservation.get(teamId);
          if (prior) release.run(teamId, prior.id);
          event(team, 'recovered', 'access_restored', { source });
        } else {
          reserve.run(teamId, id);
          applying = true;
        }
        return true;
      });
      if (!ready) return 'denied';
      if (!applying) return 'success';

      try {
        await writer.put(Routes.guildMemberRole(guildId, user, role), {
          signal: AbortSignal.timeout(8_000), reason: `GADGET • Recuperação da liderança ${teamId}`,
        });
      } catch (error) {
        if (rejected(error)) confirmed = true;
        throw error;
      }
      member = await fetch(user);
      confirmed = Boolean(isReturn(before, member) && member.roles.includes(role));
      if (!confirmed) return 'failure';
      if (await checkTeamPrivacy(before, { strict: true })) return 'access_check_failed';
      return tx(() => {
        const team = current(user);
        if (!usable(team) || !same(before, team) || reservation.get(teamId)?.id !== id) return 'failure';
        resolve.run(user, team.leadership_returned_at, stamp(clock()), teamId);
        release.run(teamId, id);
        event(team, 'recovered', 'access_restored', { source });
        applying = false;
        return 'success';
      });
    } catch {
      return 'failure';
    } finally {
      tx(() => {
        if (applying) {
          if (confirmed) release.run(teamId, id);
          else keep.run(teamId, id);
        }
      });
    }
  }

  async function attemptRecovery(team, source, requireMissing) {
    const result = await recover(team, source, requireMissing);
    if (result === 'access_check_failed' || result === 'failure') {
      tx(() => event(team, 'failure', result === 'failure' ? 'role_restore_failed' : result, { source }));
      return 'failure';
    }
    return result;
  }

  async function notifySuccessor(team, user) {
    try {
      const channel = general.get(team.id)?.channel_id;
      if (!isSnowflake(channel) || !available() || await checkTeamPrivacy(team, { strict: true })) return;
      const { flags, components } = managementMessage(`## Liderança transferida\n<@${user}>, você assumiu a liderança da equipe.`);
      await rest.post(Routes.channelMessages(channel), {
        body: { flags, components, allowed_mentions: { parse: [], users: [user] } }, signal: AbortSignal.timeout(5_000),
      });
    } catch {
      logger.warn('Não foi possível publicar o aviso ao novo líder.');
    }
  }

  async function succeed(team) {
    if (!await checkTeamPrivacy(team, { strict: true })) {
      for (const next of candidates.all(guildId, team.id, team.leader_id)) {
        if (!isSnowflake(next.user_id) || departed.get(guildId, team.id, next.user_id, next.joined_at)) continue;
        const member = await fetch(next.user_id);
        if (!member || member.user.bot || member.pending || !member.roles.includes(team.role_id) ||
            !(Date.parse(member.joined_at) <= Date.parse(next.joined_at))) continue;
        const leader = await fetch(team.leader_id);
        if (leader && confirmReturn(guildId, team.leader_id, Date.parse(leader.joined_at), team)) return;
        const joined = Date.parse(leader?.joined_at);
        if (leader && (!(joined >= Date.parse(team.leadership_review_until) && joined <= clock()) ||
            leader.roles.includes(team.role_id))) {
          tx(() => event(team, 'failure', 'absence_unconfirmed'));
          return;
        }
        const done = tx(() => {
          const latest = current(team.leader_id);
          if (!usable(latest) || !same(team, latest) || latest.leadership_returned_at ||
              pending.get(guildId, team.id) || reservation.get(team.id) ||
              !candidates.all(guildId, team.id, team.leader_id).some((entry) =>
                entry.user_id === next.user_id && entry.joined_at === next.joined_at) ||
              departed.get(guildId, team.id, next.user_id, next.joined_at)) return false;
          const now = clock();
          if (now < Date.parse(team.leadership_review_until)) return false;
          resolve.run(next.user_id, null, stamp(now), team.id);
          if (remove.run(guildId, team.id, team.leader_id, team.binding).changes !== 1) throw new Error('Vínculo indisponível.');
          invalidate.run(stamp(now), guildId, team.id, team.leader_id);
          const cooldown = cooldowns.apply(guildId, team.leader_id, 'guild_departure', now);
          event(team, 'succession', 'automatic_succession', { successor: next.user_id, cooldownEnd: cooldown.expires_at });
          return true;
        });
        if (done) await notifySuccessor(team, next.user_id);
        return;
      }
      tx(() => event(team, 'failure', 'no_successor'));
    } else {
      tx(() => event(team, 'failure', 'access_check_failed'));
    }
  }

  async function deleteAbandoned(team) {
    const result = await deletion.abandoned(team, {
      intent() {
        event(team, 'deletion_started', 'guild_departure');
      },
      persist(result) {
        event(team, result.result === 'success' ? 'deleted' : 'failure',
          result.result === 'success' ? 'guild_departure' : 'automatic_deletion_failed',
          { removed: result.removed, remaining: result.remaining });
      },
    }, async () => {
      if (!available() || await fetch(team.leader_id) !== null || !available() ||
          !same(team, current(team.leader_id))) throw new DeletionSafetyError('deletion_review');
    });
    if (result.reason === 'deletion_resources' && result.result === 'denied') {
      tx(() => {
        const latest = current(team.leader_id);
        if (!usable(latest) || !same(team, latest)) return;
        pauseDeletion.run(team.id);
        event(team, 'failure', 'automatic_deletion_failed');
      });
    }
  }

  async function processReview(user) {
    const before = current(user);
    if (!usable(before)) return;
    const member = await fetch(user);
    let team = current(user);
    if (!usable(team) || !same(before, team)) return;
    if (member) team = confirmReturn(guildId, user, Date.parse(member.joined_at), team) ?? team;
    if (member === null && team.leadership_returned_at) {
      recordAbsence(team);
      return;
    }
    if (pending.get(guildId, team.id) || reservation.get(team.id)?.state === 'applying') return;
    if (team.leadership_returned_at) {
      if (isReturn(team, member)) await attemptRecovery(team, 'automatic');
      return;
    }
    if (reservation.get(team.id)) return;
    const others = candidates.all(guildId, team.id, user);
    if (team.leadership_abandoned && !others.length && member === null) await deleteAbandoned(team);
    else if (others.length && clock() >= Date.parse(team.leadership_review_until)) await succeed(team);
    else if (clock() >= Date.parse(team.leadership_review_until)) {
      tx(() => event(team, 'failure', member ? 'absence_unconfirmed' : 'no_successor'));
    }
  }

  return {
    confirmReturn,
    canRefresh,
    async refresh(guild, user, teamId, version) {
      if (!Number.isSafeInteger(version) || await canRefresh(guild, user, teamId) !== version) return 'denied';
      const team = current(user);
      if (!usable(team) || team.id !== teamId || team.leadership_version !== version) return 'denied';
      return attemptRecovery(team, 'button', true);
    },
    async processReviews() {
      for (const { leader_id: user } of reviews.all(guildId)) {
        if (!available()) break;
        try {
          await processReview(user);
        } catch {
          const team = current(user);
          if (team) tx(() => event(team, 'failure', 'presence_unknown'));
        }
      }
    },
  };
}
