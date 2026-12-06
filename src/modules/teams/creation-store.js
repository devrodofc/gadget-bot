import { randomUUID } from 'node:crypto';

export function teamCreationStore(database) {
  const membership = database.prepare(`
    SELECT teams.state FROM team_members JOIN teams ON teams.id = team_members.team_id
    WHERE team_members.guild_id = ? AND team_members.user_id = ?
  `);
  const existingName = database.prepare(`
    SELECT 1 FROM teams WHERE guild_id = ? AND normalized_name = ?
    UNION ALL SELECT 1 FROM team_renames WHERE guild_id = ? AND normalized_name = ?
  `);
  const participation = database.prepare('SELECT 1 FROM team_participation_operations WHERE guild_id = ? AND user_id = ?');
  const insert = database.prepare(`
    INSERT INTO teams (id, guild_id, name, normalized_name, description, leader_id, recruitment,
      state, creation_stage, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, 'creating', 'reserved', ?, ?)
    RETURNING capacity
  `);
  const insertMember = database.prepare('INSERT INTO team_members (team_id, guild_id, user_id, joined_at) VALUES (?, ?, ?, ?)');
  const insertRecruitment = database.prepare('INSERT INTO team_recruitment_roles (team_id, role_id) VALUES (?, ?)');
  const insertChannel = database.prepare('INSERT INTO team_channels (team_id, channel_id, purpose) VALUES (?, ?, ?)');
  const setStage = database.prepare('UPDATE teams SET creation_stage = ?, updated_at = ? WHERE id = ?');
  const setRole = database.prepare('UPDATE teams SET role_id = ?, updated_at = ? WHERE id = ?');
  const setCategory = database.prepare('UPDATE teams SET category_id = ?, updated_at = ? WHERE id = ?');
  const setState = database.prepare('UPDATE teams SET state = ?, updated_at = ? WHERE id = ?');
  const remove = database.prepare("DELETE FROM teams WHERE id = ? AND state = 'creating'");

  function conflict(guildId, leaderId, normalizedName) {
    if (participation.get(guildId, leaderId)) return 'participation_pending';
    const member = membership.get(guildId, leaderId);
    if (member) return member.state === 'active' ? 'already_member' : 'creation_pending';
    if (existingName.get(guildId, normalizedName, guildId, normalizedName)) return 'duplicate_name';
  }

  return {
    conflict,
    reserve(guildId, leaderId, draft, audit) {
      database.exec('BEGIN IMMEDIATE');
      try {
        const reason = conflict(guildId, leaderId, draft.normalizedName);
        if (reason) {
          database.exec('ROLLBACK');
          return { reason };
        }

        const id = randomUUID();
        const now = new Date().toISOString();
        const { capacity } = insert.get(id, guildId, draft.name, draft.normalizedName, draft.description, leaderId, draft.recruitment, now, now);
        insertMember.run(id, guildId, leaderId, now);
        for (const roleId of draft.roleIds) insertRecruitment.run(id, roleId);
        audit?.intent(id, id);
        database.exec('COMMIT');
        return { id, capacity };
      } catch (error) {
        if (database.isTransaction) database.exec('ROLLBACK');
        throw error;
      }
    },
    stage: (id, stage) => setStage.run(stage, new Date().toISOString(), id),
    role: (id, roleId) => setRole.run(roleId, new Date().toISOString(), id),
    category: (id, channelId) => setCategory.run(channelId, new Date().toISOString(), id),
    channel: (id, channelId, purpose) => insertChannel.run(id, channelId, purpose),
    state: (id, state) => setState.run(state, new Date().toISOString(), id),
    release: (id) => remove.run(id),
  };
}
