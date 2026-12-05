import { REST } from 'discord.js';
import { commands } from '../src/commands/registry.js';
import { readConfig } from '../src/config/env.js';
import { deployCommands } from '../src/services/deploy-commands.js';

const config = readConfig();
const rest = new REST({ version: '10' }).setToken(config.token);

try {
  await deployCommands(rest, config, commands);
  console.log('Comandos registrados no servidor de testes configurado.');
} catch {
  console.error('Falha ao registrar os comandos. Verifique as credenciais e a instalação do bot no servidor de testes.');
  process.exitCode = 1;
}
