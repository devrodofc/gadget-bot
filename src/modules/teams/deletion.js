import { isSnowflake } from '../../config/env.js';
import { logger } from '../../services/logger.js';
import { cleanMotive } from './management.js';
import { isTeamId } from './participation.js';
import { createDeletionStore } from './deletion-store.js';
import { createDeletionDiscord, DeletionSafetyError } from './deletion-discord.js';

export function createTeamDeletion(database, config) {
  const { guildId, adminUserIds = [], clock = () => new Date() } = config;
  const store = createDeletionStore(database, guildId);
  const removeResources = createDeletionDiscord(config);
  const authorizedAdmin = (guild, actor) => guild === guildId && isSnowflake(actor) && adminUserIds.includes(actor);

  function validate({ guild, actor, mode, target, motive }) {
    if (guild !== guildId || !isSnowflake(actor) || !['leader', 'admin'].includes(mode)) return 'deletion_denied';
    if (mode === 'admin') {
      if (!authorizedAdmin(guild, actor)) return 'deletion_denied';
      if (!cleanMotive(motive)) return 'invalid_motive';
      if (!isTeamId(target)) return 'deletion_missing';
    } else if (target && !isTeamId(target)) return 'deletion_missing';
  }

  async function execute(request, expected, audit, guard) {
    const operation = store.reserve({ ...request, motive: cleanMotive(request.motive) || null }, expected, clock().toISOString(), audit);
    if (operation.reason) return { ...operation, result: 'denied' };

    const { team, resources } = operation;
    let removed = resources.filter(({ removed_at }) => removed_at).length;
    try {
      await removeResources(operation, (kind) => {
        store.mark(team.id, kind, clock().toISOString());
        removed++;
      }, guard);
      const result = { ...operation, result: 'success', removed, remaining: 0 };
      store.finalize(team.id, result, audit);
      return result;
    } catch (error) {
      // Se o processo cair antes desta atualização, a reserva permanece em running.
      const failure = {
        ...operation, result: 'failure', reason: error instanceof DeletionSafetyError ? error.message : 'deletion_failed',
        removed, remaining: resources.length - removed,
      };
      try { store.review(team.id, failure, audit); }
      catch { logger.error('Falha ao encaminhar a reserva de exclusão para revisão.'); }
      return failure;
    }
  }

  return {
    preview(request) {
      const reason = validate(request);
      return reason ? { reason } : store.snapshot(request);
    },

    autocomplete(guild, actor, query) {
      if (!authorizedAdmin(guild, actor) || typeof query !== 'string' || query.length > 100) return [];
      const value = query.normalize('NFKC').trim().replace(/\s+/gu, ' ').toLocaleLowerCase('pt-BR');
      return store.list(value).map(({ id, name, deletion_state }) => ({
        value: id, name: deletion_state ? `${name} · exclusão pendente` : name,
      }));
    },

    async execute(request, expected, audit) {
      const reason = validate(request);
      return reason ? { reason, result: 'denied' } : execute(request, expected, audit);
    },

    async abandoned(team, audit, guard) {
      if (team.guild_id !== guildId || !isTeamId(team.id) || typeof guard !== 'function') {
        return { reason: 'deletion_denied', result: 'denied' };
      }
      const request = { actor: team.leader_id, mode: 'automatic', target: team.id };
      const expected = store.snapshot(request);
      if (expected.reason) return { ...expected, result: 'denied' };
      if (expected.team.leadership_version !== team.leadership_version) return { reason: 'deletion_stale', result: 'denied' };
      return execute(request, expected, audit, guard);
    },
  };
}
