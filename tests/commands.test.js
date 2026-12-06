import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ApplicationCommandOptionType, ApplicationCommandType, ComponentType, MessageFlags, PermissionFlagsBits, PermissionsBitField } from 'discord.js';
import { categories } from '../src/commands/permissions.js';
import { commands } from '../src/commands/registry.js';
import { handleInteraction } from '../src/interactions/handle-interaction.js';
import { deployCommands } from '../src/services/deploy-commands.js';

const [help, admin] = commands;
const clientId = '123456789012345678';
const guildId = '123456789012345679';
const administrator = new PermissionsBitField(PermissionFlagsBits.Administrator);
const adminId = '123456789012345681';

function interactionFor(overrides = {}) {
  const replies = [];
  const interaction = {
    isChatInputCommand: () => true,
    guildId,
    commandName: 'help',
    memberPermissions: new PermissionsBitField(),
    reply: async (payload) => replies.push(payload),
    ...overrides,
  };
  return { interaction, replies };
}

test('o registro contém /help, /admin e /equipe com metadados completos', () => {
  assert.deepEqual(commands.map(({ name }) => name), ['help', 'admin', 'equipe']);
  assert.deepEqual(Object.values(categories), ['Membros', 'Líderes', 'Administradores']);
  assert.equal(help.category, 'members');
  assert.equal(help.description, 'Exibe os comandos disponíveis do bot GADGET.');
  assert.equal(help.requiredPermissions, 0n);
  assert.equal(typeof help.execute, 'function');
  assert.equal(admin.category, 'admin');
  assert.equal(typeof admin.execute, 'function');
});

test('o registro envia somente definições de slash commands para a rota do servidor configurado', async (t) => {
  const post = t.mock.fn();
  await deployCommands({ post }, { clientId, guildId }, commands);

  assert.equal(post.mock.callCount(), 3);
  assert.deepEqual(post.mock.calls[2].arguments[1].body.options.map(({ name }) => name),
    ['convidar', 'editar', 'expulsar', 'transferir-lideranca', 'excluir']);
  assert.equal(post.mock.calls[2].arguments[1].body.options[0].options[0].type, ApplicationCommandOptionType.User);
  assert.deepEqual(post.mock.calls[0].arguments, [
    `/applications/${clientId}/guilds/${guildId}/commands`,
    {
      body: {
        type: ApplicationCommandType.ChatInput,
        name: 'help',
        description: help.description,
        default_member_permissions: null,
      },
    },
  ]);
  const [route, { body }] = post.mock.calls[1].arguments;
  assert.equal(route, `/applications/${clientId}/guilds/${guildId}/commands`);
  assert.equal(body.name, 'admin');
  assert.equal(body.default_member_permissions, null);
  const [group] = body.options;
  assert.equal(group.type, ApplicationCommandOptionType.SubcommandGroup);
  assert.equal(group.name, 'painel');
  assert.deepEqual(group.options, [{
    type: ApplicationCommandOptionType.Subcommand,
    name: 'publicar', description: 'Publica ou atualiza o painel de equipes.',
  }]);
});

test('/help responde com um container privado de Components V2 e três categorias', async () => {
  const { interaction, replies } = interactionFor();
  await handleInteraction(interaction, guildId, commands);

  assert.equal(replies.length, 1);
  assert.equal(replies[0].flags, MessageFlags.Ephemeral | MessageFlags.IsComponentsV2);
  assert.equal(replies[0].content, undefined);
  const [container] = replies[0].components.map((component) => component.toJSON());
  assert.equal(container.type, ComponentType.Container);
  assert.deepEqual(container.components.map(({ content }) => content), [
    '# Comandos da GADGET',
    `## Membros\n**/help** — ${help.description}`,
    '## Líderes\nNenhum comando disponível.',
    '## Administradores\nNenhum comando disponível.',
  ]);
});

test('/help incorpora comandos do registro e só lista comandos administrativos para administradores', async () => {
  const restricted = { ...help, name: 'configurar', category: 'admin', description: 'Gerencia configurações.' };

  for (const allowed of [false, true]) {
    const { interaction, replies } = interactionFor({
      user: { id: allowed ? adminId : clientId },
      memberPermissions: allowed ? new PermissionsBitField() : administrator,
    });
    await handleInteraction(interaction, guildId, [...commands, restricted], undefined, { adminUserIds: [adminId] });
    const [container] = replies[0].components;
    const renderedText = container.toJSON().components.map(({ content }) => content).join('\n');
    assert.equal(renderedText.includes('**/configurar** — Gerencia configurações.'), allowed);
    assert.equal(renderedText.includes('**/admin painel publicar** — Publica ou atualiza o painel de equipes.'), allowed);
  }
});

test('o processamento valida permissões administrativas antes de executar o comando', async (t) => {
  const execute = t.mock.fn();
  const restricted = { ...help, name: 'configurar', category: 'admin', execute };
  const denied = interactionFor({ commandName: restricted.name, user: { id: clientId }, memberPermissions: administrator });
  const allowed = interactionFor({ commandName: restricted.name, user: { id: adminId } });

  await handleInteraction(denied.interaction, guildId, [restricted], undefined, { adminUserIds: [adminId] });
  assert.equal(execute.mock.callCount(), 0);
  assert.deepEqual(denied.replies, [{
    content: 'Você não tem permissão para usar este comando.',
    flags: MessageFlags.Ephemeral,
  }]);

  await handleInteraction(allowed.interaction, guildId, [restricted], undefined, { adminUserIds: [adminId] });
  assert.equal(execute.mock.callCount(), 1);
});

test('ignora comandos fora do servidor autorizado e interações fora do escopo', async (t) => {
  const execute = t.mock.fn();
  for (const overrides of [
    { guildId: '123456789012345680' },
    { guildId: null },
    { isChatInputCommand: () => false },
    { commandName: 'desconhecido' },
  ]) {
    const { interaction, replies } = interactionFor(overrides);
    await handleInteraction(interaction, guildId, [{ ...help, execute }]);
    assert.deepEqual(replies, []);
  }

  assert.equal(execute.mock.callCount(), 0);
});

test('responde em privado quando a execução falha e usa uma mensagem de log fixa', async (t) => {
  const log = t.mock.method(console, 'error', () => {});
  const failingCommand = {
    ...help,
    execute: async () => {
      throw new Error('Detalhe interno da requisição');
    },
  };
  const { interaction, replies } = interactionFor();

  await handleInteraction(interaction, guildId, [failingCommand]);

  assert.deepEqual(log.mock.calls.map(({ arguments: args }) => args), [
    ['[ERROR] Falha ao processar um comando do Discord.'],
  ]);
  assert.deepEqual(replies, [{
    content: 'Não foi possível executar este comando. Tente novamente.',
    flags: MessageFlags.Ephemeral,
  }]);
});
