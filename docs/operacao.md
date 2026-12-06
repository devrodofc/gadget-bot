# Operação do GADGET Bot

## Ambientes independentes

| Recurso | Testes | Produção |
| --- | --- | --- |
| Aplicação Discord | Aplicação do servidor de testes, de preferência exclusiva | Aplicação própria, com token e ID de aplicação independentes |
| Servidor, painel e auditoria | IDs do servidor e canais de testes | IDs do servidor oficial e de seus próprios canais |
| Configuração e dados | Checkout próprio com `.env` e `data/gadget.sqlite` locais | Checkout próprio com `.env` protegido e SQLite em armazenamento persistente |

Cada checkout usa o banco do seu diretório `data/`. Comece com um banco novo para a aplicação oficial. Para mover uma instância já existente, restaure somente um backup do mesmo ambiente. Os testes automatizados usam mocks do Discord e bancos em memória ou arquivos temporários. Execute-os sem carregar `.env` e reserve os testes manuais ao servidor de testes.

## Configuração do Discord Developer Portal

1. No [Discord Developer Portal](https://discord.com/developers/applications), use uma aplicação por ambiente. Copie o **Application ID** de **General Information** e guarde o token de **Bot** no `.env` correspondente. Restrinja a instalação da aplicação oficial ao responsável autorizado e mantenha **Public Bot** desativado.
2. Deixe **Interactions Endpoint URL** em branco para receber interações via Gateway. Configure a instalação no servidor com os escopos `bot` e `applications.commands`. Confirme o destino antes de instalar. [Autorização do Discord](https://docs.discord.com/developers/topics/oauth2#bot-authorization-flow)
3. O código usa `Guilds`, necessária para a topologia de canais, e `GuildMembers`, necessária para a saída de integrantes. Em **Bot → Privileged Gateway Intents**, habilite **Server Members Intent**. **Presence Intent** e **Message Content Intent** podem ficar desativadas. [Gateway Intents](https://docs.discord.com/developers/events/gateway#gateway-intents)

## Permissões e hierarquia

Posicione o cargo do bot acima dos cargos de equipe que ele gerencia. Para criação e gestão, conceda **Gerenciar cargos**, **Gerenciar canais**, **Ver canal**, **Enviar mensagens**, **Ler histórico de mensagens**, **Anexar arquivos**, **Inserir links**, **Adicionar reações**, **Conectar** e **Falar**. Use permissões específicas e mantenha **Administrador** desativado para o bot. A leitura do log de auditoria do Discord para investigação cabe à conta humana autorizada. [Permissões do Discord](https://docs.discord.com/developers/topics/permissions)

A criação aplica as mesmas substituições locais na categoria e nos canais. `@everyone` tem **Ver canal** negado, o cargo da equipe recebe as permissões de uso e o bot recebe acesso de gestão. Na homologação, confira também o acesso efetivo do proprietário e de contas com **Administrador**, que podem ignorar as substituições, e revise concessões manuais por cargo ou membro.

## Painel e canal de auditoria

1. Crie um canal de texto para a Central, com acesso para os membros e com **Ver canal** e **Enviar mensagens** para o bot. Preencha `DISCORD_TEAM_PANEL_CHANNEL_ID`. Após registrar os comandos e iniciar o bot, uma conta em `DISCORD_ADMIN_USER_IDS` publica com `/admin painel publicar`.
2. Crie um canal de texto privado para a auditoria. Negue explicitamente **Ver canal** a `@everyone` e conceda visualização diretamente ao bot e aos membros da lista administrativa. Concessões de visualização por cargo ou a membros fora da lista bloqueiam a publicação. Conceda **Enviar mensagens** ao bot, configure `DISCORD_LOG_CHANNEL_ID` e reinicie.
3. Confirme a privacidade com uma conta comum. Execute `/help` e compare a resposta privada com o registro no canal de logs. Expulsão e renomeação concluídas, revisão de liderança e falhas de reconciliação podem notificar até 100 IDs autorizados por mensagem. Se o canal não for configurado, ficar indisponível ou falhar nas validações, consulte o histórico local. [Falhas de publicação](recuperacao.md#falhas-na-publicação-da-auditoria)

## Linux e systemd

Prepare o checkout da revisão aprovada em `/srv/gadget-bot` ou ajuste os caminhos da unidade. Instale Node.js 24 e npm 11 conforme [package.json](../package.json), com o Node em um caminho acessível ao serviço fora de diretórios pessoais (`ProtectHome=true`). Use a conta de serviço `gadget-bot`, sem privilégios administrativos. Sincronize o relógio.

Instale as dependências na raiz com `npm ci`. Deixe código e dependências legíveis para a conta do serviço. Crie `data/` em volume persistente com modo `0700`, pertencente a essa conta. Proteja o `.env` com modo `0600` e acesso restrito à conta de execução. Verifique também o dono e as permissões de bancos e arquivos auxiliares preexistentes. Use a [unidade de exemplo](../deploy/gadget-bot.service) com o mesmo usuário, runtime, diretório e volume definidos no host. [Serviços no systemd](https://www.freedesktop.org/software/systemd/man/latest/systemd.service.html)

### Primeira instalação em produção

**Deploy oficial pendente.** Este roteiro destina-se ao responsável autorizado após homologação e aprovação.

1. Complete a [homologação no servidor de testes](#homologação-manual) e revise o [checklist de liberação](#checklist-para-liberar-o-servidor-oficial).
2. Prepare aplicação, intents, instalação, cargo, canais e lista administrativa do ambiente oficial. Confirme o ID da aplicação e do servidor antes de registrar comandos ou publicar painel.
3. Prepare o Linux, instale a revisão aprovada e as dependências, configure o [`.env`](../README.md#configuração) e rode `npm test` no checkout. Use banco novo para a primeira instalação. Se estiver movendo uma instância oficial existente, use somente um backup do mesmo ambiente.
4. Na raiz do checkout oficial, com o destino confirmado, registre os comandos com `npm run deploy:commands`. Instale a unidade aprovada em `/etc/systemd/system/gadget-bot.service`, execute `systemctl daemon-reload` e então `systemctl enable --now gadget-bot.service`. Mantenha uma única instância usando o banco.
5. Antes de anunciar a liberação, confirme a inicialização do SQLite, a conexão ao Discord e a privacidade da auditoria. Publique o painel pela conta autorizada e verifique `/help`, as permissões e a integridade do banco.

### Inicialização, desligamento e logs

No checkout de testes, use `npm start` e aguarde **Bot GADGET conectado ao Discord.**. Use **Ctrl+C** para desligar e aguarde **Banco SQLite encerrado.**. No host com systemd, use `systemctl start gadget-bot.service`, `systemctl stop gadget-bot.service` ou `systemctl restart gadget-bot.service`. Aguarde a parada antes de acessar o banco para manutenção.

Acompanhe o estado com `systemctl status gadget-bot.service` e as mensagens com `journalctl -u gadget-bot.service -f`. A unidade reinicia em caso de falha e limita as tentativas. A parada envia `SIGTERM` e tem prazo de 90 segundos. Após um encerramento forçado, revise as reservas. Monitore o crescimento do SQLite, falhas do Gateway ou de privacidade, tempo das reservas e disponibilidade de espaço para dados e backups. [Diagnóstico de falhas](recuperacao.md#diagnóstico-e-precauções)

## SQLite e migrações

A inicialização abre ou cria `data/gadget.sqlite`, habilita chaves estrangeiras e aplica as migrações em ordem, em uma transação, antes de conectar ao Discord. `schema_migrations` guarda o histórico e os checksums. Uma falha reverte o lote e um histórico incompatível interrompe a inicialização. Evolua o banco por novas migrações numeradas.

A migração `011_transactional_audit.sql` guarda intenções junto das reservas e correlaciona resultados por `operation_id`. A [migração 012](../src/database/migrations/012_member_reconciliation.sql) acrescenta revisão de liderança, saídas pendentes e deduplicação de eventos automáticos. Resultados auditáveis são gravados antes da publicação. As chamadas ao Discord ficam fora das transações. IDs são armazenados como texto e datas como ISO 8601 UTC. O diretório de dados, seus arquivos auxiliares e os backups ficam fora do Git.

## Backup e restauração

1. Pare todas as instâncias que usam o banco e aguarde o encerramento gracioso. Pare também scripts de manutenção que possam gravá-lo. Confirme o checkout e o ambiente.
2. Crie uma cópia SQLite consistente em um diretório privado e exclusivo. A API de backup do SQLite inclui os dados confirmados mesmo quando estão no WAL. Use a versão do Node.js exigida pelo projeto. [Backup do SQLite](https://sqlite.org/backup.html) · [node:sqlite](https://nodejs.org/docs/latest-v24.x/api/sqlite.html#sqlitebackupsource-db-path-options)

```bash
umask 077
mkdir -p backups
backup_dir=$(mktemp -d backups/gadget.XXXXXXXX)
node --input-type=module -e '
  import { DatabaseSync, backup } from "node:sqlite";
  using source = new DatabaseSync(process.argv[1], { readOnly: true });
  await backup(source, process.argv[2]);
' data/gadget.sqlite "$backup_dir/gadget.sqlite"
```

3. Verifique o backup em modo somente leitura. Anote a revisão do Git correspondente, a versão da última migração e o ambiente. Guarde a cópia fora do host, com acesso restrito. Preserve a configuração `.env` separadamente em armazenamento seguro. O código, o lockfile e as migrações vêm da revisão do Git. A cópia SQLite contém vínculos, convites, cooldowns, painel, auditoria e reservas. Os arquivos auxiliares do banco em execução ficam com a instância de origem.

```bash
node --input-type=module -e '
  import { DatabaseSync } from "node:sqlite";
  using db = new DatabaseSync(process.argv[1], { readOnly: true });
  const checks = db.prepare("PRAGMA integrity_check").all();
  const conflicts = db.prepare("PRAGMA foreign_key_check").all();
  if (checks.length !== 1 || checks[0].integrity_check !== "ok" || conflicts.length) {
    console.error("Falha na verificação do SQLite.");
    process.exitCode = 1;
  } else {
    const { version } = db.prepare("SELECT MAX(version) AS version FROM schema_migrations").get();
    console.log("SQLite íntegro. Última migração:", version);
  }
' "$backup_dir/gadget.sqlite"
```

4. Para restaurar, mantenha o processo parado. Confirme o ambiente, a revisão compatível e a integridade do backup. Arquive o diretório `data/` atual inteiro em um caminho privado distinto, incluindo quaisquer arquivos auxiliares. Crie um diretório `data/` vazio com modo `0700` e, **após confirmar o destino vazio**, copie o backup para `data/gadget.sqlite` com modo `0600`. Configure o dono como o usuário do bot. Rode a mesma verificação no banco restaurado e revise as reservas antes de iniciar. Preservar o diretório anterior evita misturar a cópia restaurada com o WAL antigo.
5. Para migrar de computador, mantenha a instância antiga parada após o backup. No destino, recupere a revisão registrada, instale as dependências e transfira o backup e a configuração do mesmo ambiente por meio seguro. Restaure e verifique o banco antes de iniciar uma única instância no destino.

Um backup preserva vínculos, auditoria e operações pendentes. Antes de liberar reservas após restaurar, compare os IDs e o estado real no Discord. Consulte os [procedimentos de recuperação](recuperacao.md).

## Atualização e rollback

1. Valide a revisão candidata no checkout de testes com `npm ci`, `npm test` e o roteiro manual aplicável. Leia as migrações novas e identifique mudanças nos comandos.
2. Pare a instância a atualizar, registre a revisão atual e gere um backup íntegro. Confira as reservas pendentes antes de seguir.
3. Atualize o checkout para a revisão aprovada e instale com `npm ci`. Execute `npm test` sem carregar as credenciais da instância. A próxima inicialização aplica automaticamente as migrações antes da conexão ao Discord. Em homologação, teste a atualização sobre uma cópia do banco do ambiente.
4. Registre os comandos do ambiente apenas quando necessário. Confirme o ID do servidor antes de executar `npm run deploy:commands`. Inicie ou reinicie uma única instância. Verifique a inicialização do SQLite, a conexão, o painel e a auditoria.
5. Em caso de falha, pare a instância. Consulte os logs, a versão de Node.js, as permissões de arquivos, `schema_migrations` e as reservas. Voltar à revisão anterior não desfaz migrações. Se for preciso voltar ao backup anterior à atualização, preserve o banco atual para revisão e reconcilie no Discord as ações posteriores ao backup antes de retomar.

## Homologação manual

**A validação manual da Sprint 13 está pendente.** Execute o roteiro no servidor de testes com **A** em `DISCORD_ADMIN_USER_IDS` e **B** fora da lista. Comece com duas contas sem equipe e use equipes descartáveis. Abra confirmações de exclusão em um canal que será preservado.

1. Registre os comandos e inicie o bot. Compare `/help` das duas contas. Confirme que **B** recebe recusa em comandos administrativos. Com **A**, publique a Central, republique e reinicie o bot. Confira a mesma mensagem, os três botões e a auditoria. Verifique que **B** não lê o canal de logs.
2. Com **A**, crie uma equipe aberta. Confira confirmação, cargo sem permissões globais, categoria, quatro canais sincronizados e links privados. Com **B**, confirme a ausência de acesso antes de ingressar. Teste nome duplicado variando caixa e espaços com **B** e segunda criação com **A**. Com dados de teste de mais de cinco equipes, confira paginação, equipes abertas, fechadas e lotadas, além da ausência de canais privados na busca. Verifique que os vínculos persistem após reiniciar.
3. Entre com **B** pela busca, cancele uma saída e confirme outra. Confira cargo, ocupação e cooldown em Brasília antes e depois de reiniciar. Verifique o bloqueio da entrada voluntária e da saída direta do líder.
4. Com **A**, edite descrição, funções e recrutamento. Renomeie a equipe, confira IDs e acesso, e tente um nome já usado. Confira que apenas a renomeação notifica administradores. Com recrutamento fechado, envie um convite a **B**, confira a DM e recuse. Desative as DMs de **B**, envie novamente e aceite em **Minha equipe** durante o cooldown. Confira ocupação, vínculos e auditoria.
5. Tente excluir como líder com dois integrantes e confira o bloqueio. Abra uma confirmação de expulsão com **A**, transfira para **B** e teste a confirmação antiga e o novo `/help`. Com **B**, cancele e depois confirme a expulsão de **A**. Verifique o cooldown e a notificação no canal privado. Como líder único, cancele uma exclusão e confirme outra. Confira a remoção de recursos e a reutilização do nome.
6. Crie uma equipe fechada com **B**. Com **A**, cancele e depois confirme a própria adição administrativa. Remova a própria associação e adicione novamente durante o cooldown. Tente remover **B** sem sucessor e depois indique **A**. Confira sucessão, cargo e cooldown. Teste o reset do cooldown ativo de **B**. Confira que a remoção do líder único orienta a usar a exclusão administrativa. Teste a exclusão administrativa também com os dois integrantes e confira a preservação de cooldowns.
7. Valide a proteção da exclusão com uma equipe descartável. Se a conta tiver permissão, adicione um canal descartável externo à categoria. Confira que a operação para sem remover os recursos. Mova o canal externo para fora e retome com nova confirmação. Verifique o canal preservado e a auditoria. Use o [guia de recuperação](recuperacao.md) para ensaiar respostas incertas em condições controladas e confira a trilha local com publicação indisponível.
8. **Reconciliação da Sprint 13.** Com **A** como líder e **B** como integrante comum, saia do servidor com **B**. Confira vaga liberada, recursos preservados e auditoria de saída, vínculo e cooldown. Volte com **B** e verifique que vínculo e cargo não voltam automaticamente. Reintegre por convite. Repita a saída com o bot desligado e confira a reconciliação ao iniciar. Reinicie novamente e verifique que os avisos não se repetem.
9. **Liderança ausente.** Reintegre **B**, transfira a liderança para essa conta e abra uma confirmação de transferência com **B**. Saia com **B** e confira, com **A**, os avisos em **Minha equipe**, no canal geral e na auditoria. Verifique a ausência na busca, o bloqueio de ingresso e os recursos preservados. Volte com **B** para testar a revisão e as ações antigas. Com **A**, confira a recusa de identificação duplicada. Após nova saída de **B**, use apenas `membro-id`, indique **A** em `novo-lider` e confirme em privado. Verifique sucessão, ocupação, cooldown e auditoria. Repita com **B** como líder único de uma equipe descartável e confirme que os recursos ficam disponíveis até a confirmação de `/admin equipe excluir`.

## Checklist para liberar o servidor oficial

- [ ] Homologação manual concluída no servidor de testes, incluindo a Sprint 13.
- [ ] Aprovação do deploy oficial registrada e ambientes conferidos.
- [ ] Aplicação privada, intents conferidas, credenciais fora do Git e permissões restritas no host.
- [ ] Cargo do bot acima dos cargos de equipe, com permissões mínimas e sem **Administrador**.
- [ ] Painel e auditoria nos canais corretos. Acesso efetivo conferido com contas autorizada e comum, incluindo overwrites, proprietário e administradores do Discord.
- [ ] Migrações verificadas, SQLite íntegro e reservas revisadas. Backup testado e guardado fora do host.
- [ ] Comandos registrados exclusivamente no servidor pretendido após aprovação. Confira `/help`, painel e auditoria.

Consulte as [ressalvas históricas de segurança](security_best_practices_report.md) ao revisar a configuração.
