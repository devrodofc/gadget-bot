import { Client, Events } from 'discord.js';
import { commands } from './commands/registry.js';
import { readConfig } from './config/env.js';
import { handleInteraction } from './interactions/handle-interaction.js';

const { token, guildId } = readConfig();
// O Gateway entrega INTERACTION_CREATE sem exigir intents.
const client = new Client({ intents: [], allowedMentions: { parse: [] } });
let stopping = false;

async function shutdown() {
  if (stopping) return;
  stopping = true;

  try {
    await client.destroy();
    console.log('Conexão com o Discord encerrada.');
  } catch {
    console.error('Falha ao encerrar a conexão com o Discord.');
    process.exitCode = 1;
  }
}

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);

client.once(Events.ClientReady, () => {
  if (!stopping) console.log('Bot GADGET conectado ao Discord.');
});
client.on(Events.Error, () => console.error('Erro no cliente Discord.'));
client.on(Events.ShardError, () => console.error('Erro na conexão com o Gateway do Discord.'));
client.on(Events.ShardDisconnect, () => {
  if (stopping) return;
  console.error('O Gateway do Discord encerrou a conexão sem possibilidade de reconexão.');
  process.exitCode = 1;
  void shutdown();
});
client.on(Events.InteractionCreate, (interaction) => {
  if (!stopping) return handleInteraction(interaction, guildId, commands);
});

try {
  await client.login(token);
  if (stopping) await client.destroy();
} catch {
  if (!stopping) {
    console.error('Falha ao conectar ao Discord. Verifique a configuração e a conexão.');
    process.exitCode = 1;
    await shutdown();
  }
}
