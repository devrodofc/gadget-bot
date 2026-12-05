import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readConfig } from '../src/config/env.js';

const env = {
  DISCORD_TOKEN: 'valor-opaco-do-teste',
  DISCORD_CLIENT_ID: '123456789012345678',
  DISCORD_GUILD_ID: '123456789012345679',
};

test('valida o ambiente e preserva a precisão dos IDs como strings', () => {
  assert.deepEqual(readConfig(env), {
    token: env.DISCORD_TOKEN,
    clientId: env.DISCORD_CLIENT_ID,
    guildId: env.DISCORD_GUILD_ID,
    adminUserIds: [],
  });
});

test('valida a lista explícita de administradores e o canal opcional do painel', () => {
  const first = '123456789012345680';
  const second = '123456789012345681';
  const channel = '123456789012345682';
  const config = readConfig({
    ...env, DISCORD_ADMIN_USER_IDS: ` ${first}, ${second}, ${first} `, DISCORD_TEAM_PANEL_CHANNEL_ID: ` ${channel} `,
  });
  assert.deepEqual(config.adminUserIds, [first, second]);
  assert.equal(config.teamPanelChannelId, channel);
  assert.throws(() => readConfig({ ...env, DISCORD_ADMIN_USER_IDS: 'inválido', DISCORD_TEAM_PANEL_CHANNEL_ID: 'inválido' }), {
    message: 'Variáveis de ambiente ausentes ou inválidas (DISCORD_ADMIN_USER_IDS, DISCORD_TEAM_PANEL_CHANNEL_ID).',
  });
});

test('rejeita configurações ausentes ou em branco', () => {
  const missing = /DISCORD_TOKEN, DISCORD_CLIENT_ID, DISCORD_GUILD_ID/;
  assert.throws(() => readConfig({}), missing);
  assert.throws(() => readConfig({ ...env, DISCORD_TOKEN: ' ' }), /DISCORD_TOKEN/);
});

test('rejeita valores inválidos sem incluir seus conteúdos na mensagem de erro', () => {
  const invalidToken = 'valor confidencial';
  const invalidId = '18446744073709551616';
  assert.throws(
    () => readConfig({ ...env, DISCORD_TOKEN: invalidToken, DISCORD_GUILD_ID: invalidId }),
    { message: 'Variáveis de ambiente ausentes ou inválidas (DISCORD_TOKEN, DISCORD_GUILD_ID).' },
  );
  assert.throws(() => readConfig({ ...env, DISCORD_CLIENT_ID: 'abc' }), /DISCORD_CLIENT_ID/);
});

test('aceita um ID de canal opcional e rejeita valores inválidos', () => {
  assert.equal(readConfig({ ...env, DISCORD_LOG_CHANNEL_ID: ' ' }).logChannelId, undefined);
  assert.equal(readConfig({ ...env, DISCORD_LOG_CHANNEL_ID: ' 123456789012345680 ' }).logChannelId, '123456789012345680');
  assert.throws(() => readConfig({ ...env, DISCORD_LOG_CHANNEL_ID: 'inválido' }), {
    message: 'Variáveis de ambiente ausentes ou inválidas (DISCORD_LOG_CHANNEL_ID).',
  });
});
