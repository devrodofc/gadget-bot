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
3. O código usa `Guilds`, necessária para a topologia de canais, e `GuildMembers`, necessária para a saída e o retorno de integrantes. Em **Bot → Privileged Gateway Intents**, habilite **Server Members Intent**. **Presence Intent** e **Message Content Intent** podem ficar desativadas. [Gateway Intents](https://docs.discord.com/developers/events/gateway#gateway-intents) · [Eventos de membros do Discord](https://docs.discord.com/developers/events/gateway-events#guild-member-add)

## Permissões e hierarquia

Posicione o cargo do bot acima dos cargos de equipe que ele gerencia. Para criação e gestão, conceda **Gerenciar cargos**, **Gerenciar canais**, **Ver canal**, **Enviar mensagens**, **Ler histórico de mensagens**, **Anexar arquivos**, **Inserir links**, **Adicionar reações**, **Conectar** e **Falar**. Use permissões específicas e mantenha **Administrador** desativado para o bot. A leitura do log de auditoria do Discord para investigação cabe à conta humana autorizada. [Permissões do Discord](https://docs.discord.com/developers/topics/permissions)

A criação aplica as mesmas substituições locais na categoria e nos canais. `@everyone` tem **Ver canal** negado, o cargo da equipe recebe as permissões de uso e o bot recebe acesso de gestão. Na homologação, confira também o acesso efetivo do proprietário e de contas com **Administrador**, que podem ignorar as substituições, e revise concessões manuais por cargo ou membro.

## Painel e canal de auditoria

1. Crie um canal de texto para a Central, com acesso para os membros e com **Ver canal** e **Enviar mensagens** para o bot. Preencha `DISCORD_TEAM_PANEL_CHANNEL_ID`. Após registrar os comandos e iniciar o bot, uma conta em `DISCORD_ADMIN_USER_IDS` publica com `/admin painel publicar`.
2. Crie um canal de texto privado para a auditoria. Negue explicitamente **Ver canal** a `@everyone` e conceda visualização diretamente ao bot e aos membros da lista administrativa. Concessões de visualização por cargo ou a membros fora da lista bloqueiam a publicação. Conceda **Enviar mensagens** ao bot, configure `DISCORD_LOG_CHANNEL_ID` e reinicie.
3. Confirme a privacidade com uma conta comum. Execute `/help` e compare a resposta privada com o registro no canal de logs. Expulsão e renomeação concluídas, revisão de liderança, sucessão automática, exclusão automática e falhas de reconciliação podem notificar até 100 IDs autorizados por mensagem. Se o canal não for configurado, ficar indisponível ou falhar nas validações, consulte o histórico local. [Falhas de publicação](recuperacao.md#falhas-na-publicação-da-auditoria)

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

## Sprint 15 — homologação experimental na Vercel Daemons

O experimento usa um projeto Vercel Hobby dedicado a uma aplicação Discord instalada exclusivamente no servidor de testes autorizado. A Vercel Daemons está em beta público e executa daemons apenas no ambiente chamado **Production** do projeto Vercel. Use esse ambiente do projeto experimental com credenciais e IDs de testes. Comece com um SQLite novo e use dados descartáveis durante todo o ensaio. [Visão geral da Vercel Daemons](https://vercel.com/docs/daemons)

### Configuração e deploy manual

1. Crie um projeto Hobby dedicado (por exemplo, `gadget-bot-homologacao`), sem integração Git para deploy automático. Mantenha a raiz na raiz do repositório. O [`vercel.json`](../vercel.json) define `gadget-bot` com o [`Dockerfile`](../Dockerfile) como entrada, uma instância em `iad1`, 1 GiB de RAM, 1 vCPU e 90 segundos para o encerramento gracioso. O daemon usa o Gateway de saída e não escuta portas. A saída estática separada, `vercel-static`, contém apenas uma página 404 genérica gerada pelo build. [Referência de configuração](https://vercel.com/docs/daemons/config-reference)
2. Em **Settings → Environment Variables**, configure as variáveis da tabela abaixo para **Production**. Marque `DISCORD_TOKEN` como **Sensitive**. O Node recebe os valores no ambiente do processo. A Vercel também repassa as variáveis como argumentos de build, por isso o Dockerfile não declara nem consome argumentos para elas. Mantenha o token fora do contexto de build, da linha de comando e dos logs. [Variáveis sensíveis](https://vercel.com/docs/environment-variables/sensitive-environment-variables)
3. Confirme o ID da aplicação e o ID do servidor de testes. Em um checkout local de testes, use o [procedimento de registro](../README.md#registro-de-comandos) se os comandos ainda não estiverem registrados. Pare qualquer execução que use a mesma aplicação Discord, inclusive local ou em systemd, e confirme o encerramento.
4. Após aprovação, use uma cópia limpa da revisão aprovada, contendo apenas arquivos versionados e revisados. Confira que ela está sem `.env`, bancos, backups ou outras credenciais. Com a Vercel CLI, vincule essa cópia ao projeto experimental com `vercel link` e confira o nome do projeto e o escopo selecionados. Execute manualmente `vercel deploy --prod` nessa cópia. Use o build remoto da Vercel. [Deploy pela CLI](https://vercel.com/docs/cli/deploy)

| Variável | Obrigatória | Valor no projeto experimental |
| --- | --- | --- |
| `DISCORD_TOKEN` | Sim | Token da aplicação de testes. |
| `DISCORD_CLIENT_ID` | Sim | ID da aplicação de testes. |
| `DISCORD_GUILD_ID` | Sim | ID do servidor de testes autorizado. |
| `DISCORD_LOG_CHANNEL_ID` | Não | ID do canal privado de auditoria de testes. Configure para validar a publicação da auditoria. |
| `DISCORD_ADMIN_USER_IDS` | Não | IDs das contas administrativas de testes, separados por vírgulas. Configure ao menos uma conta para validar o painel. |
| `DISCORD_TEAM_PANEL_CHANNEL_ID` | Não | ID do canal da Central de Equipes de testes. Configure para validar o painel. |
| `DISCORD_TEAM_RECRUITMENT_ROLE_IDS` | Não | Até 25 IDs de cargos de recrutamento de testes, separados por vírgulas. |

### Logs, cotas e interrupção

- Em **Daemons → gadget-bot**, acompanhe instâncias, reinícios e consumo de CPU e memória. Em **Logs**, filtre por `daemon:gadget-bot` para ver o `stdout` e `stderr` do bot. Confira `Banco SQLite inicializado. Conectando ao Discord.` e `Bot GADGET conectado ao Discord.`. [Logs e uso do daemon](https://vercel.com/docs/daemons/managing-daemons#viewing-daemon-logs)
- O Hobby oferece instâncias de 1 ou 2 GiB com 1 vCPU e cotas mensais por equipe de **5 horas de CPU ativa** e **420 GB-horas de memória provisionada**, compartilhadas entre os projetos. A memória conta enquanto a instância estiver ligada, inclusive ociosa. Ao atingir uma das cotas, a Vercel para os daemons da equipe até o início do próximo mês em UTC ou a mudança para Pro. Use janelas curtas de teste e confira a cota antes de iniciar. A beta usa Linux `amd64`, sem autoscaling ou execução em Preview. [Limites da Vercel Daemons](https://vercel.com/docs/daemons/limits)
- Para interromper, abra **Daemons → gadget-bot → Scale**, defina **0** em todas as regiões e confirme em **Scale Daemon**. Aguarde zero instâncias e procure `Conexão com o Discord encerrada.` e `Banco SQLite encerrado.` nos logs. A Vercel envia `SIGTERM` e pode forçar a saída ao fim dos 90 segundos. O ajuste manual permanece nos próximos deploys. Para retomar, use **Clear scaling overrides** após confirmar que nenhuma outra instância usa a aplicação de testes. [Parada e escala](https://vercel.com/docs/daemons/managing-daemons#stopping-a-daemon)

### SQLite efêmero e operação com uma instância

O SQLite é gravado em `/app/data/gadget.sqlite` dentro do container. A Vercel Daemons não oferece armazenamento local persistente. Considere perdidos os dados a cada reinício, substituição ou novo deploy, incluindo vínculos, painel, cooldowns, reservas e auditoria local. Os cargos, canais e mensagens criados no Discord sobrevivem ao container. Antes de recomeçar com um banco vazio, revise e limpe os recursos descartáveis da rodada anterior no servidor de testes. [Limites de persistência](https://vercel.com/docs/daemons/limits#unsupported-features)

Duas instâncias com o mesmo token podem processar o mesmo evento ou interação, executar ações concorrentes no Discord e manter bancos divergentes. A Vercel pode sobrepor versões durante deploys e rollbacks, mesmo com uma instância configurada. Antes de atualizar ou reverter, aplique a escala zero, aguarde a parada completa, faça o deploy ou rollback, revise os recursos do Discord e só então limpe o ajuste manual para retomar com uma instância. [Comportamento durante deploys](https://vercel.com/docs/daemons/managing-daemons#deploying-changes-to-a-daemon)

### Roteiro de homologação

1. No checkout de testes, execute `npm ci` e `npm test`. Com Docker disponível, construa e verifique a imagem sem carregar credenciais. O segundo comando roda sem rede, verifica o UID e abre e fecha um SQLite novo em um container descartável.

   ```bash
   docker build --platform linux/amd64 -t gadget-bot:sprint15 .
   docker run --rm --platform linux/amd64 --network none \
     --entrypoint node gadget-bot:sprint15 --input-type=module -e '
       import { openDatabase } from "./src/database/connection.js";
       if (process.getuid() === 0) throw new Error("O container está rodando como root.");
       const db = openDatabase();
       db.close();
     '
   ```

2. Faça o deploy manual no projeto experimental. Em **Daemons**, confira uma única instância de `gadget-bot` em `iad1` com 1 GiB. Acompanhe os logs até a inicialização do SQLite e a conexão ao Gateway. No domínio do deploy, verifique que `/src/index.js`, `/package.json`, `/data/gadget.sqlite` e `/.env` retornam 404 ou são bloqueados pela proteção do deploy.
3. Somente no Discord de testes, compare `/help` entre uma conta administrativa e uma conta comum. Publique a Central com `/admin painel publicar`, crie e exclua uma equipe descartável e confira que os registros chegam ao canal privado de auditoria e que a conta comum não pode vê-lo. Acompanhe a conexão e os reinícios em **Daemons** durante a janela de testes.
4. Pare o daemon pela escala zero e confirme o fechamento do SQLite nos logs. Se for ensaiar a retomada, faça-a com recursos descartáveis e verifique como a inicialização se comporta com o banco vazio. Ao encerrar a homologação, deixe a escala em zero e registre a revisão, o período da janela, os resultados e eventuais falhas.

## SQLite e migrações

A inicialização abre ou cria `data/gadget.sqlite`, habilita chaves estrangeiras e aplica as migrações em ordem, em uma transação, antes de conectar ao Discord. `schema_migrations` guarda o histórico e os checksums. Uma falha reverte o lote e um histórico incompatível interrompe a inicialização. Evolua o banco por novas migrações numeradas.

A migração `011_transactional_audit.sql` guarda intenções junto das reservas e correlaciona resultados por `operation_id`. A [migração 012](../src/database/migrations/012_member_reconciliation.sql) acrescenta revisão de liderança, saídas pendentes e deduplicação de eventos automáticos. A [migração 013](../src/database/migrations/013_leadership_recovery.sql) persiste o prazo e o retorno, as informações de saídas adiadas e as reservas de recuperação de cargo. O bot processa as revisões com prazo na inicialização, em eventos de membros e a cada 30 segundos enquanto o servidor está disponível. Resultados auditáveis são gravados antes da publicação. As chamadas ao Discord ficam fora das transações. IDs são armazenados como texto e datas como ISO 8601 UTC. O diretório de dados, seus arquivos auxiliares e os backups ficam fora do Git.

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

**A validação manual da Sprint 13.1 está pendente.** A saída de integrante comum e o cooldown já foram confirmados na Sprint 13. Execute o roteiro no servidor de testes com **A** em `DISCORD_ADMIN_USER_IDS` e **B** fora da lista. Comece com duas contas sem equipe e use equipes descartáveis. Abra confirmações de exclusão em um canal que será preservado.

1. Registre os comandos e inicie o bot. Compare `/help` das duas contas. Confirme que **B** recebe recusa em comandos administrativos. Com **A**, publique a Central, republique e reinicie o bot. Confira a mesma mensagem, os três botões e a auditoria. Verifique que **B** não lê o canal de logs.
2. Com **A**, crie uma equipe aberta. Confira confirmação, cargo sem permissões globais, categoria, quatro canais sincronizados e links privados. Com **B**, confirme a ausência de acesso antes de ingressar. Teste nome duplicado variando caixa e espaços com **B** e segunda criação com **A**. Com dados de teste de mais de cinco equipes, confira paginação, equipes abertas, fechadas e lotadas, além da ausência de canais privados na busca. Verifique que os vínculos persistem após reiniciar.
3. Entre com **B** pela busca, cancele uma saída e confirme outra. Confira cargo, ocupação e cooldown em Brasília antes e depois de reiniciar. Verifique o bloqueio da entrada voluntária e da saída direta do líder.
4. Com **A**, edite descrição, funções e recrutamento. Renomeie a equipe, confira IDs e acesso, e tente um nome já usado. Confira que apenas a renomeação notifica administradores. Com recrutamento fechado, envie um convite a **B**, confira a DM e recuse. Desative as DMs de **B**, envie novamente e aceite em **Minha equipe** durante o cooldown. Confira ocupação, vínculos e auditoria.
5. Tente excluir como líder com dois integrantes e confira o bloqueio. Abra uma confirmação de expulsão com **A**, transfira para **B** e teste a confirmação antiga e o novo `/help`. Com **B**, cancele e depois confirme a expulsão de **A**. Verifique o cooldown e a notificação no canal privado. Como líder único, cancele uma exclusão e confirme outra. Confira a remoção de recursos e a reutilização do nome.
6. Crie uma equipe fechada com **B**. Com **A**, cancele e depois confirme a própria adição administrativa. Remova a própria associação e adicione novamente durante o cooldown. Tente remover **B** sem sucessor e depois indique **A**. Confira sucessão, cargo e cooldown. Teste o reset do cooldown ativo de **B**. Confira que a remoção do líder único orienta a usar a exclusão administrativa. Teste a exclusão administrativa também com os dois integrantes e confira a preservação de cooldowns.
7. Valide a proteção da exclusão com uma equipe descartável. Se a conta tiver permissão, adicione um canal descartável externo à categoria. Confira que a operação para sem remover os recursos. Mova o canal externo para fora e retome com nova confirmação. Verifique o canal preservado e a auditoria. Use o [guia de recuperação](recuperacao.md) para ensaiar respostas incertas em condições controladas e confira a trilha local com publicação indisponível.
8. **Reconciliação da Sprint 13.** Com **A** como líder e **B** como integrante comum, saia do servidor com **B**. Confira vaga liberada, recursos preservados e auditoria de saída, vínculo e cooldown. Volte com **B** e verifique que vínculo e cargo não voltam automaticamente. Reintegre por convite. Repita a saída com o bot desligado e confira a reconciliação ao iniciar. Reinicie novamente e verifique que os avisos não se repetem.
9. **Retorno no prazo.** Transfira a liderança para **B** e mantenha **A** na equipe. Salve os IDs dos recursos e abra uma confirmação de transferência com **B**. Saia do servidor com **B**. Confira com **A** o prazo em Brasília, o aviso administrativo e a preservação da equipe. Volte com **B** antes das 24 horas. Confira a restauração do cargo, o acesso aos quatro canais, a auditoria e a recusa da confirmação antiga.
10. **Atualizar acesso.** Repita a saída de **B**. Antes do retorno, use **A** com os privilégios necessários no Discord de testes para colocar temporariamente o cargo do bot abaixo do cargo da equipe. Volte com **B** e confira a revisão preservada, a visibilidade do botão só para **B** e a recusa enquanto a hierarquia estiver inadequada. Abra **Minha equipe** novamente e tenha o botão pronto. Corrija a hierarquia e clique antes da próxima verificação periódica. Confira o acesso e a origem na auditoria. Se a verificação automática chegar primeiro, repita com uma equipe descartável.
11. **Sucessão e reinicialização.** Com **B** como líder e **A** como integrante, saia com **B** e reinicie o bot durante o prazo. Confira que a data-limite permanece a mesma. Aguarde as 24 horas com **B** fora e verifique a liderança de **A**, o aviso privado, a auditoria e o cooldown do vínculo encerrado. Volte com **B** e confira a ausência do cargo e do botão. Em uma rodada separada, com **B** ausente, teste a escolha administrativa de **A** antes do prazo e confira a ausência de uma transferência automática posterior.
12. **Líder único e revisão.** Com **B** sozinho numa equipe descartável, saia do servidor. Confira com **A** a exclusão automática dos quatro canais, da categoria e do cargo, com auditoria. Repita com um canal descartável externo dentro da categoria para verificar que a tentativa para antes de apagar recursos. Mova o canal externo para fora e retome pela via administrativa. [Exclusão parcial](recuperacao.md#exclusão-parcial)

## Checklist para liberar o servidor oficial

- [ ] Homologação manual concluída no servidor de testes, incluindo a Sprint 13.1.
- [ ] Aprovação do deploy oficial registrada e ambientes conferidos.
- [ ] Aplicação privada, intents conferidas, credenciais fora do Git e permissões restritas no host.
- [ ] Cargo do bot acima dos cargos de equipe, com permissões mínimas e sem **Administrador**.
- [ ] Painel e auditoria nos canais corretos. Acesso efetivo conferido com contas autorizada e comum, incluindo overwrites, proprietário e administradores do Discord.
- [ ] Migrações verificadas, SQLite íntegro e reservas revisadas. Backup testado e guardado fora do host.
- [ ] Comandos registrados exclusivamente no servidor pretendido após aprovação. Confira `/help`, painel e auditoria.

Consulte as [ressalvas históricas de segurança](security_best_practices_report.md) ao revisar a configuração.
