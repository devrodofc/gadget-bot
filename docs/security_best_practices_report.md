# Auditoria de segurança e estabilidade — Sprint 11

Registro histórico das Sprints 11 e 11.1. As referências de código e as ressalvas retratam as revisões auditadas. Para a configuração e o estado atual da homologação, consulte o [guia de operação](operacao.md).

## Atualização da Sprint 11.1

**APROVADO COM RESSALVAS DE CONFIGURAÇÃO.** O código cobre a atomicidade local e as concessões observáveis de visualização. A liberação para o servidor oficial continua condicionada ao acesso efetivo de proprietários, administradores e demais contas, à hierarquia do bot e à revisão das reservas. A verificação usou SQLite temporário e mocks do Discord.

### Ressalvas tratadas

| Achado | Correção da Sprint 11.1 | Evidência |
| --- | --- | --- |
| S11-07 · Auditoria entre commits | A [migração 011](../src/database/migrations/011_transactional_audit.sql) preserva o histórico, grava intenções em `audit_operation_intents` e correlaciona resultados por `operation_id`. O resultado auditável fica na transação da alteração local ou da finalização da reserva. | `tests/transactional-audit.test.js:54` injeta falha no reset e na emissão de convite. A partir da linha 87, reabre uma reserva após falha de finalização e verifica a reconciliação sem repetir a alteração remota. |
| S11-07 · Publicação | A publicação reivindica no SQLite um registro já gravado antes de enviá-lo. Uma falha deixa o histórico intacto. Uma reivindicação consumida impede nova tentativa automática para o mesmo registro. O envio fica fora da transação. | `src/services/audit.js:218`, `tests/transactional-audit.test.js:169`. Os testes de painel e exclusão simulam o Discord concluir o trabalho sem o SQLite concluir a finalização. |
| S11-06 · Concessões visíveis | O canal de auditoria exige negação explícita para `@everyone` e autoriza concessões individuais de visualização ao bot e à lista administrativa. Concessões por cargo, concessões individuais fora da lista e `Administrator` em `@everyone` mantêm os logs locais e geram diagnóstico no terminal. Ingressos conferem categoria, vínculo, sincronização e concessões nos canais registrados antes de atribuir o cargo. | `src/services/channel-privacy.js:3`, `src/modules/teams/channel-privacy.js:7`, `tests/transactional-audit.test.js:191` e `:217`. Os avisos às contas autorizadas continuam cobertos. |

A gravação local cobre alterações de equipes, recrutamento, participação, cooldowns, liderança, estado dos convites, intervenções e painel. Operações com escrita no Discord gravam a intenção junto da reserva antes da chamada. A entrega de convites por DM ganha intenção própria vinculada ao convite persistido. O resultado dessa entrega é independente da emissão do convite, que continua válido se a entrega falhar.

### Limitações remanescentes

- SQLite e Discord são independentes. Se o processo cair depois de uma chamada remota, a intenção e os dados da reserva permitem revisar o que ocorreu. Uma intenção sem resultado não comprova falha nem sucesso. Em operações parciais, confira os recursos pelos IDs antes de reconciliar.
- O estado de publicação indica elegibilidade ou reivindicação da tentativa, sem confirmar a entrega no Discord. Uma queda antes ou durante o envio pode deixar um registro disponível apenas no SQLite. Não há reenvio automático de publicação ou de DM após reiniciar.
- Os overwrites não limitam o proprietário nem outros usuários com `Administrator`. O bot não enumera todos os membros para provar quem possui essas permissões. Cargos de equipes atribuídos manualmente e alterações administrativas entre a verificação e o uso também exigem inspeção real. [Permissões e overwrites do Discord](https://docs.discord.com/developers/topics/permissions#permission-overwrites)
- A liberação do painel, renomeações, exclusões e alterações de participação pendentes continua condicionada às verificações manuais de recuperação descritas no README à época (hoje no [guia de recuperação](recuperacao.md)). Não foram adicionadas intents privilegiadas ou rotinas de alteração de permissões.

### Arquivos e evidências

- **Persistência e publicação** — `src/database/migrations/011_transactional_audit.sql`, `src/database/transaction.js`, `src/services/audit.js` e `src/services/mutation-audit.js`.
- **Domínio e entrada** — serviços de equipes em `src/modules/teams/`, comandos de convite e painel, manipuladores de criação, exclusão, convites, participação, gerenciamento e intervenções e a composição em `src/index.js`. Os scripts de recuperação administrativa e de renomeação usam a mesma gravação transacional.
- **Privacidade** — `src/services/channel-privacy.js`, `src/modules/teams/channel-privacy.js` e as verificações de ingresso e publicação.
- **Regressões** — `tests/transactional-audit.test.js` e `tests/team-deletion.test.js:520`. Os testes existentes de migração, painel e convites acompanham o novo histórico e as reservas persistentes.
- **Validação** — 128 testes aprovados, `npm audit --omit=dev` com zero vulnerabilidades reportadas e `git diff --check` aprovado. O banco real e o servidor oficial ficaram fora dos testes.

### Checklist de liberação no servidor oficial

1. Confirme o servidor configurado e a lista de administradores autorizados. Revise quais contas têm `Administrator` e quem controla o acesso a cargos de equipe.
2. Configure a auditoria com negação explícita de **Ver canal** para `@everyone`. Conceda visualização ao bot e aos administradores pelo ID do membro. Valide o acesso a partir de uma conta comum e os avisos de renomeação e expulsão para os administradores autorizados.
3. Confira categorias, sincronização dos canais e atribuições dos cargos pelo ID. Verifique se os cargos de equipe estão abaixo do bot e se membros externos ficam sem acesso.
4. Faça backup antes da migração 011. Revise as reservas com o bot parado, correlacione-as pelos IDs e confirme o estado real no Discord antes da recuperação.
5. Em homologação, simule falha no canal de auditoria e uma operação interrompida. Confira a trilha local e a ausência de repetição do efeito.

## Avaliação original da Sprint 11

**APROVADO COM RESSALVAS.** Cinco problemas foram corrigidos e têm regressões cobrindo as condições em que ocorriam. A liberação no servidor oficial depende da revisão de acesso efetivo aos canais, da hierarquia dos cargos e da reconciliação das reservas existentes. A auditoria executou apenas testes locais com mocks e SQLite temporário.

## Achados

### CRÍTICO

Nenhum achado confirmado no escopo analisado.

### ALTO

| ID e local | Evidência e impacto | Correção ou recomendação | Teste e status |
| --- | --- | --- | --- |
| S11-01 · `src/modules/teams/participation.js:154` | Ingressos confiavam no ID persistido do cargo. Se alguém passasse a conceder permissões globais ao cargo no Discord, um ingresso pela busca ou por convite ainda podia atribuí-lo. | Consultar o cargo pelo ID no servidor antes da atribuição. Exigir cargo sem permissões globais, sem gerenciamento por integração e sem menção. Se a consulta falhar, liberar a reserva sem alterar o cargo. | `tests/team-participation.test.js:347` cobre cargo privilegiado, gerenciado, divergente e timeout. **Corrigido.** |
| S11-02 · `src/services/audit.js:210` | O bloqueio explícito de **Ver canal** para `@everyone` só era exigido para expulsões e renomeações com aviso. Um canal público configurado podia receber os demais registros, incluindo motivos administrativos. | Exigir o bloqueio em toda publicação. Conservar os eventos locais se a privacidade mínima não for confirmada. Manter as notificações já aprovadas. | `tests/audit.test.js:230` verifica persistência local e ausência de envio para evento comum e expulsão. **Corrigido.** |
| S11-06 · `src/modules/teams/creation.js:158`, `src/services/audit.js:219` | A criação confere os overwrites iniciais. A negação a `@everyone` pode ser sobreposta por outra concessão de cargo ou membro. Um cargo de equipe atribuído manualmente também concede acesso fora do controle do SQLite. O proprietário e usuários com **Administrador** ignoram overwrites. | Revisar as permissões efetivas com contas de teste, sincronização dos canais e cargos atribuídos. Uma política automatizada para leitores do canal de auditoria exige definir quem está autorizado e obter aprovação. [Permissões do Discord](https://docs.discord.com/developers/topics/permissions#permission-overwrites) | Os mocks confirmam a criação com overwrites esperados e o bloqueio quando falta a negação a `@everyone`. A exposição efetiva depende do servidor. **Validação operacional pendente.** |

### MÉDIO

| ID e local | Evidência e impacto | Correção ou recomendação | Teste e status |
| --- | --- | --- | --- |
| S11-03 · `src/modules/teams/participation.js:96` | Uma adição administrativa podia ocupar a última vaga reservada por ingresso comum. O ingresso comum já podia ter atribuído o cargo quando a gravação do vínculo falhasse por lotação. | A transação da adição administrativa protege a vaga já prometida. Após a conclusão da reserva, a adição administrativa continua podendo exceder a capacidade. | `tests/admin-interventions.test.js:288` disputa a mesma equipe em duas conexões SQLite. **Corrigido.** |
| S11-04 · `src/modules/teams/creation.js:90` | Na reversão da criação, a listagem REST usada para verificar filhos da categoria omitia canais ofuscados. A remoção da categoria podia desanexar um filho externo invisível ao bot. | Conferir também o inventário do Gateway e manter a categoria para revisão se houver filho desconhecido ou se o inventário estiver indisponível. [Listagem de canais](https://docs.discord.com/developers/resources/guild#get-guild-channels) · [Exclusão de categoria](https://docs.discord.com/developers/resources/channel#deleteclose-channel) | `tests/team-creation.test.js:360` simula filho ofuscado e Gateway indisponível. **Corrigido.** |
| S11-07 · `src/modules/teams/participation.js:194`, `src/interactions/team-participation.js:99`, `src/services/audit.js:200` | A gravação da ação e a auditoria usam transações distintas. Queda do processo após o commit ou erro local ao inserir o log pode deixar uma ação consumada sem trilha. Falha de publicação após a gravação preserva a cópia local. | Conferir reservas e auditoria após incidentes. Avaliar gravação transacional de eventos ou fila persistente somente após aprovação da mudança de arquitetura. | `tests/audit.test.js` cobre falhas de envio e de inserção. `tests/admin-interventions.test.js:157` cobre resposta perdida e reconciliação. **Risco residual.** |

### BAIXO

| ID e local | Evidência e impacto | Correção ou recomendação | Teste e status |
| --- | --- | --- | --- |
| S11-05 · `src/interactions/team-management.js:78`, `src/interactions/team-invites.js:31`, `src/interactions/team-participation.js:38` | Algumas recusas aguardavam a publicação da auditoria antes de responder. O Discord exige resposta inicial em três segundos, abaixo do prazo usado para a auditoria. [Prazo de resposta](https://docs.discord.com/developers/interactions/receiving-and-responding#interaction-response-object) | Responder em privado antes da publicação e tentar registrar a recusa mesmo se a resposta falhar. | `tests/interaction-security.test.js:17` verifica a ordem nas três superfícies. **Corrigido.** |
| S11-08 · `src/database/connection.js:10` | O modo `0600` protege um banco novo. Um banco ou diretório preexistente conserva suas permissões no sistema de arquivos. | Verificar dono e acesso efetivo do diretório, bancos, arquivos auxiliares e backups na conta de execução. | Testes de banco verificam a criação em diretório temporário. Permissões do host oficial pendentes. **Validação operacional pendente.** |

### INFORMATIVO

- Roteamento, autocomplete e `/help` compartilham a restrição de servidor e as autorizações no servidor. Os testes cobrem DMs e outros servidores, a lista administrativa, liderança registrada no SQLite e confirmações antigas, expiradas ou duplicadas. Modais e botões foram revisados com os respectivos vínculos de usuário, canal, mensagem ou versão de liderança.
- As migrações 001–010 foram revisadas. Bancos das versões 004 e 007 migraram com vínculos e reservas preservados. `PRAGMA integrity_check` retornou `ok` e `PRAGMA foreign_key_check` retornou vazio nos bancos de migração. As consultas executadas em caminhos com entradas do usuário usam parâmetros. Os testes cobrem recuperação após reabrir o SQLite, competição entre conexões e fluxos integrados de convite, cooldown, transferência, exclusão e intervenção.
- A varredura percorreu 12 revisões alcançáveis e procurou caminhos sensíveis e padrões comuns de tokens e chaves. Nenhuma correspondência apareceu. O Git ignora `.env`, bancos, arquivos auxiliares, backups e credenciais locais. A varredura é heurística e não cobre cópias externas ao repositório. O arquivo com credenciais reais ficou fora dos testes.
- Node.js 24.23.0 e npm 11.21.3. `npm audit --omit=dev` retornou zero avisos para 25 dependências de produção resolvidas. A dependência direta continua sendo `discord.js`. A checagem do registro cobre avisos publicados.
- As consultas de participação e convites usam as chaves e os índices existentes. Para o volume atual, a auditoria não identificou razão para propor novos índices, cache de permissões ou descarte automático. Monitore o crescimento de `audit_logs`, o volume de requisições e a duração das reservas pendentes.

## Verificações antes do deploy

1. Confira `DISCORD_GUILD_ID`, o ID da aplicação, o canal do painel e a lista de administradores. Valide no servidor de testes com uma conta autorizada e outra comum, inclusive após transferir a liderança.
2. Confira o acesso ao canal de auditoria com uma conta comum. Revise concessões explícitas a cargos e membros, hierarquia do bot e permissões efetivas. Confirme que as notificações de expulsão e renomeação chegam somente aos IDs autorizados.
3. Compare cargos atribuídos e IDs dos recursos com o SQLite. Investigue canais movidos, cargos excluídos, permissões não sincronizadas e membros que saíram do servidor. O MVP usa os procedimentos manuais documentados. A política de saída do servidor permanece pendente de decisão.
4. Confira permissões de arquivos e restaure um backup em ambiente isolado. Antes do deploy, revise as reservas no SQLite. Em operações com resultado incerto, confira o estado real no Discord pelos IDs antes de reconciliar. Valide em homologação o reinício após uma resposta perdida e a auditoria com o canal indisponível.

**Evidência final** — 121 testes aprovados em `npm test`. `git diff --check` passou. As permissões e a operação do servidor oficial não fizeram parte dos testes.
