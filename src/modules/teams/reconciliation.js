import { createHash } from 'node:crypto';
import { Routes } from 'discord.js';
import { immediateTransaction } from '../../database/transaction.js';
import { isSnowflake } from '../../config/env.js';
import { logger } from '../../services/logger.js';
import { formatTimestamp } from '../../templates/brasilia-time.js';
import { createLeadershipRecovery, leadershipGraceMs } from './leadership-recovery.js';
import { managementMessage } from '../../templates/team-management.js';
import { createTeamCooldowns } from './cooldowns.js';
import { fetchGuildMember } from './member-presence.js';

export function createMemberReconciliation(db, { guildId, rest, recordAudit, checkTeamPrivacy, available, writer, botUserId, deletion, recruitmentRoleIds, clock = Date.now }) {
  const cooldowns = createTeamCooldowns(db);
  const bindings = `
    SELECT m.team_id, m.user_id, m.joined_at AS binding, m.joined_at AS started_at, 0 AS is_join FROM team_members m WHERE m.guild_id = ?
    UNION ALL
    SELECT p.team_id, p.user_id, p.id AS binding, p.started_at, 1 AS is_join FROM team_participation_operations p WHERE p.guild_id = ? AND p.kind = 'join'
  `;
  const registered = db.prepare(bindings);
  const byUser = db.prepare(`SELECT * FROM (${bindings}) WHERE user_id = ?`);
  const team = db.prepare('SELECT * FROM teams WHERE guild_id = ? AND id = ?');
  const count = db.prepare('SELECT COUNT(*) AS occupied FROM team_members WHERE guild_id = ? AND team_id = ?');
  const pending = db.prepare('SELECT 1 FROM team_participation_operations WHERE guild_id = ? AND team_id = ?');
  const save = db.prepare(`INSERT INTO team_member_departures (guild_id, team_id, user_id, binding, departed_at, leader_alone)
    VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT DO NOTHING`);
  const deferred = db.prepare('SELECT team_id, user_id, binding, departed_at, leader_alone FROM team_member_departures WHERE guild_id = ?');
  const waiting = db.prepare('SELECT 1 FROM team_member_departures WHERE guild_id = ? LIMIT 1');
  const knownDeparture = db.prepare('SELECT 1 FROM team_member_departures WHERE guild_id = ? AND team_id = ? AND user_id = ? AND binding = ?');
  const forget = db.prepare('DELETE FROM team_member_departures WHERE guild_id = ? AND team_id = ? AND user_id = ? AND binding = ?');
  const remove = db.prepare('DELETE FROM team_members WHERE guild_id = ? AND team_id = ? AND user_id = ? AND joined_at = ?');
  const touch = db.prepare('UPDATE teams SET updated_at = ? WHERE guild_id = ? AND id = ?');
  const flagLeader = db.prepare(`UPDATE teams SET leadership_review_at = ?, leadership_review_until = ?, leadership_abandoned = ?,
    leadership_returned_at = NULL, leadership_notice_pending = 1, updated_at = ?, leadership_version = leadership_version + 1
    WHERE guild_id = ? AND id = ? AND (leadership_review_at IS NULL OR leadership_returned_at IS NOT NULL
      OR (leadership_review_until IS NULL AND leadership_abandoned = 0))`);
  const notices = db.prepare(`SELECT t.*, c.channel_id FROM teams t
    JOIN team_channels c ON c.team_id = t.id AND c.purpose = 'general'
    WHERE t.guild_id = ? AND t.leadership_notice_pending = 1 AND t.state = 'active'`);
  const claimNotice = db.prepare(`UPDATE teams SET leadership_notice_pending = 0
    WHERE guild_id = ? AND id = ? AND state = 'active' AND leadership_review_at = ? AND leadership_notice_pending = 1`);

  function sameBinding(row) {
    return byUser.all(guildId, guildId, row.user_id)
      .some((entry) => entry.team_id === row.team_id && entry.binding === row.binding);
  }

  function audit(row, current, kind, reason = 'guild_departure', details = {}) {
    const automaticKey = createHash('sha256').update(JSON.stringify([row.team_id, row.user_id, row.binding, reason])).digest('hex');
    recordAudit.persist({
      guildId, automaticKey, origin: 'automatic', action: `team.reconcile.${kind}`,
      result: kind === 'failure' ? 'failure' : 'success', targetUserId: row.user_id, teamId: row.team_id,
      metadata: { name: current.name, capacity: current.capacity, ...count.get(guildId, row.team_id),
        leadership: ['recovered', 'succession'].includes(kind) ? 'resolved' : current.leadership_review_at ? 'review' : 'registered',
        reason, reviewUntil: ['leader', 'review'].includes(kind) && !current.leadership_abandoned ? current.leadership_review_until : undefined, ...details },
    });
  }

  const leadership = createLeadershipRecovery(db, {
    guildId, rest, writer, deletion, botUserId, recruitmentRoleIds, checkTeamPrivacy, available, clock, audit,
    recordAbsence(expected) {
      immediateTransaction(db, () => {
        const current = team.get(guildId, expected.id);
        if (current?.state !== 'active' || current.leadership_version !== expected.leadership_version) return;
        observe({ team_id: current.id, user_id: current.leader_id, binding: expected.binding });
      });
    },
  });

  function applyDeparture(row, current) {
    const ids = [guildId, row.team_id, row.user_id, row.binding];
    const now = clock();
    const timestamp = new Date(now).toISOString();
    if (current.state === 'active' && current.leader_id === row.user_id) {
      const until = row.departed_at ? new Date(Date.parse(row.departed_at) + leadershipGraceMs).toISOString() : null;
      if (flagLeader.run(row.departed_at ?? timestamp, until, row.leader_alone, timestamp, guildId, row.team_id).changes) {
        const reviewed = team.get(guildId, row.team_id);
        const review = { ...row, binding: `${row.binding}:${reviewed.leadership_version}` };
        audit(review, reviewed, 'leader');
        audit(review, reviewed, 'review', until ? (row.leader_alone ? 'abandoned_team' : 'guild_departure') : 'absence_unconfirmed');
      }
    } else if (current.state !== 'active' || pending.get(guildId, row.team_id)) {
      return false;
    } else {
      if (remove.run(...ids).changes !== 1) throw new Error('Vínculo indisponível para reconciliação.');
      touch.run(timestamp, guildId, row.team_id);
      const cooldown = cooldowns.apply(guildId, row.user_id, 'guild_departure', now);
      audit(row, current, 'removal');
      audit(row, current, 'cooldown', 'guild_departure', cooldown.expires_at);
    }
    forget.run(...ids);
    return true;
  }

  function observe(row, reason, timingKnown = true) {
    if (!sameBinding(row)) return;
    const current = team.get(guildId, row.team_id);
    if (reason) {
      audit(row, current, 'failure', reason);
      return;
    }
    audit(row, current, 'departure');
    const departedAt = timingKnown ? new Date(clock()).toISOString() : null;
    const alone = Number(timingKnown && current.leader_id === row.user_id && count.get(guildId, row.team_id).occupied === 1);
    if (save.run(guildId, row.team_id, row.user_id, row.binding, departedAt, alone).changes) {
      applyDeparture({ ...row, departed_at: departedAt, leader_alone: alone }, current);
    }
  }

  function memberRemoved(server, user, joined) {
    if (server !== guildId || !isSnowflake(user)) return;
    immediateTransaction(db, () => {
      for (const row of byUser.all(guildId, guildId, user)) {
        const current = team.get(guildId, row.team_id);
        if (current.leader_id === user && current.leadership_returned_at && Number.isFinite(joined) &&
            joined < Date.parse(current.leadership_returned_at)) continue;
        observe(row);
      }
    });
  }

  function drain() {
    for (const row of deferred.all(guildId)) {
      immediateTransaction(db, () => {
        if (!sameBinding(row)) {
          forget.run(guildId, row.team_id, row.user_id, row.binding);
          return;
        }
        const current = team.get(guildId, row.team_id);
        if (!applyDeparture(row, current)) audit(row, current, 'failure', 'pending_operation');
      });
    }
  }

  async function scan() {
    for (const row of registered.all(guildId, guildId)) {
      if (!available()) break;
      if (!isSnowflake(row.user_id) || !sameBinding(row) ||
          knownDeparture.get(guildId, row.team_id, row.user_id, row.binding)) continue;
      const before = team.get(guildId, row.team_id);
      if (before.leadership_review_at && before.leader_id === row.user_id && !before.leadership_returned_at) continue;
      let member;
      let reason;
      try {
        member = await fetchGuildMember(rest, guildId, row.user_id);
      } catch {
        reason = 'presence_unknown';
      }
      if (!available()) break;
      immediateTransaction(db, () => {
        if (!sameBinding(row)) return;
        const current = team.get(guildId, row.team_id);
        if (current.leadership_version !== before.leadership_version && current.leader_id === row.user_id) return;
        if (reason || member === null) {
          observe(row, reason);
          return;
        }
        const serverJoin = Date.parse(member.joined_at);
        const rejoined = serverJoin > Date.parse(row.started_at);
        const holdsRole = member.roles.includes(current.role_id);
        const leader = current.leader_id === row.user_id;
        const knownReturn = leader && serverJoin === Date.parse(current.leadership_returned_at);
        if (!row.is_join && rejoined && !knownReturn && (!holdsRole || leader)) {
          if (!leader || !current.leadership_review_at) observe(row, undefined, !leader);
        } else if (current.state === 'active' && !(leader && current.leadership_review_at) &&
            (!Number.isFinite(serverJoin) || (rejoined && !knownReturn) || !holdsRole)) {
          observe(row, row.is_join ? 'pending_operation' : 'enrollment_unknown');
        }
      });
    }
  }

  async function publish() {
    await recordAudit.flushAutomatic(available);
    for (const current of notices.all(guildId)) {
      if (!available()) break;
      try {
        const issue = await checkTeamPrivacy(current);
        if (!available() || !claimNotice.run(guildId, current.id, current.leadership_review_at).changes) continue;
        if (issue) {
          logger.warn('Privacidade do canal geral não confirmada. Aviso de liderança disponível em Minha equipe.');
          continue;
        }
        const text = current.leadership_abandoned ? 'A equipe está reservada para exclusão após a saída do líder único.'
          : current.leadership_review_until ? `Prazo para retorno do líder: **${formatTimestamp(current.leadership_review_until)}**.`
            : 'A equipe aguarda revisão administrativa após a saída do líder do servidor.';
        const { flags, components } = managementMessage(`## Liderança em revisão\n${text}`);
        await rest.post(Routes.channelMessages(current.channel_id), {
          body: { flags, components, allowed_mentions: { parse: [] } }, signal: AbortSignal.timeout(5_000),
        });
      } catch {
        logger.warn('Não foi possível publicar o aviso de revisão no canal privado da equipe.');
      }
    }
  }

  return { memberRemoved, scan, drain, publish, leadership, hasDeferred: () => Boolean(waiting.get(guildId)) };
}
