import { randomUUID } from 'node:crypto';
import { DiscordAPIError, RESTJSONErrorCodes, Routes } from 'discord.js';
import { isSnowflake } from '../../config/env.js';

export const invitePrefix = 'teams:invite:';
export const inviteMessages = {
  invite_invalid: 'Este convite não está disponível para você.',
  invite_expired: 'Este convite expirou.',
  invite_duplicate: 'Já existe um convite pendente para esta pessoa.',
  invite_leader: 'Somente o líder atual de uma equipe ativa pode enviar convites.',
  invite_member: 'Selecione uma pessoa que faça parte deste servidor.',
  invite_bot: 'Bots não podem receber convites de equipe.',
};

export function createTeamInvites(db, { rest, guildId, clock = Date.now }) {
  const leaderTeam = db.prepare("SELECT * FROM teams WHERE guild_id = ? AND leader_id = ? AND state = 'active' AND leadership_review_at IS NULL");
  const recipient = db.prepare(`SELECT i.*, t.name, t.capacity, t.recruitment, t.state AS team_state, t.leadership_review_at, t.leader_id AS current_leader
    FROM team_invites i JOIN teams t ON t.id = i.team_id AND t.guild_id = i.guild_id
    WHERE i.guild_id = ? AND i.invitee_id = ? AND i.id = ?`);
  const members = db.prepare('SELECT 1 FROM team_members WHERE guild_id = ? AND user_id = ?');
  const pending = db.prepare('SELECT 1 FROM team_participation_operations WHERE guild_id = ? AND user_id = ?');
  const occupied = db.prepare(`SELECT (SELECT COUNT(*) FROM team_members WHERE guild_id = ? AND team_id = ?) AS occupied,
    (SELECT COUNT(*) FROM team_participation_operations WHERE guild_id = ? AND team_id = ? AND kind = 'join') AS reserved`);
  const expire = db.prepare(`UPDATE team_invites SET state = 'EXPIRED', responded_at = ?
    WHERE guild_id = ? AND invitee_id = ? AND state = 'PENDING' AND expires_at <= ? AND (? IS NULL OR id = ?)
      AND EXISTS (SELECT 1 FROM teams t WHERE t.id = team_invites.team_id AND t.state = 'active')
      AND NOT EXISTS (SELECT 1 FROM team_participation_operations p WHERE p.invite_id = team_invites.id)`);
  const duplicate = db.prepare("SELECT 1 FROM team_invites WHERE guild_id = ? AND team_id = ? AND invitee_id = ? AND state = 'PENDING'");
  const insert = db.prepare(`INSERT INTO team_invites (id,guild_id,team_id,leader_id,invitee_id,state,created_at,expires_at)
    VALUES (?,?,?,?,?,'PENDING',?,?)`);
  const decline = db.prepare("UPDATE team_invites SET state = 'DECLINED', responded_at = ? WHERE id = ? AND state = 'PENDING'");
  const list = db.prepare(`WITH eligible AS (SELECT i.id, i.leader_id, t.name, t.recruitment, t.capacity, i.created_at,
    (SELECT COUNT(*) FROM team_members m WHERE m.guild_id = i.guild_id AND m.team_id = i.team_id) AS occupied
    FROM team_invites i JOIN teams t ON t.guild_id = i.guild_id AND t.id = i.team_id
    WHERE i.guild_id = ? AND i.invitee_id = ? AND i.state = 'PENDING' AND i.expires_at > ?
      AND t.state = 'active' AND t.leadership_review_at IS NULL AND t.leader_id = i.leader_id), totals AS (SELECT COUNT(*) AS total FROM eligible)
    SELECT eligible.*, total FROM eligible CROSS JOIN totals ORDER BY created_at, id LIMIT 4
    OFFSET (SELECT MIN(?, MAX(0, (total - 1) / 4)) * 4 FROM totals)`);
  const roles = db.prepare(`SELECT r.role_id FROM team_invites i JOIN team_recruitment_roles r ON r.team_id = i.team_id
    WHERE i.guild_id = ? AND i.invitee_id = ? AND i.id = ? ORDER BY r.role_id LIMIT 25`);
  const panel = db.prepare('SELECT channel_id, message_id FROM team_panels WHERE guild_id = ?');
  function tx(run) {
    db.exec('BEGIN IMMEDIATE');
    try { const result = run(); db.exec('COMMIT'); return result; }
    catch (error) { if (db.isTransaction) db.exec('ROLLBACK'); throw error; }
  }

  return {
    isLeader: (userId) => isSnowflake(userId) && Boolean(leaderTeam.get(guildId, userId)),
    panel: () => panel.get(guildId),
    async issue(leaderId, userId, audit, delivery) {
      if (!isSnowflake(leaderId) || !leaderTeam.get(guildId, leaderId)) return { reason: 'invite_leader' };
      if (!isSnowflake(userId)) return { reason: 'invite_member' };
      let member;
      try {
        member = await rest.get(Routes.guildMember(guildId, userId), { signal: AbortSignal.timeout(5_000) });
      } catch (error) {
        if (error instanceof DiscordAPIError && error.code === RESTJSONErrorCodes.UnknownMember) return { reason: 'invite_member' };
        throw error;
      }
      if (member?.user?.id !== userId) return { reason: 'invite_member' };
      if (member.user.bot) return { reason: 'invite_bot' };
      return tx(() => {
        const team = leaderTeam.get(guildId, leaderId);
        if (!team) return { reason: 'invite_leader' };
        if (members.get(guildId, userId)) return { reason: 'already_member' };
        if (pending.get(guildId, userId)) return { reason: 'participation_pending' };
        const counts = occupied.get(guildId, team.id, guildId, team.id);
        if (counts.occupied + counts.reserved >= team.capacity) return { reason: 'team_full' };
        const now = clock();
        const timestamp = new Date(now).toISOString();
        const expired = expire.run(timestamp, guildId, userId, timestamp, null, null).changes;
        if (duplicate.get(guildId, team.id, userId)) {
          const blocked = { reason: 'invite_duplicate', expired };
          if (expired) audit?.persist(blocked);
          return blocked;
        }
        const id = randomUUID();
        insert.run(id, guildId, team.id, leaderId, userId, timestamp, new Date(now + 172_800_000).toISOString());
        const issued = { id, team, occupied: counts.occupied, expired };
        audit?.persist(issued, id);
        delivery?.intent(id, team.id);
        return issued;
      });
    },
    async list(userId, page = 0, audit) {
      const now = new Date(clock()).toISOString();
      const { rows, expired } = tx(() => {
        const expired = expire.run(now, guildId, userId, now, null, null).changes;
        if (expired) audit?.persist({ expired });
        return { expired, rows: list.all(guildId, userId, now, page) };
      });
      const pages = Math.max(1, Math.ceil((rows[0]?.total ?? 0) / 4));
      page = Math.min(page, pages - 1);
      const entries = rows.map((row) => ({ ...row,
        roleIds: roles.all(guildId, userId, row.id).map(({ role_id }) => role_id),
      }));
      if (entries.some(({ roleIds }) => roleIds.length)) {
        const available = new Set((await rest.get(Routes.guildRoles(guildId), { signal: AbortSignal.timeout(5_000) })).map(({ id }) => id));
        for (const entry of entries) entry.roleIds = entry.roleIds.filter((id) => id !== guildId && available.has(id));
      }
      return { entries, page, pages, expired };
    },
    decline(userId, inviteId, audit) {
      return tx(() => {
        const timestamp = new Date(clock()).toISOString();
        const expired = expire.run(timestamp, guildId, userId, timestamp, inviteId, inviteId).changes;
        const invite = recipient.get(guildId, userId, inviteId);
        if (invite?.team_state !== 'active' || invite.leadership_review_at) return { reason: 'invite_invalid' };
        if (invite.state === 'EXPIRED') {
          const outcome = { reason: 'invite_expired', result: 'denied' };
          if (expired) audit?.persist(outcome, inviteId);
          return outcome;
        }
        if (invite?.state !== 'PENDING') return { reason: 'invite_invalid' };
        if (pending.get(guildId, userId)) return { reason: 'participation_pending' };
        decline.run(timestamp, inviteId);
        const outcome = { invite, result: 'success' };
        audit?.persist(outcome, inviteId);
        return outcome;
      });
    },
  };
}
