# Recuperação

## Diagnóstico e precauções

1. Identifique o ambiente pelo checkout, banco, aplicação, `DISCORD_GUILD_ID` e IDs dos canais. Anote a revisão do Git e os IDs internos da equipe ou da operação. Comece pelo terminal, pela confirmação privada e pela auditoria local.
2. Antes de qualquer correção, pare todas as instâncias e scripts que gravem no banco, confirme que a operação original parou e faça um [backup verificado](operacao.md#backup-e-restauração). Para a retomada por comando do Discord, reinicie uma única instância depois da preparação.
3. Qualquer recuperação em produção exige aprovação explícita, confirmação do ambiente e backup prévio. Os scripts de renomeação e intervenção comparam o ID informado com `DISCORD_GUILD_ID`, mas a igualdade só confirma a configuração carregada. A distinção entre teste e produção depende do operador. Alterações no Discord em produção cabem ao responsável autorizado sob aprovação.
4. Compare os IDs e o estado efetivo no Discord com o SQLite antes de gravar. Uma intenção sem resultado indica incerteza. Trate falhas de API como estado desconhecido. Se os recursos ou vínculos divergirem da operação esperada, mantenha a reserva e investigue.

### Consultas somente leitura

Na raiz do checkout confirmado, use uma conexão com `readOnly: true`. Estas consultas mostram o histórico e ajudam a correlacionar intenções e resultados.

```bash
node --input-type=module -e '
  import { DatabaseSync } from "node:sqlite";
  using db = new DatabaseSync("data/gadget.sqlite", { readOnly: true });
  console.table(db.prepare("SELECT version, name, applied_at FROM schema_migrations ORDER BY version").all());
  console.table(db.prepare("SELECT occurred_at, action, result, operation_id FROM audit_logs ORDER BY occurred_at DESC LIMIT 5").all());
  console.table(db.prepare("SELECT started_at, kind, operation_id FROM audit_operation_intents ORDER BY started_at DESC LIMIT 5").all());
'
```

Para a equipe em análise, execute as consultas abaixo nessa mesma conexão somente leitura, preparando e executando cada instrução com o ID do servidor e o ID interno verificados.

```sql
SELECT id, state, creation_stage, leader_id, role_id, category_id, leadership_review_at,
       leadership_review_until, leadership_returned_at, leadership_abandoned
  FROM teams WHERE guild_id = ? AND id = ?;
SELECT user_id, joined_at FROM team_members WHERE guild_id = ? AND team_id = ?;
SELECT c.purpose, c.channel_id FROM team_channels c JOIN teams t ON t.id = c.team_id
  WHERE t.guild_id = ? AND c.team_id = ?;
SELECT id, user_id, role_id, kind, state, discord_confirmed_at, invite_id, actor_id, removal_reason,
       admin_motive, successor_id
  FROM team_participation_operations WHERE guild_id = ? AND team_id = ?;
SELECT user_id, binding, departed_at, leader_alone FROM team_member_departures WHERE guild_id = ? AND team_id = ?;
SELECT r.id, r.state FROM team_leadership_recoveries r JOIN teams t ON t.id = r.team_id
  WHERE t.guild_id = ? AND t.id = ?;
```

Os comandos identificados abaixo como **escrita** alteram dados, podem liberar reservas ou executar ações no Discord. Use-os somente no procedimento aplicável e com as precauções acima.

## Painel interrompido

Se uma publicação ficou sem confirmação, consulte `team_panel_publications` e `team_panels` pelo servidor. Para edição, use `message_id`; para criação, confira o canal e o `nonce`. Correlacione a intenção da auditoria pelo identificador da operação. Com o processo parado e o backup conferido, o responsável compara a mensagem real com a reserva e reconcilia o registro de painel ativo antes de liberar a reserva. Mantenha a reserva se a identidade ou o resultado da publicação continuar incerto.

## Criação incompleta

A migração `004_teams.sql` adiciona `teams`, `team_members`, `team_channels` e `team_recruitment_roles`. O SQLite reserva o nome e a associação do líder antes da primeira escrita no Discord. Cada recurso confirmado é gravado pelo ID, e a equipe só fica `active` após atribuir o cargo ao líder. As operações incertas permanecem como `needs_review`. Uma interrupção abrupta pode deixar a etapa em `creating`.

1. Pare todas as instâncias do bot e faça um backup. Consulte a linha de `teams` em `creating` ou `needs_review` e seus IDs em `team_channels`. Se existir uma linha em `team_deletions` ou `team_renames`, use o procedimento de recuperação correspondente. A coluna `creation_stage` indica a última etapa registrada antes de uma operação.
2. No servidor de testes, procure o motivo `GADGET equipe <ID interno>` no log de auditoria do Discord com uma conta que já tenha acesso. Compare os IDs com o SQLite para localizar também recursos cuja resposta se perdeu. Use a identidade dos recursos, nunca só o nome, para confirmar que foram criados por essa tentativa.
3. Revise a categoria antes de removê-la. Remova apenas os canais, a categoria e o cargo comprovadamente criados pela tentativa, nessa ordem. Se a categoria contiver canais adicionados por terceiros ou persistir dúvida sobre um recurso, mantenha a reserva e investigue antes de prosseguir.
4. Somente após confirmar que a tentativa foi revertida, libere a linha da equipe incompleta. **Escrita no SQLite.** Na raiz do projeto, substitua os dois valores pelos IDs verificados e execute com o bot parado. Os vínculos da tentativa são removidos pelo SQLite, e `audit_logs` mantém seu histórico.

```bash
node --input-type=module -e '
  import { DatabaseSync } from "node:sqlite";
  using db = new DatabaseSync("data/gadget.sqlite", { enableForeignKeyConstraints: true });
  const [guildId, teamId] = process.argv.slice(1);
  const result = db.prepare("DELETE FROM teams WHERE guild_id = ? AND id = ? AND state IN (?, ?) AND NOT EXISTS (SELECT 1 FROM team_deletions WHERE team_id = teams.id) AND NOT EXISTS (SELECT 1 FROM team_renames WHERE team_id = teams.id)")
    .run(guildId, teamId, "creating", "needs_review");
  console.log(`Reservas liberadas: ${result.changes}`);
' ID_DO_SERVIDOR ID_INTERNO_DA_EQUIPE
```

## Entrada, saída ou expulsão pendente

`005_team_participation.sql` cria `team_cooldowns` e `team_participation_operations`. A reserva abrange servidor, conta, equipe e cargo. Uma resposta incerta do Discord ou uma falha ao concluir no SQLite preserva a operação para revisão. Um desligamento abrupto pode deixar a operação em `applying`. A vaga de uma entrada pendente continua reservada até a reconciliação. Nenhuma transação SQLite fica aberta durante a chamada ao Discord.

1. Pare todas as instâncias do bot e faça um backup. Consulte `team_participation_operations` pelo ID da operação. Anote `guild_id`, `user_id`, `team_id`, `role_id`, `kind`, `state` e `discord_confirmed_at`, quando preenchido. No Discord, o motivo da operação contém `GADGET participação <ID da operação>`.
2. Confira o vínculo atual em `team_members` e o cargo real do usuário no servidor de testes. Para reverter uma entrada ainda sem vínculo, confirme a ausência do cargo registrado ou retire apenas esse cargo se a operação o tiver atribuído. Para reverter uma saída cujo vínculo ainda consta no SQLite, confirme que o usuário ainda possui o cargo registrado ou restaure apenas esse cargo. A reversão da saída conserva o vínculo e não inicia cooldown. Se os IDs ou o estado divergirem, mantenha a reserva para investigação. Se o membro saiu do servidor, confira o procedimento de [reconciliação](#reconciliação-de-integrantes-e-liderança-ausente) antes de tentar restaurar qualquer cargo.
3. Depois de verificar a correspondência entre cargo e vínculo, libere somente a reserva reconciliada. **Escrita no SQLite.** Com o bot ainda parado e a partir da raiz do projeto, use os IDs verificados no comando abaixo. O histórico em `audit_logs` permanece disponível.

```bash
node --input-type=module -e '
  import { DatabaseSync } from "node:sqlite";
  using db = new DatabaseSync("data/gadget.sqlite", { enableForeignKeyConstraints: true });
  const [guildId, userId, operationId] = process.argv.slice(1);
  const result = db.prepare("DELETE FROM team_participation_operations WHERE guild_id = ? AND user_id = ? AND id = ? AND state IN (?, ?)")
    .run(guildId, userId, operationId, "applying", "needs_review");
  console.log(`Reservas liberadas: ${result.changes}`);
' ID_DO_SERVIDOR ID_DO_USUARIO ID_DA_OPERACAO
```

## Convites com operação pendente

A migração `006_team_invites.sql` associa a reserva de participação ao convite por `invite_id`. Em uma atribuição de cargo incerta, o convite permanece vinculado à reserva. Consulte o estado do convite, a associação e o cargo. Use o procedimento de entrada pendente ou o de reconciliação se houver saída do servidor antes de liberar a reserva. A falha de DM é independente do aceite. Se só a DM falhou, o destinatário pode usar **Minha equipe**.

## Renomeação interrompida

A migração `009_team_renames.sql` reserva o novo nome e guarda o progresso por recurso. Enquanto houver uma reserva, o nome antigo continua no SQLite e a equipe fica temporariamente indisponível para novas operações. O nome novo e os demais campos passam a valer juntos após a confirmação dos dois recursos.

1. Pare todas as instâncias do bot e faça um backup. Consulte a linha em `team_renames` pelo ID do servidor e ID interno da equipe. Compare os IDs, os nomes e as permissões no Discord. Os campos `role_confirmed_at` e `category_confirmed_at` indicam as etapas já confirmadas no SQLite.
2. Se a reserva permaneceu em `running` após a interrupção, confirme que a operação parou. **Escrita no SQLite.** Altere somente essa linha para `needs_review` usando `UPDATE team_renames SET state = 'needs_review' WHERE guild_id = ? AND team_id = ? AND state = 'running'`, com os dois IDs verificados. Preserve a reserva e os campos de progresso.
3. **Escrita no Discord e no SQLite.** Execute o script abaixo com a configuração do servidor de testes. Ele verifica novamente os recursos, pula alterações já aplicadas e conclui somente se os IDs, nomes e permissões corresponderem aos dados esperados. Se encontrar divergências, mantenha a reserva e revise os recursos antes de tentar de novo.

```bash
node --env-file-if-exists=.env scripts/recover-team-rename.js ID_INTERNO_DA_EQUIPE ID_DO_SERVIDOR_DE_TESTES
```

## Exclusão parcial

1. Confirme o ID do servidor e o ID interno da equipe. Em exclusões automáticas, a coluna `team_deletions.automatic` vale `1`. Consulte a auditoria e o progresso no SQLite. `removed_at` preenchido indica remoção ou ausência confirmada. Valores vazios indicam etapas a verificar. No log do Discord, procure o motivo `GADGET • Exclusão da equipe <ID interno>`. Confira o destino, os tipos e as permissões dos recursos pelo ID.
2. Revise divergências administrativas antes de retomar. Mova para fora da categoria os canais externos que precisam ser preservados. Corrija permissões ou hierarquia e confirme o destino de qualquer recurso registrado que tenha sido movido. Mantenha a reserva se houver dúvida sobre a identidade de um recurso. A recuperação usa os IDs originais.
3. Se a reserva estiver em `needs_review`, use `/admin equipe excluir` com um motivo de recuperação, selecione a equipe marcada como **exclusão pendente** e revise a nova confirmação. O bot verifica os recursos novamente e pula as remoções já confirmadas.
4. Se a reserva permanecer em `running` após uma interrupção, pare todas as instâncias do bot e faça o backup verificado. Após confirmar que nenhuma exclusão continua em execução, altere somente o estado da reserva correspondente para `needs_review` com o comando abaixo. Depois, inicie o bot no servidor de testes e siga o passo 3. Reiniciar o bot por si só conserva a reserva.

Para consultar o progresso, execute na raiz do projeto com os dois IDs verificados.

```bash
node --input-type=module -e '
  import { DatabaseSync } from "node:sqlite";
  using db = new DatabaseSync("data/gadget.sqlite", { readOnly: true });
  const [guildId, teamId] = process.argv.slice(1);
  console.table(db.prepare(`SELECT d.state, r.kind, r.resource_id, r.removed_at
    FROM team_deletions d JOIN team_deletion_resources r ON r.team_id = d.team_id
    WHERE d.guild_id = ? AND d.team_id = ?`).all(guildId, teamId));
' ID_DO_SERVIDOR ID_INTERNO_DA_EQUIPE
```

**Escrita no SQLite.** Use este comando exclusivamente para o passo 4.

```bash
node --input-type=module -e '
  import { DatabaseSync } from "node:sqlite";
  using db = new DatabaseSync("data/gadget.sqlite", { enableForeignKeyConstraints: true });
  const [guildId, teamId] = process.argv.slice(1);
  const result = db.prepare("UPDATE team_deletions SET state = ? WHERE guild_id = ? AND team_id = ? AND state = ?")
    .run("needs_review", guildId, teamId, "running");
  console.log(`Reservas encaminhadas para revisão: ${result.changes}`);
' ID_DO_SERVIDOR ID_INTERNO_DA_EQUIPE
```

## Intervenção administrativa pendente

A migração `010_admin_participation.sql` acrescenta motivo, sucessor e origem da ação à reserva existente. Uma resposta incerta mantém a reserva. Em uma remoção de líder, o SQLite preserva o líder original e protege a equipe de outras mudanças de participação até a reconciliação.

1. Pare todas as instâncias do bot e faça backup. No servidor de testes, compare os IDs do membro, do cargo e, quando houver, do sucessor. Consulte a reserva pelo ID exibido na resposta privada ou procure em `team_participation_operations` pelas linhas do servidor com `admin_motive IS NOT NULL`. Na auditoria do Discord, procure `GADGET participação <ID da operação>`.
2. Para confirmar o efeito esperado, confira a presença do cargo na adição e a ausência na remoção. A ausência do cargo por si só não comprova que o usuário saiu do servidor. O sucessor deve continuar com o cargo da equipe. Se os dados divergirem, mantenha a reserva e revise a ação no Discord. Após a revisão, um responsável com as permissões adequadas pode acertar manualmente apenas o cargo identificado na reserva, caso decida concluir a intervenção.
3. **Escrita no SQLite e tentativa de publicação da auditoria.** Com o bot parado e a configuração do servidor de testes, execute o script. Ele consulta o estado real do cargo, conclui os vínculos e a eventual sucessão no SQLite e registra a recuperação. O script mantém a reserva se o estado esperado não for confirmado e não repete a alteração de cargo.

```bash
node --env-file-if-exists=.env scripts/recover-team-intervention.js ID_DA_OPERACAO ID_DO_SERVIDOR_DE_TESTES
```

## Reconciliação de integrantes e liderança ausente

As [migrações 012](../src/database/migrations/012_member_reconciliation.sql) e [013](../src/database/migrations/013_leadership_recovery.sql) guardam saídas pendentes em `team_member_departures`. A coluna `binding` identifica a data do vínculo ou o ID da reserva de entrada. Para o líder, consulte `teams.leadership_review_at`, `leadership_review_until` e `leadership_returned_at`, além dos eventos `team.reconcile.*` na auditoria. A migração 013 calcula o prazo das revisões antigas a partir da data registrada, sem presumir que essas equipes tinham líder único na saída.

1. Confira presença por consulta ao membro específico. HTTP 404 com código Discord `10007` comprova ausência naquele momento. Compare a data do ingresso atual com o vínculo e o prazo. Preserve dados e reservas enquanto houver timeout, falta de acesso ou divergência sem explicação.
2. Para uma saída bloqueada por reserva de participação, renomeação ou exclusão, siga o procedimento da reserva correspondente. A reconciliação volta a avaliar as saídas gravadas após o reinício.
3. Se o retorno no prazo está registrado e o acesso continua pendente, compare o cargo e a topologia com o SQLite. Verifique as substituições da categoria e dos quatro canais, o uso do cargo fora da equipe e a hierarquia do bot. Corrija as divergências comprovadas. O líder pode usar **🔄 Atualizar acesso** ou aguardar a nova verificação automática.
4. Se falta um sucessor elegível ou a ausência ficou inconclusiva, use `/admin equipe remover` com o líder registrado e um sucessor válido, ou avalie `/admin equipe excluir`. Se já existe uma reserva automática de exclusão, siga [Exclusão parcial](#exclusão-parcial). Se o líder voltou após a reserva, revise cada recurso e o progresso antes de decidir sobre a retomada. Quando os IDs registrados impedem até a criação da reserva de exclusão, a equipe permanece em revisão com `leadership_abandoned = 1` e sem prazo. Investigue os registros antes de qualquer exclusão administrativa.

### Recuperação de cargo interrompida

Uma resposta de atribuição incerta pode deixar `team_leadership_recoveries` em `needs_review`. Uma próxima tentativa elegível consulta o cargo antes de escrever. Uma interrupção abrupta pode deixar a reserva em `applying`, protegendo a equipe de transferências e exclusões concorrentes.

1. Pare todas as instâncias e scripts que escrevem no banco e faça backup. Confira no SQLite a reserva e a equipe pelos IDs. No Discord de testes, compare a presença, o ingresso atual, o vínculo e o cargo. Procure o motivo `GADGET • Recuperação da liderança <ID interno>` no log do Discord.
2. Se a liderança ainda puder ser recuperada e a operação anterior estiver encerrada, marque apenas a reserva conferida como `needs_review`. **Escrita no SQLite.** Identifique a linha por `team_id`, `id` e `state = 'applying'`. Ao reiniciar, o bot revalida o acesso e só volta a solicitar o cargo se ele continuar ausente.
3. Se a liderança precisar de intervenção administrativa, com o bot ainda parado reconcilie o efeito da escrita no Discord. Depois de confirmar que nenhuma solicitação ainda está em execução e de verificar a situação do cargo, libere exclusivamente a linha de `team_leadership_recoveries` pelos IDs conferidos de equipe e reserva. **Escrita no SQLite.** Preserve os campos de revisão na equipe e siga o procedimento administrativo aplicável.

## Divergências entre Discord e SQLite

Compare primeiro o ID do cargo, os integrantes, os canais registrados, a categoria e os overwrites. Um cargo manualmente concedido pode dar acesso mesmo sem vínculo. Um cargo ausente pode indicar alteração manual ou retorno do membro. Confira a intenção original e o estado real antes de corrigir apenas o recurso comprovadamente envolvido. Uma cópia restaurada do SQLite não restaura recursos e mensagens no Discord.

## Falhas na publicação da auditoria

Confira as mensagens de diagnóstico do processo, o ID e tipo do canal, a disponibilidade, as permissões do bot e a privacidade efetiva. A [configuração do canal](operacao.md#painel-e-canal-de-auditoria) descreve as concessões esperadas. Preserve os registros em `audit_logs` e confira `audit_operation_intents` para operações interrompidas. `publication_pending = 1` indica um registro ainda elegível para tentativa. Valor `0` não confirma entrega. A inicialização processa eventos automáticos elegíveis. Uma tentativa já reivindicada fica com seu registro local e repetir uma ação de domínio pode duplicar seus efeitos.
