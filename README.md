# gadget-bot

Bot oficial da GADGET, comunidade universitária de desenvolvimento de jogos, Game Jams e colaboração. O bot funciona exclusivamente no Discord.

## Tecnologias

JavaScript com ES Modules, Node.js 24.23.0 LTS, npm 11.21.3, Git 2.56.1 e discord.js 14.28.1. A configuração do ambiente e os testes usam recursos nativos do Node.js.

## Estrutura

- `src/commands/` contém o registro central, a autorização e os comandos por categoria.
- `src/config/` valida as variáveis de ambiente.
- `src/interactions/` autoriza e encaminha as interações de slash commands.
- `src/services/` contém o registro de comandos pela API do Discord.
- `src/index.js` conecta o bot ao Gateway.
- `scripts/` contém o script de registro de comandos.
- `tests/` contém os testes automatizados.

## Instalação

Na raiz do projeto, instale as versões fixadas no lockfile.

```bash
npm ci
```

## Configuração

Na primeira configuração, crie o arquivo local de credenciais.

```bash
cp .env.example .env
chmod 600 .env
```

Preencha o `.env` em um editor local.

| Variável | Onde obter |
| --- | --- |
| `DISCORD_TOKEN` | Token do bot em **Bot** no Discord Developer Portal. Use o valor sem prefixo. |
| `DISCORD_CLIENT_ID` | **Application ID** em **General Information** no Discord Developer Portal. |
| `DISCORD_GUILD_ID` | ID do servidor de testes. Ative **Modo desenvolvedor** nas configurações avançadas do Discord, clique com o botão direito no servidor e selecione **Copiar ID do servidor**. |

Mantenha o token no ambiente local e fora do Git. Confirme que `DISCORD_GUILD_ID` aponta para o servidor de testes onde o bot está instalado. Deixe **Interactions Endpoint URL** em branco no Developer Portal para receber as interações pelo Gateway. [Discord Developer Portal](https://discord.com/developers/applications)

## Registro de comandos

```bash
npm run deploy:commands
```

O script cria ou atualiza por nome os comandos da aplicação exclusivamente no servidor configurado.

## Execução

```bash
npm start
```

Aguarde `Bot GADGET conectado ao Discord.` no terminal e use `/help` no servidor de testes. Encerre o bot com `Ctrl+C`.

## Testes

```bash
npm test
```

Os testes usam dados locais e funcionam sem credenciais ou acesso ao Discord.

## Comandos disponíveis

| Comando | Categoria | Descrição |
| --- | --- | --- |
| `/help` | Membros | Exibe os comandos disponíveis do bot GADGET em uma resposta privada. |
