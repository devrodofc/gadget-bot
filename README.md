# GADGET Bot

Bot oficial da GADGET, comunidade universitária de desenvolvimento de jogos, game jams e colaboração no Discord.

## Funcionalidades principais

- Central de Equipes para criar equipes, consultar sua participação e buscar vagas.
- Recrutamento, convites, gestão de integrantes e transferência de liderança.
- Intervenções administrativas, reconciliação de integrantes e auditoria no SQLite.

## Tecnologias e requisitos

JavaScript com ES Modules, Node.js 24.23.0 LTS, npm 11.21.3, discord.js 14.28.1 e SQLite via `node:sqlite`. A configuração do ambiente e os testes também usam recursos nativos do Node.js.

## Estrutura de pastas

- `src/commands/` contém o registro central, a autorização e os comandos por categoria.
- `src/config/` valida as variáveis de ambiente.
- `src/database/` abre o SQLite e aplica migrações versionadas.
- `src/interactions/` autoriza e encaminha as interações de slash commands.
- `src/modules/teams/` reúne o painel, as regras de criação, a persistência e a recuperação de equipes.
- `src/services/` contém o registro de comandos, o serviço de auditoria e os logs operacionais.
- `src/templates/` renderiza o painel de equipes e os registros de auditoria para o Discord.
- `src/index.js` conecta o bot ao Gateway.
- `scripts/` contém o registro de comandos e as ferramentas de recuperação.
- `tests/` contém os testes automatizados.

## Instalação local

Use Node.js 24 LTS a partir da versão 24.23.0 e npm 11 a partir da versão 11.21.3, conforme `package.json`. Na raiz do projeto, instale as versões fixadas no lockfile.

```bash
npm ci
```

## Configuração

Na primeira configuração, crie o arquivo local de credenciais.

```bash
if [ ! -e .env ]; then
  (umask 077; cp .env.example .env)
fi
chmod 600 .env
```

Preencha o `.env` em um editor local.

| Variável | Obrigatória | Configuração |
| --- | --- | --- |
| `DISCORD_TOKEN` | Sim | Token do bot em **Bot** no Discord Developer Portal, sem prefixo. |
| `DISCORD_CLIENT_ID` | Sim | **Application ID** em **General Information** no Discord Developer Portal. |
| `DISCORD_GUILD_ID` | Sim | ID do servidor autorizado. No Discord, ative **Modo desenvolvedor** para copiar os IDs. |
| `DISCORD_LOG_CHANNEL_ID` | Não | ID do canal privado de auditoria. Sem ele, a auditoria fica no SQLite. |
| `DISCORD_ADMIN_USER_IDS` | Não | IDs de usuários autorizados, separados por vírgulas. Uma lista vazia bloqueia a administração do bot. |
| `DISCORD_TEAM_PANEL_CHANNEL_ID` | Não | ID do canal de texto da Central de Equipes. É necessário para publicar e usar o painel. |
| `DISCORD_TEAM_RECRUITMENT_ROLE_IDS` | Não | Até 25 IDs de cargos profissionais elegíveis, separados por vírgulas. Sem a lista, esse campo fica indisponível. |

Mantenha o token fora do Git e aponte a configuração local para o servidor de testes. Configure a aplicação e as intents seguindo o [guia de operação](docs/operacao.md#configuração-do-discord-developer-portal).

## Registro de comandos

```bash
npm run deploy:commands
```

O script cria ou atualiza por nome os comandos da aplicação exclusivamente no servidor configurado.

## Inicialização e desligamento

```bash
npm start
```

A inicialização aplica as migrações do SQLite antes de conectar ao Discord. Aguarde `Bot GADGET conectado ao Discord.` no terminal e use `/help` no servidor de testes. Encerre o bot com `Ctrl+C` e aguarde `Banco SQLite encerrado.` antes de copiar os dados.

## Comandos disponíveis

O `/help` mostra as opções do registro central autorizadas para a conta.

### Membros

Disponível para membros do servidor configurado.

| Comando | Descrição |
| --- | --- |
| `/help` | Exibe os comandos disponíveis do bot GADGET em uma resposta privada. |

### Líderes

Exigem liderança de uma equipe ativa e fora de revisão.

| Comando | Descrição |
| --- | --- |
| `/equipe convidar membro:@Usuário` | Convida um membro para sua equipe. |
| `/equipe editar` | Edita o nome, a descrição, o recrutamento e as funções procuradas. |
| `/equipe expulsar membro:@Usuário motivo:Motivo` | Remove um integrante da equipe. |
| `/equipe transferir-lideranca membro:@Usuário` | Transfere a liderança para outro integrante. |
| `/equipe excluir` | Exclui sua equipe quando você for o único integrante. |

### Administradores

Exigem uma conta em `DISCORD_ADMIN_USER_IDS`. Consulte as [regras de intervenção](docs/equipes.md#intervenções-administrativas).

| Comando | Descrição |
| --- | --- |
| `/admin equipe adicionar equipe membro motivo` | Adiciona um integrante ignorando restrições de ingresso. |
| `/admin equipe remover equipe motivo (membro ou membro-id) [novo-lider]` | Remove um integrante por menção ou ID, inclusive se estiver fora do servidor. |
| `/admin membro resetar-cooldown membro motivo` | Remove a restrição de entrada de 24 horas. |
| `/admin painel publicar` | Publica ou atualiza o painel de equipes no canal configurado. |
| `/admin equipe excluir equipe motivo` | Exclui administrativamente uma equipe e seus recursos e permite retomar exclusões pendentes. |

## Testes automatizados

```bash
npm test
```

Os testes usam bancos em memória ou arquivos temporários e simulam a API do Discord. Funcionam sem credenciais, conexão com Discord ou alterações no banco local.

## Documentação

- [Equipes](docs/equipes.md) — regras de negócio, permissões funcionais e revisão de liderança.
- [Operação](docs/operacao.md) — infraestrutura, backup, atualização e homologação.
- [Recuperação](docs/recuperacao.md) — diagnóstico e tratamento de operações interrompidas.
- [Relatório de segurança](docs/security_best_practices_report.md) — histórico das auditorias realizadas.
