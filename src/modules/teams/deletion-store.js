import { isSnowflake } from '../../config/env.js';
import { immediateTransaction } from '../../database/transaction.js';
import { teamChannels } from './creation-rules.js';

export function createDeletionStore(database, guildId) {
  const byId = database.prepare('SELECT * FROM teams WHERE guild_id = ? AND id = ?');
  const byLeader = database.prepare('SELECT * FROM teams WHERE guild_id = ? AND leader_id = ?');
  const pending = database.prepare('SELECT 1 FROM team_participation_operations WHERE guild_id = ? AND team_id = ?');
  const members = database.prepare('SELECT COUNT(*) AS total FROM team_members WHERE guild_id = ? AND team_id = ?');
  const leaderBinding = database.prepare('SELECT 1 FROM team_members WHERE guild_id = ? AND team_id = ? AND user_id = ?');
  const recoveringLeader = database.prepare('SELECT 1 FROM team_leadership_recoveries WHERE team_id = ?');
  const channels = database.prepare('SELECT purpose, channel_id FROM team_channels WHERE team_id = ?');
  const reservation = database.prepare('SELECT * FROM team_deletions WHERE team_id = ? AND guild_id = ?');
  const savedResources = database.prepare('SELECT kind, resource_id, removed_at FROM team_deletion_resources WHERE team_id = ?');
  const conflicts = database.prepare(`
    SELECT 1 FROM teams WHERE id <> ? AND (role_id = ? OR category_id = ?)
    UNION ALL SELECT 1 FROM team_channels WHERE team_id <> ? AND channel_id = ?
  `);
  const panel = database.prepare(`
    SELECT channel_id FROM team_panels WHERE guild_id = ?
    UNION ALL SELECT channel_id FROM team_panel_publications WHERE guild_id = ?
  `);
  const recruitmentRole = database.prepare('SELECT 1 FROM team_recruitment_roles WHERE role_id = ?');
  const list = database.prepare(`
    SELECT t.id, t.name, d.state AS deletion_state
    FROM teams t LEFT JOIN team_deletions d ON d.team_id = t.id
    WHERE t.guild_id = ? AND (t.state = 'active' OR (t.state = 'needs_review' AND d.state = 'needs_review'))
      AND instr(t.normalized_name, ?) > 0
    ORDER BY t.normalized_name, t.id LIMIT 25
  `);
  const create = database.prepare(`
    INSERT INTO team_deletions (team_id, guild_id, actor_id, mode, motive, state, started_at, automatic)
    VALUES (?, ?, ?, ?, ?, 'running', ?, ?)
  `);
  const addResource = database.prepare('INSERT INTO team_deletion_resources (team_id, kind, resource_id) VALUES (?, ?, ?)');
  const freeze = database.prepare("UPDATE teams SET state = 'needs_review', updated_at = ? WHERE guild_id = ? AND id = ?");
  const resume = database.prepare("UPDATE team_deletions SET state = 'running' WHERE team_id = ?");
  const review = database.prepare("UPDATE team_deletions SET state = 'needs_review' WHERE team_id = ?");
  const mark = database.prepare('UPDATE team_deletion_resources SET removed_at = ? WHERE team_id = ? AND kind = ? AND removed_at IS NULL');
  const clear = database.prepare('DELETE FROM team_deletions WHERE team_id = ?');
  const remove = database.prepare('DELETE FROM teams WHERE guild_id = ? AND id = ?');

  const transaction = (run) => immediateTransaction(database, run);

  function snapshot({ actor, mode, target }) {
    const team = target ? byId.get(guildId, target) : byLeader.get(guildId, actor);
    if (!team) return { reason: 'deletion_missing' };
    if (mode === 'leader' && team.leadership_review_at) return { team, reason: 'deletion_review' };
    if (mode !== 'admin' && team.leader_id !== actor) return { reason: 'deletion_denied' };
    const prior = reservation.get(team.id, guildId);
    if (prior?.state === 'running') return { team, reason: 'deletion_busy' };
    if (prior && mode !== 'admin') return { team, reason: 'deletion_review' };
    if (team.state !== (prior ? 'needs_review' : 'active')) return { team, reason: 'deletion_missing' };
    const occupied = members.get(guildId, team.id).total;
    if (mode === 'automatic' && (!team.leadership_abandoned || !team.leadership_review_until || team.leadership_returned_at ||
        !leaderBinding.get(guildId, team.id, actor))) return { team, reason: 'deletion_stale' };
    if (mode !== 'admin' && occupied !== 1) return { team, reason: 'deletion_members' };
    if (pending.get(guildId, team.id) || recoveringLeader.get(team.id)) return { team, reason: 'deletion_participation' };

    const rows = new Map(channels.all(team.id).map(({ purpose, channel_id }) => [purpose, channel_id]));
    const resources = [
      ...teamChannels.map(({ purpose }) => ({ kind: purpose, resource_id: rows.get(purpose) })),
      { kind: 'category', resource_id: team.category_id },
      { kind: 'role', resource_id: team.role_id },
    ];
    const ids = resources.map(({ resource_id }) => resource_id);
    const panelIds = new Set(panel.all(guildId, guildId).map(({ channel_id }) => channel_id));
    if (ids.some((id) => !isSnowflake(id) || id === guildId || panelIds.has(id) || conflicts.get(team.id, id, id, team.id, id)) ||
        new Set(ids).size !== ids.length || recruitmentRole.get(team.role_id)) return { team, reason: 'deletion_resources' };

    if (prior) {
      const saved = new Map(savedResources.all(team.id).map((row) => [row.kind, row]));
      if (saved.size !== resources.length || resources.some(({ kind, resource_id }) => saved.get(kind)?.resource_id !== resource_id)) {
        return { team, reason: 'deletion_resources' };
      }
      for (const row of resources) row.removed_at = saved.get(row.kind).removed_at;
    }
    return { team, occupied, resources, recovery: Boolean(prior) };
  }

  return {
    snapshot,
    list: (query) => list.all(guildId, query),
    reserve(request, expected, now, audit) {
      return transaction(() => {
        const current = snapshot(request);
        if (current.reason) return current;
        const { team, occupied, resources, recovery } = current;
        if (team.id !== expected.team.id || team.leader_id !== expected.team.leader_id ||
            team.leadership_version !== expected.team.leadership_version || occupied !== expected.occupied ||
            recovery !== expected.recovery || JSON.stringify(resources) !== JSON.stringify(expected.resources)) {
          return { team, reason: 'deletion_stale' };
        }
        if (recovery) resume.run(team.id);
        else {
          const automatic = request.mode === 'automatic';
          create.run(team.id, guildId, request.actor, automatic ? 'leader' : request.mode, request.motive ?? null, now, Number(automatic));
          for (const { kind, resource_id } of resources) addResource.run(team.id, kind, resource_id);
          freeze.run(now, guildId, team.id);
        }
        audit?.intent(team.id, team.id);
        return current;
      });
    },
    mark(teamId, kind, now) {
      if (mark.run(now, teamId, kind).changes !== 1) throw new Error('Progresso da exclusão indisponível.');
    },
    review(teamId, failure, audit) {
      transaction(() => {
        review.run(teamId);
        audit?.persist(failure, teamId);
      });
    },
    finalize(teamId, result, audit) {
      transaction(() => {
        if (reservation.get(teamId, guildId)?.state !== 'running' ||
            savedResources.all(teamId).filter(({ removed_at }) => removed_at).length !== teamChannels.length + 2) {
          throw new Error('Exclusão incompleta.');
        }
        clear.run(teamId);
        // A FK remove vínculos e convites na mesma transação. O cooldown independe da equipe.
        if (remove.run(guildId, teamId).changes !== 1) throw new Error('Equipe indisponível para finalização.');
        audit?.persist(result, teamId);
      });
    },
  };
}
