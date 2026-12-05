# gadget-bot

Bot oficial da GADGET, comunidade universitária de desenvolvimento de jogos, Game Jams e colaboração. O bot funciona exclusivamente no Discord.

## Tecnologias

JavaScript com ES Modules, Node.js 24.23.0 LTS, npm 11.21.3, Git 2.56.1, discord.js 14.28.1 e SQLite via `node:sqlite`. A configuração do ambiente e os testes também usam recursos nativos do Node.js.

## Estrutura

- `src/commands/` contém o registro central, a autorização e os comandos por categoria.
- `src/config/` valida as variáveis de ambiente.
- `src/database/` abre o SQLite e aplica migrações versionadas.
- `src/interactions/` autoriza e encaminha as interações de slash commands.
- `src/services/` contém o registro de comandos, o serviço de auditoria e os logs operacionais.
- `src/templates/` renderiza os registros de auditoria para o Discord.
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
| `DISCORD_LOG_CHANNEL_ID` | Opcional. ID do canal de texto privado de auditoria no servidor de testes. |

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

Aguarde `Bot GADGET conectado ao Discord.` no terminal e use `/help` no servidor de testes. Encerre o bot com `Ctrl+C` e aguarde `Banco SQLite encerrado.` antes de copiar os dados.

## Banco de dados

O `npm start` cria `data/gadget.sqlite` na primeira execução. A conexão habilita chaves estrangeiras, e os registros persistem entre reinicializações. O SQLite guarda os IDs do Discord como `TEXT` e as datas em ISO 8601 UTC. O diretório `data/`, os arquivos auxiliares e os backups ficam fora do Git.

As migrações em `src/database/migrations/` são aplicadas em ordem em uma transação e registradas em `schema_migrations`. Para evoluir o banco, acrescente um novo arquivo numerado. Os arquivos já aplicados são imutáveis. Uma falha reverte o lote pendente e um histórico incompatível interrompe a inicialização. [Transações no SQLite](https://sqlite.org/lang_transaction.html)

### Backup local

Encerre todas as instâncias do bot e aguarde o fechamento do SQLite. Na raiz do projeto, crie uma cópia em um diretório exclusivo e privado.

```bash
mkdir -p backups
backup_dir=$(mktemp -d backups/gadget.XXXXXXXX)
install -m 600 data/gadget.sqlite "$backup_dir/gadget.sqlite"
```

## Canal de auditoria

1. Crie manualmente um canal de texto no servidor de testes. Confirme que somente as pessoas autorizadas conseguem visualizá-lo, incluindo a verificação das permissões de `@everyone` e dos demais cargos.
2. Conceda ao bot as permissões **Ver canal** e **Enviar mensagens** nesse canal.
3. Copie o ID do canal e preencha `DISCORD_LOG_CHANNEL_ID` no `.env` existente. Reinicie com `npm start`.
4. Execute `/help` no servidor de testes. A resposta continua privada. O registro de auditoria aparece separadamente no canal de logs, em um container verde e sem menções automáticas. [Permissões do Discord](https://docs.discord.com/developers/topics/permissions) · [Components V2](https://docs.discord.com/developers/components/using-message-components)

A auditoria grava primeiro em `audit_logs` e publica no Discord após a gravação. Um canal ausente ou indisponível gera um `WARN` e a ação permanece registrada no banco local. Depois de restaurar o canal, novos eventos voltam a ser enviados. O terminal usa `INFO`, `WARN` e `ERROR` para mensagens operacionais.

Para conferir as migrações e as últimas ações em modo somente leitura, execute na raiz do projeto.

```bash
node --input-type=module -e '
  import { DatabaseSync } from "node:sqlite";
  using db = new DatabaseSync("data/gadget.sqlite", { readOnly: true });
  console.table(db.prepare("SELECT version, name, applied_at FROM schema_migrations ORDER BY version").all());
  console.table(db.prepare("SELECT occurred_at, action, result FROM audit_logs ORDER BY occurred_at DESC LIMIT 5").all());
'
```

## Testes

```bash
npm test
```

Os testes usam bancos em memória ou arquivos temporários e simulam a API do Discord. Funcionam sem credenciais, conexão com Discord ou alterações no banco local.

## Comandos disponíveis

| Comando | Categoria | Descrição |
| --- | --- | --- |
| `/help` | Membros | Exibe os comandos disponíveis do bot GADGET em uma resposta privada. |
