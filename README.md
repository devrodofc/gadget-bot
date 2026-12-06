# gadget-bot

Bot oficial da GADGET, comunidade universitária de desenvolvimento de jogos, Game Jams e colaboração. O bot funciona exclusivamente no Discord.

## Tecnologias

JavaScript com ES Modules, Node.js 24.23.0 LTS, npm 11.21.3, Git 2.56.1, discord.js 14.28.1 e SQLite via `node:sqlite`. A configuração do ambiente e os testes também usam recursos nativos do Node.js.

## Estrutura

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

## Instalação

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

Mantenha o token no ambiente local e fora do Git. Confirme que `DISCORD_GUILD_ID` aponta para o servidor de testes onde o bot está instalado. Deixe **Interactions Endpoint URL** em branco no Developer Portal para receber as interações pelo Gateway. [Discord Developer Portal](https://discord.com/developers/applications)

Na aplicação de testes, abra **Bot → Privileged Gateway Intents** e habilite **Server Members Intent**. O bot usa essa intent para receber saídas, expulsões e banimentos do servidor. A alteração dispensa permissões de moderação e intents de presença ou conteúdo de mensagens. [Intents privilegiadas do Discord](https://docs.discord.com/developers/events/gateway#enabling-privileged-intents)

## Registro de comandos

```bash
npm run deploy:commands
```

O script cria ou atualiza por nome os comandos da aplicação exclusivamente no servidor configurado.

## Painel de equipes

1. Crie manualmente um canal de texto no servidor de testes e confirme que o bot já pode visualizá-lo e enviar mensagens. Preencha `DISCORD_TEAM_PANEL_CHANNEL_ID` no `.env` existente.
2. Preencha `DISCORD_ADMIN_USER_IDS`, execute `npm run deploy:commands` e inicie com `npm start`. A lista é verificada na execução e no `/help`, independentemente dos cargos do Discord. O seletor de comandos do Discord pode mostrar o comando antes de o bot verificar o usuário.
3. Com uma conta da lista, execute `/admin painel publicar`. Confira a Central de Equipes no canal configurado e a confirmação privada. Execute o comando novamente para confirmar que a própria mensagem é atualizada.
4. Clique em **Criar equipe** para abrir o formulário. **Minha equipe** e **Buscar equipes** abrem consultas privadas. Reinicie o bot e teste os botões da mesma mensagem. Com uma conta fora da lista, confirme que o comando administrativo é bloqueado e fica oculto no `/help`.

O SQLite guarda um painel ativo por servidor. Se a API confirmar a exclusão da mensagem, o comando publica uma substituta. Ao configurar outro canal e publicar, a mensagem antiga permanece no histórico e seus botões se tornam inativos. Publicações e cliques são registrados na auditoria.

Se a criação ou a edição do painel ficar sem confirmação, a reserva permanece em `team_panel_publications`. O campo `message_id` identifica a mensagem de uma edição, enquanto uma criação usa o `nonce` e o canal registrados. Com o bot parado e após o backup, um responsável deve verificar a mensagem no Discord e reconciliar `team_panels` antes de liberar a reserva. A intenção fica ligada à auditoria pelo `nonce`, mesmo quando a ação exige reconciliação manual.

## Consultas de equipes

- **Minha equipe** exibe a equipe ativa, o líder, a ocupação, o recrutamento, os integrantes e os canais disponíveis. Sem equipe, orienta a usar a Central. Se houver uma criação incompleta, exibe o estado pendente.
- **Buscar equipes** lista até cinco equipes ativas por página, incluindo abertas, fechadas e lotadas. Equipes com liderança em revisão ficam fora da busca e exibem o aviso em **Minha equipe**. A navegação atualiza os resultados e fica restrita à conta que iniciou a consulta. A busca usa resumos para descrições longas e pode indicar cargos adicionais com `+N` para respeitar os limites do Discord. [Limites dos componentes do Discord](https://docs.discord.com/developers/components/reference)

Para validar, abra **Minha equipe** com uma conta participante e outra sem equipe. Confirme que o líder tem coroa, a contagem bate com os integrantes e os canais abrem pelo link. Depois, abra **Buscar equipes** com mais de cinco equipes ativas no servidor de testes, use **Próxima** e **Anterior**, e confira os limites da navegação, os estados de recrutamento e a ausência dos canais privados. Com o canal de auditoria configurado, confira os registros das consultas e da paginação.

## Participação e cooldown

- **Buscar equipes** permite entrada voluntária em equipes ativas, abertas e com vaga. O bot verifica novamente a capacidade, o vínculo, o cooldown e as operações pendentes a cada clique. Vagas reservadas aparecem como indisponíveis enquanto a ocupação mostra apenas os integrantes confirmados.
- Em **Minha equipe**, integrantes comuns podem confirmar ou cancelar a saída em privado. A confirmação vale cinco minutos, é vinculada à conta que abriu a mensagem e perde a validade ao ser usada, cancelada, substituída ou quando o bot reinicia. O líder pode transferir a liderança antes de usar a saída voluntária como integrante comum.
- Depois que o Discord confirma a retirada do cargo, o SQLite remove o vínculo e inicia o cooldown na mesma transação. A duração é de 24 horas corridas em UTC, com o término exibido no horário de Brasília. A restrição se aplica exclusivamente à entrada voluntária. Criar uma equipe, buscar equipes e abrir **Minha equipe** continuam disponíveis.

O bot usa o cargo existente da equipe para conceder e revogar o acesso. Essas duas operações usam a permissão **Gerenciar cargos** e a hierarquia já exigidas na criação. A auditoria registra entradas, saídas, cooldowns, tentativas bloqueadas e falhas. [Operações de cargos de integrantes](https://docs.discord.com/developers/resources/guild#add-guild-member-role)

### Migração 005 e recuperação

`005_team_participation.sql` cria `team_cooldowns` e `team_participation_operations`. A reserva abrange servidor, conta, equipe e cargo. Uma resposta incerta do Discord ou uma falha ao concluir no SQLite preserva a operação para revisão. Um desligamento abrupto pode deixar a operação em `applying`. A vaga de uma entrada pendente continua reservada até a reconciliação. Nenhuma transação SQLite fica aberta durante a chamada ao Discord.

1. Pare todas as instâncias do bot e faça um backup. Consulte `team_participation_operations` pelo ID da operação. Anote `guild_id`, `user_id`, `team_id`, `role_id`, `kind`, `state` e `discord_confirmed_at`, quando preenchido. No Discord, o motivo da operação contém `GADGET participação <ID da operação>`.
2. Confira o vínculo atual em `team_members` e o cargo real do usuário no servidor de testes. Para reverter uma entrada ainda sem vínculo, confirme a ausência do cargo registrado ou retire apenas esse cargo se a operação o tiver atribuído. Para reverter uma saída cujo vínculo ainda consta no SQLite, confirme que o usuário ainda possui o cargo registrado ou restaure apenas esse cargo. A reversão da saída conserva o vínculo e não inicia cooldown. Se os IDs ou o estado divergirem, mantenha a reserva para investigação.
3. Depois de verificar a correspondência entre cargo e vínculo, libere somente a reserva reconciliada. Com o bot ainda parado e a partir da raiz do projeto, use os IDs verificados no comando abaixo. O histórico em `audit_logs` permanece disponível.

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

### Validar participação no Discord

1. Reinicie o bot com `npm start` para aplicar a migração. Use o painel existente no servidor de testes.
2. Com uma conta sem equipe, abra **Buscar equipes** e confira os estados de equipe aberta, fechada e lotada. Entre em uma equipe aberta com vaga e confira o cargo, os links dos canais privados, a ocupação e a auditoria.
3. Em **Minha equipe**, abra a confirmação e cancele. Depois confirme uma nova saída e verifique a retirada do cargo, a nova ocupação e os eventos de saída e cooldown.
4. Tente entrar em outra equipe com a conta que saiu. Confira o motivo, o término em Brasília e o tempo restante antes e depois de reiniciar. Use uma conta de líder para confirmar que a saída direta fica indisponível.

## Convites de equipe

O líder registrado no SQLite de uma equipe ativa pode usar `/equipe convidar membro:@Usuário` no servidor configurado. O destinatário precisa ser um membro humano do servidor, estar sem equipe e sem operação de participação pendente. O comando exige vaga, aceita recrutamento fechado e bloqueia convites pendentes duplicados da mesma equipe para a mesma pessoa.

Os convites são gravados antes da tentativa de mensagem privada, com validade de 48 horas. A mensagem aponta para o painel já publicado. Se a entrega não for confirmada, o convite fica disponível em **Minha equipe**. A listagem privada apresenta até quatro convites por página e omite os canais das equipes convidantes.

O aceite preserva a capacidade e o vínculo único por servidor, mesmo quando ignora o cooldown e o estado do recrutamento. A reserva usa o mesmo fluxo do ingresso voluntário. Após confirmar o cargo, o bot registra o vínculo, aceita o convite e cancela os outros pendentes na mesma transação. O cooldown existente mantém seu prazo. Só o destinatário pode recusar; a recusa mantém o estado do cooldown.

A migração `006_team_invites.sql` cria `team_invites` e vincula operações de participação a um convite quando aplicável. Se a atribuição do cargo ficar incerta, o convite permanece pendente e vinculado à reserva. Use a recuperação da Sprint 06 para reconciliar o cargo com o vínculo no SQLite antes de liberar a reserva. Se um aceite foi reservado antes da expiração, a conclusão dessa operação usa a validade já verificada. Novos aceites são recusados a partir do horário de expiração.

Para a validação conjunta no servidor de testes, execute `npm run deploy:commands` e `npm start` com o painel já publicado. Confira `/equipe convidar` na seção **Líderes** do `/help` com uma conta líder e com uma sem liderança. Envie um convite em equipe fechada, verifique a DM e tente novamente com DMs bloqueadas usando outro destinatário. Abra **Minha equipe** para aceitar com uma conta em cooldown ou recusar, e confira a ocupação, os estados dos convites e a auditoria. [Mensagens privadas na API do Discord](https://docs.discord.com/developers/resources/user#create-dm)

## Gerenciamento pelo líder

Os comandos de gerenciamento usam a liderança registrada no SQLite e aparecem em **Líderes** no `/help`. A migração `007_team_leadership.sql` versiona a liderança e guarda o responsável e o motivo da restrição nas reservas de remoção. Formulários e confirmações são privados, vinculados à conta e ao canal, expiram em cinco minutos e são de uso único. Uma transferência invalida solicitações de gerenciamento abertas sob a liderança anterior.

- `/equipe editar` abre um formulário privado com nome, descrição, recrutamento e cargos profissionais preenchidos. Deixe a descrição ou os cargos vazios para limpá-los. O recrutamento controla a entrada voluntária. O fechamento aguarda as entradas voluntárias já reservadas e preserva integrantes e convites.
- Alterar o nome renomeia o cargo e a categoria existentes, com a mesma estilização Unicode da criação. Os IDs, vínculos, canais e permissões são preservados. Mudanças nos outros campos são gravadas no SQLite sem chamadas de renomeação ao Discord.
- `/equipe expulsar membro:@Usuário motivo:Motivo` exige confirmação. Depois de o Discord confirmar a retirada do cargo, o SQLite remove o vínculo e aplica a restrição de 24 horas à entrada voluntária. O motivo fica no histórico de auditoria.
- `/equipe transferir-lideranca membro:@Usuário` exige confirmação e aguarda as operações de participação pendentes da equipe. Mantém ambos como integrantes, preserva cargo e canais e cancela os convites pendentes emitidos pelo líder anterior.

### Auditoria e recuperação

Uma expulsão concluída publica um registro no canal privado de auditoria com notificações limitadas aos IDs de `DISCORD_ADMIN_USER_IDS` (até 100 por mensagem). Para essa publicação, o canal precisa negar explicitamente **Ver canal** a `@everyone`. Confirme também que as substituições de permissões para outros cargos e membros restringem a leitura a pessoas autorizadas. Se a privacidade não for confirmada ou o envio falhar, a auditoria local permanece disponível. [Menções permitidas no Discord](https://docs.discord.com/developers/resources/message#allowed-mentions-object)

Uma expulsão incerta mantém a reserva e o vínculo original. Siga a recuperação descrita em **Migração 005 e recuperação** para conferir o cargo real antes de liberar a reserva. Para reverter a tentativa, restaure somente o cargo registrado caso ele tenha sido removido e confirme que o vínculo foi preservado. Consulte `actor_id` e `removal_reason` na reserva para identificar a operação.

### Renomeação, auditoria e recuperação

A migração `009_team_renames.sql` reserva o novo nome e guarda o progresso por recurso. Enquanto houver uma reserva, o nome antigo continua no SQLite e a equipe fica temporariamente indisponível para novas operações. O nome novo e os demais campos passam a valer juntos após a confirmação dos dois recursos.

A auditoria **Equipe renomeada** informa o nome anterior, o novo nome, o responsável e o canal de origem. As notificações são limitadas aos IDs em `DISCORD_ADMIN_USER_IDS` e usam a mesma verificação do canal privado de expulsões. Edições de descrição, cargos procurados e recrutamento geram auditoria sem notificações.

Para recuperar uma renomeação no servidor de testes:

1. Pare todas as instâncias do bot e faça um backup. Consulte a linha em `team_renames` pelo ID do servidor e ID interno da equipe. Compare os IDs, os nomes e as permissões no Discord. Os campos `role_confirmed_at` e `category_confirmed_at` indicam as etapas já confirmadas no SQLite.
2. Se a reserva permaneceu em `running` após a interrupção, confirme que a operação parou. Altere somente essa linha para `needs_review` usando `UPDATE team_renames SET state = 'needs_review' WHERE guild_id = ? AND team_id = ? AND state = 'running'`, com os dois IDs verificados. Preserve a reserva e os campos de progresso.
3. Execute o script abaixo com a configuração do servidor de testes. Ele verifica novamente os recursos, pula alterações já aplicadas e conclui somente se os IDs, nomes e permissões corresponderem aos dados esperados. Se encontrar divergências, mantenha a reserva e revise os recursos antes de tentar de novo.

```bash
node --env-file-if-exists=.env scripts/recover-team-rename.js ID_INTERNO_DA_EQUIPE ID_DO_SERVIDOR_DE_TESTES
```

### Validar a edição no Discord

1. No servidor de testes, execute `npm run deploy:commands` e `npm start`. Confira que `/equipe editar` aparece no `/help` do líder e que o antigo subcomando `/equipe recrutamento` sumiu do seletor do Discord.
2. Abra `/equipe editar`, confira os valores preenchidos e altere descrição, recrutamento e funções. Verifique a auditoria sem notificações e confirme que uma conta sem liderança recebe uma recusa.
3. Renomeie uma equipe descartável. Confira os IDs do cargo e da categoria, a estilização da categoria, o acesso aos canais e o aviso aos administradores autorizados. Tente usar o nome de outra equipe e confirme que os recursos permanecem intactos.

## Exclusão de equipes

- O líder pode usar **Excluir equipe** em **Minha equipe** ou `/equipe excluir` quando for o único integrante.
- Uma conta em `DISCORD_ADMIN_USER_IDS` pode usar `/admin equipe excluir equipe:[Equipe] motivo:[Motivo]` com qualquer número de integrantes. Selecione a opção sugerida pelo autocomplete. Ela identifica a equipe pelo ID interno.
- Os dois caminhos exigem confirmação privada vinculada à conta, ao canal e à equipe. A confirmação expira em cinco minutos e pode ser usada uma vez. Operações pendentes de participação bloqueiam a exclusão.
- A migração `008_team_deletions.sql` grava a reserva e o progresso por recurso. Enquanto houver uma reserva, a equipe sai das buscas e fica bloqueada para alterações, ingressos e aceites. Os vínculos permanecem até o fim da exclusão.
- O bot confere os IDs, tipos, vínculos dos canais, permissões e hierarquia do cargo antes de apagar os canais registrados, a categoria e o cargo, nessa ordem. Ao concluir, libera o nome e remove os vínculos e convites da equipe na mesma transação. Cooldowns existentes e registros de auditoria são preservados.
- A exclusão é irreversível e inclui o conteúdo dos canais apagados. Canais movidos, canais desconhecidos dentro da categoria, cargo com permissões adicionais ou alterações nas permissões locais da equipe podem bloquear a operação para revisão. Durante o processamento, evite alterar os recursos pelo Discord. O serviço verifica a topologia pelo REST e pelo Gateway com a intent não privilegiada **Guilds**. O Discord processa cada remoção separadamente. [Canais ofuscados no Gateway](https://docs.discord.com/developers/resources/channel#obfuscated-channels) · [Exclusão de canais](https://docs.discord.com/developers/resources/channel#deleteclose-channel)

### Recuperar uma exclusão interrompida

1. Confirme o ID do servidor e o ID interno da equipe. Consulte a auditoria e o progresso no SQLite. `removed_at` preenchido indica remoção ou ausência confirmada. Valores vazios indicam etapas a verificar. No log do Discord, procure o motivo `GADGET • Exclusão da equipe <ID interno>`. Confira o destino, os tipos e as permissões dos recursos pelo ID.
2. Revise divergências administrativas antes de retomar. Mova para fora da categoria os canais externos que precisam ser preservados. Corrija permissões ou hierarquia e confirme o destino de qualquer recurso registrado que tenha sido movido. Mantenha a reserva se houver dúvida sobre a identidade de um recurso. A recuperação usa os IDs originais.
3. Se a reserva estiver em `needs_review`, use `/admin equipe excluir` com um motivo de recuperação, selecione a equipe marcada como **exclusão pendente** e revise a nova confirmação. O bot verifica os recursos novamente e pula as remoções já confirmadas.
4. Se a reserva permanecer em `running` após uma interrupção, pare todas as instâncias do bot e faça o backup descrito abaixo. Após confirmar que nenhuma exclusão continua em execução, altere somente o estado da reserva correspondente para `needs_review` com o comando abaixo. Depois, inicie o bot no servidor de testes e siga o passo 3. Reiniciar o bot por si só conserva a reserva.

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

Use este comando exclusivamente para o passo 4.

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

### Validação integrada das Sprints 06 a 09 com duas contas

Use o servidor de testes e duas contas humanas sem equipe no início. A conta **A** deve constar em `DISCORD_ADMIN_USER_IDS`. A conta **B** deve ser um membro comum. Use equipes descartáveis e mantenha aberto o log privado para conferência com a conta A. Abra as confirmações de exclusão em um canal que ficará no servidor, pois a resposta privada fica vinculada ao canal de origem.

1. Execute `npm run deploy:commands` no ambiente de testes e `npm start` para aplicar a migração. Com A, crie **Pixel Forge** com recrutamento aberto. Com B, entre pela busca e confira a ocupação, o cargo e o acesso aos canais. Teste cancelar a saída e depois confirmá-la. Verifique a perda de acesso, o cooldown no horário de Brasília e o bloqueio de nova entrada voluntária, inclusive após reiniciar o bot.
2. Com A, feche o recrutamento e edite a descrição e os cargos procurados. Envie um convite a B e recuse-o pela Central. Envie um novo convite e aceite-o como B, ainda durante o cooldown. Para testar a alternativa à DM, desative o recebimento de mensagens diretas do servidor na conta B antes do segundo convite. Confirme que a Central continua permitindo aceitar.
3. Com A, tente `/equipe excluir` com B ainda na equipe e confirme o bloqueio. Abra uma confirmação de expulsão, transfira a liderança para B e tente usar a confirmação antiga com A. Confira a perda de autorização e as categorias do `/help`. Com B, cancele uma expulsão e depois confirme outra contra A. Verifique o cooldown e a notificação restrita à conta administrativa no canal privado.
4. Com B, já como líder sozinho, abra **Excluir equipe** em **Minha equipe** e cancele. Abra novamente e confirme. Confira a remoção dos quatro canais, da categoria, do cargo e do vínculo, além do registro de auditoria. Recrie **Pixel Forge** com B para testar a reutilização do nome.
5. Com B, convide A para a equipe recriada. Aceite com A durante o cooldown. Com B, tente usar a exclusão administrativa e confira a recusa. Com A, selecione **Pixel Forge** por autocomplete em `/admin equipe excluir`, informe o motivo e confira os dois integrantes e os recursos na confirmação. Após confirmar, verifique que ambos estão sem equipe, que o cooldown preexistente de A se mantém e que o log mostra o motivo administrativo.
6. Para validar a recuperação, crie outra equipe descartável. Com A, coloque manualmente um canal descartável e não registrado na categoria, se sua conta já tiver essa permissão no servidor de testes. Confirme a exclusão administrativa e confira que o canal extra e os recursos registrados continuam presentes. Mova o canal extra para fora e retome a exclusão com nova confirmação. Verifique que o canal extra permanece e que a auditoria identifica a retomada.

## Intervenções administrativas

As intervenções exigem que a conta esteja em `DISCORD_ADMIN_USER_IDS`. As permissões administrativas do Discord não conferem acesso ao bot. Confirme cada operação em privado em até cinco minutos. As confirmações são de uso único.

| Comando | Regras |
| --- | --- |
| `/admin equipe adicionar equipe membro motivo` | Ignora capacidade, recrutamento fechado, cooldown e convite. Preserva o cooldown existente, cancela convites incompatíveis e bloqueia membros já vinculados a qualquer equipe. |
| `/admin equipe remover equipe motivo (membro ou membro-id) [novo-lider]` | Aceita uma menção ou o ID Discord, inclusive de quem saiu do servidor. Exige motivo e confirmação privada. Aplica cooldown de 24 horas. Ao remover o líder, exige um sucessor que já tenha o vínculo e o cargo da equipe. A transferência e a remoção são gravadas juntas e os convites do antigo líder são invalidados. Para o líder que está sozinho, use `/admin equipe excluir`. |
| `/admin membro resetar-cooldown membro motivo` | Mostra o término original e remove somente o cooldown ativo apresentado na confirmação. Vínculos, cargos e convites são preservados. |

Para adicionar ou remover, use o autocomplete e selecione a equipe ativa. O bot verifica o vínculo, as reservas, a identidade no servidor, o cargo registrado e a hierarquia antes da alteração. Adições administrativas podem levar a ocupação acima de seis. A entrada comum continua sujeita à capacidade. O bot usa uma consulta direta para confirmar a ausência antes de dispensar a retirada do cargo. Um membro presente com cargo divergente exige revisão. Para resolver uma liderança já em revisão, o antigo líder que voltou sem o cargo pode ter seu vínculo removido na mesma operação que elege o sucessor. A auditoria registra o motivo, as recusas, os cancelamentos e as recuperações sem notificar usuários por menção.

### Recuperar intervenção administrativa

A migração `010_admin_participation.sql` acrescenta motivo, sucessor e origem da ação à reserva existente. Uma resposta incerta mantém a reserva. Em uma remoção de líder, o SQLite preserva o líder original e protege a equipe de outras mudanças de participação até a reconciliação.

1. Pare todas as instâncias do bot e faça backup. No servidor de testes, compare os IDs do membro, do cargo e, quando houver, do sucessor. Consulte a reserva pelo ID exibido na resposta privada ou procure em `team_participation_operations` pelas linhas do servidor com `admin_motive IS NOT NULL`. Na auditoria do Discord, procure `GADGET participação <ID da operação>`.
2. A presença do cargo confirma uma adição. A ausência confirma uma remoção. O sucessor deve continuar com o cargo da equipe. Se os dados divergirem, mantenha a reserva e revise a ação no Discord. Após a revisão, um responsável com as permissões adequadas pode acertar manualmente apenas o cargo identificado na reserva, caso decida concluir a intervenção.
3. Com o bot parado e a configuração do servidor de testes, execute o script. Ele consulta o estado real do cargo, conclui os vínculos e a eventual sucessão no SQLite e registra a recuperação. O script mantém a reserva se o estado esperado não for confirmado e não repete a alteração de cargo.

```bash
node --env-file-if-exists=.env scripts/recover-team-intervention.js ID_DA_OPERACAO ID_DO_SERVIDOR_DE_TESTES
```

### Validar com duas contas

1. Configure a conta **A** em `DISCORD_ADMIN_USER_IDS` e use **B** como membro comum. Execute `npm run deploy:commands` e `npm start` no servidor de testes. Confira os novos comandos no `/help` de A e a recusa de B.
2. Com B, crie uma equipe fechada. Com A, cancele uma tentativa de adição e depois confirme a própria adição via autocomplete. Verifique o cargo, o acesso e a ocupação.
3. Com A, remova a própria associação e confira a perda de acesso e o cooldown. Adicione A novamente antes do vencimento e confirme que a restrição permanece.
4. Tente remover B sem indicar sucessor. Depois confirme a remoção com A como sucessora. Confira a liderança de A, o cooldown de B e a auditoria. Tente remover A quando estiver sozinha e confira a orientação para usar o comando de exclusão.
5. Com A, abra o reset do cooldown de B e confira o término original. Confirme o reset e repita a consulta para verificar que B já não tem restrição ativa. A validação acima de seis integrantes está coberta pelos testes automatizados.

## Criação de equipes

**Criar equipe** abre um formulário nativo com nome e recrutamento obrigatórios e descrição opcional. O nome aceita de 3 a 50 caracteres com letras, números, espaços, hífens e sublinhados. Para comparar nomes, o bot ignora caixa, aplica normalização Unicode e reduz espaços consecutivos a um. A descrição aceita até 500 caracteres. **Procurando integrantes** aparece quando existem cargos elegíveis na lista configurada. Esses cargos são preferências de recrutamento e aparecem na confirmação com notificações desativadas. [Componentes de formulário do Discord](https://docs.discord.com/developers/components/reference#string-select)

O bot valida a lista de cargos novamente no envio e rejeita cargos administrativos, gerenciados por integrações ou ausentes no servidor. A equipe começa com o criador como líder e primeiro integrante, com capacidade padrão de seis. O cargo da equipe tem zero permissões globais. A categoria e os quatro canais nascem com as mesmas permissões locais. Proprietários do servidor e membros com **Administrador** podem ignorar a restrição de visualização. [Permissões e sincronização do Discord](https://docs.discord.com/developers/topics/permissions#permission-syncing)

### Permissões do bot e validação no servidor de testes

O cargo do bot precisa estar acima dos cargos que ele cria e ter **Gerenciar cargos** e **Gerenciar canais**. Para definir as permissões locais, também precisa de **Ver canais**, **Enviar mensagens**, **Ler histórico de mensagens**, **Anexar arquivos**, **Inserir links**, **Adicionar reações**, **Conectar** e **Falar** no servidor. Conceda essas permissões ao cargo do bot no servidor de testes. [Criar canal no Discord](https://docs.discord.com/developers/resources/guild#create-guild-channel) · [Hierarquia de cargos](https://support.discord.com/hc/en-us/articles/214836687-Discord-Roles-and-Permissions)

1. Se quiser testar o recrutamento, preencha `DISCORD_TEAM_RECRUITMENT_ROLE_IDS` no `.env` local com IDs de cargos profissionais existentes no servidor de testes. Reinicie com `npm start` para aplicar a migração `004`.
2. Use **Criar equipe** no painel atual. Preencha o formulário, envie e confira a confirmação privada, o cargo do líder, os quatro canais e a auditoria. Abra os canais pelos links da confirmação.
3. Confira com uma conta sem o cargo da equipe e sem **Administrador** que a categoria não fica visível. Confirme que o cargo da equipe está abaixo do cargo do bot, sem permissões globais adicionais, e que os canais estão sincronizados com a categoria.
4. Tente criar uma segunda equipe com o mesmo usuário. Com outra conta, tente reutilizar o nome variando caixa e espaços. Em seguida, reinicie o bot e confirme que os recursos, a associação do líder e as restrições de duplicidade persistem.

### Migração e recuperação

A migração `004_teams.sql` adiciona `teams`, `team_members`, `team_channels` e `team_recruitment_roles`. O SQLite reserva o nome e a associação do líder antes da primeira escrita no Discord. Cada recurso confirmado é gravado pelo ID, e a equipe só fica `active` após atribuir o cargo ao líder. As operações incertas permanecem como `needs_review`. Uma interrupção abrupta pode deixar a etapa em `creating`.

1. Pare todas as instâncias do bot e faça um backup. Consulte a linha de `teams` em `creating` ou `needs_review` e seus IDs em `team_channels`. Se existir uma linha em `team_deletions` ou `team_renames`, use o procedimento de recuperação correspondente. A coluna `creation_stage` indica a última etapa registrada antes de uma operação.
2. No servidor de testes, procure o motivo `GADGET equipe <ID interno>` no log de auditoria do Discord com uma conta que já tenha acesso. Compare os IDs com o SQLite para localizar também recursos cuja resposta se perdeu. Use a identidade dos recursos, nunca só o nome, para confirmar que foram criados por essa tentativa.
3. Revise a categoria antes de removê-la. Remova apenas os canais, a categoria e o cargo comprovadamente criados pela tentativa, nessa ordem. Se a categoria contiver canais adicionados por terceiros ou persistir dúvida sobre um recurso, mantenha a reserva e investigue antes de prosseguir.
4. Somente após confirmar que a tentativa foi revertida, libere a linha da equipe incompleta. Na raiz do projeto, substitua os dois valores pelos IDs verificados e execute com o bot parado. Os vínculos da tentativa são removidos pelo SQLite, e `audit_logs` mantém seu histórico.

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

## Execução

```bash
npm start
```

Aguarde `Bot GADGET conectado ao Discord.` no terminal e use `/help` no servidor de testes. Encerre o bot com `Ctrl+C` e aguarde `Banco SQLite encerrado.` antes de copiar os dados.

## Banco de dados

O `npm start` cria `data/gadget.sqlite` na primeira execução. A conexão habilita chaves estrangeiras, e os registros persistem entre reinicializações. O SQLite guarda os IDs do Discord como `TEXT` e as datas em ISO 8601 UTC. O diretório `data/`, os arquivos auxiliares e os backups ficam fora do Git.

As migrações em `src/database/migrations/` são aplicadas em ordem em uma transação e registradas em `schema_migrations`. Para evoluir o banco, acrescente um novo arquivo numerado. Os arquivos já aplicados são imutáveis. Uma falha reverte o lote pendente e um histórico incompatível interrompe a inicialização. [Transações no SQLite](https://sqlite.org/lang_transaction.html)

### Backup e hospedagem

O [guia de operação](docs/operacao.md) reúne separação entre ambientes, backup, verificação, restauração, migração de host, execução com systemd e atualização do bot. Consulte o [checklist de produção](docs/operacao.md#checklist-para-liberar-o-servidor-oficial) antes da liberação.

## Canal de auditoria

1. Crie manualmente um canal de texto no servidor de testes. Negue explicitamente **Ver canal** a `@everyone` e conceda essa permissão diretamente ao bot e aos usuários em `DISCORD_ADMIN_USER_IDS`. Concessões de visualização por cargo ou a outros membros impedem a publicação. Confira também o acesso efetivo do proprietário e de quem possui **Administrador**, pois o Discord permite que essas contas ignorem os overwrites.
2. Conceda ao bot as permissões **Ver canal** e **Enviar mensagens** nesse canal.
3. Copie o ID do canal e preencha `DISCORD_LOG_CHANNEL_ID` no `.env` existente. Reinicie com `npm start`.
4. Execute `/help` no servidor de testes. A resposta continua privada. O registro de auditoria aparece separadamente no canal de logs, em um container verde e sem menções automáticas. [Permissões do Discord](https://docs.discord.com/developers/topics/permissions) · [Components V2](https://docs.discord.com/developers/components/using-message-components)

A migração `011_transactional_audit.sql` registra as intenções em `audit_operation_intents` junto com as reservas. O `operation_id` correlaciona intenção e resultado em `audit_logs`. Alterações locais e finalizações confirmadas gravam seu resultado na transação do SQLite. As chamadas ao Discord ocorrem fora da transação. Uma interrupção após a chamada pode exigir a revisão da reserva, mesmo que o Discord tenha aplicado a alteração.

A publicação ocorre após o commit. Um canal ausente, indisponível ou com privacidade insuficiente mantém a auditoria local. O bot reivindica cada tentativa de publicação antes do envio, preserva o registro mesmo em caso de falha e não repete automaticamente a publicação nem a operação de domínio. `publication_pending = 1` indica um registro elegível ainda sem tentativa. Valor `0` não comprova entrega.

Os ingressos conferem a categoria, o vínculo dos canais, a sincronização dos overwrites e as concessões de visualização antes de atribuir o cargo. A validação identifica divergências observáveis pelo bot. Confira no servidor quais contas têm **Administrador**, a hierarquia efetiva e os cargos de equipe atribuídos manualmente.

Para conferir as migrações e as últimas ações em modo somente leitura, execute na raiz do projeto.

```bash
node --input-type=module -e '
  import { DatabaseSync } from "node:sqlite";
  using db = new DatabaseSync("data/gadget.sqlite", { readOnly: true });
  console.table(db.prepare("SELECT version, name, applied_at FROM schema_migrations ORDER BY version").all());
  console.table(db.prepare("SELECT occurred_at, action, result, operation_id FROM audit_logs ORDER BY occurred_at DESC LIMIT 5").all());
  console.table(db.prepare("SELECT started_at, kind, operation_id FROM audit_operation_intents ORDER BY started_at DESC LIMIT 5").all());
'
```

## Testes

```bash
npm test
```

Os testes usam bancos em memória ou arquivos temporários e simulam a API do Discord. Funcionam sem credenciais, conexão com Discord ou alterações no banco local.

## Comandos disponíveis

O `/help` mostra o registro de comandos conforme a autorização da conta. As regras de participação, convites, edição e cooldown estão em [Participação e cooldown](#participação-e-cooldown), [Convites de equipe](#convites-de-equipe) e [Gerenciamento pelo líder](#gerenciamento-pelo-líder).

### Membros

Disponível para membros do servidor configurado.

| Comando | Descrição |
| --- | --- |
| `/help` | Exibe os comandos disponíveis do bot GADGET em uma resposta privada. |

### Líderes

Exigem liderança de uma equipe ativa no SQLite.

| Comando | Descrição |
| --- | --- |
| `/equipe convidar membro:@Usuário` | Convida um membro para sua equipe. |
| `/equipe editar` | Edita o nome, a descrição, o recrutamento e as funções procuradas. |
| `/equipe expulsar membro:@Usuário motivo:Motivo` | Remove um integrante da equipe. |
| `/equipe transferir-lideranca membro:@Usuário` | Transfere a liderança para outro integrante. |
| `/equipe excluir` | Exclui sua equipe quando você for o único integrante. |

### Administradores

Exigem uma conta em `DISCORD_ADMIN_USER_IDS`. Consulte as [regras de intervenção](#intervenções-administrativas).

| Comando | Descrição |
| --- | --- |
| `/admin equipe adicionar equipe membro motivo` | Adiciona um integrante ignorando restrições de ingresso. |
| `/admin equipe remover equipe motivo (membro ou membro-id) [novo-lider]` | Remove administrativamente um integrante. |
| `/admin membro resetar-cooldown membro motivo` | Remove a restrição de entrada de 24 horas. |
| `/admin painel publicar` | Publica ou atualiza o painel de equipes no canal configurado. |
| `/admin equipe excluir equipe motivo` | Exclui administrativamente uma equipe e seus recursos e permite retomar exclusões pendentes. |


Consulte o [relatório da Sprint 11](security_best_practices_report.md) para os achados e as verificações que precedem o deploy oficial.
