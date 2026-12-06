# Operação do GADGET Bot

## Ambientes independentes

| Recurso | Testes | Produção |
| --- | --- | --- |
| Aplicação Discord | Aplicação do servidor de testes, de preferência exclusiva | Aplicação própria, com token e ID de aplicação independentes |
| Servidor, painel e auditoria | IDs do servidor e canais de testes | IDs do servidor oficial e de seus próprios canais |
| Configuração e dados | Checkout próprio com `.env` e `data/gadget.sqlite` locais | Checkout próprio com `.env` protegido e SQLite em armazenamento persistente |

Cada checkout usa o banco do seu diretório `data/`. Comece com um banco novo para a aplicação oficial. Para mover uma instância já existente, restaure somente um backup do mesmo ambiente. Os testes automatizados usam mocks do Discord e bancos em memória ou arquivos temporários. Execute-os sem carregar `.env` e reserve os testes manuais ao servidor de testes.

## Execução local

Na raiz do checkout de testes, confirme a versão de Node.js 24 LTS e do npm conforme [package.json](../package.json). Instale com `npm ci`, configure as [variáveis de ambiente](../README.md#configuração) e execute `npm start`. O comando aplica migrações e inicia o Gateway. Registre comandos com `npm run deploy:commands` na primeira instalação ou quando o registro mudar. Aguarde a confirmação de conexão e teste `/help`. Para parar, pressione **Ctrl+C** e aguarde `Banco SQLite encerrado.`.

## Reconciliação de integrantes e liderança

Habilite **Server Members Intent** em **Bot → Privileged Gateway Intents** na aplicação de testes. Registre o novo formato de `/admin equipe remover` com `npm run deploy:commands` no servidor configurado e inicie com `npm start`. A migração `012_member_reconciliation.sql` mantém as revisões de liderança, as saídas aguardando operações pendentes e os identificadores de deduplicação da auditoria. [Evento Guild Member Remove](https://docs.discord.com/developers/events/gateway-events#guild-member-remove)

- A saída de um integrante comum encerra o vínculo, libera a vaga e inicia cooldown de 24 horas na mesma transação que grava a auditoria. A duração conta da confirmação da saída. Valem as regras anteriores de criação, convites e entrada voluntária. O retorno ao servidor mantém o cooldown e o antigo vínculo permanece encerrado.
- A saída do líder coloca a equipe em revisão persistente. Canais, mensagens, cargos e os demais vínculos ficam disponíveis. Novos ingressos, convites e ações do líder ficam bloqueados, inclusive se ele voltar. Os integrantes veem o aviso em **Minha equipe** e, quando a privacidade é confirmada, no canal geral da equipe. O canal privado de auditoria notifica somente `DISCORD_ADMIN_USER_IDS`.
- Com uma conta autorizada, selecione a equipe no autocomplete de `/admin equipe remover`, informe a menção **ou** `membro-id` do líder, indique em `novo-lider` um membro atual que possua o cargo da equipe e informe o motivo. Confirme na resposta privada. O bot revalida a equipe, a associação, o sucessor e o estado no Discord. A sucessão invalida as confirmações e convites do antigo líder e encerra a revisão. Para um líder sozinho, use `/admin equipe excluir` e confirme a exclusão dos recursos.
- Ao conectar com o servidor disponível, o bot consulta os IDs registrados no SQLite sequencialmente pelo REST do Discord. O código `10007` com HTTP 404 confirma ausência. O timestamp de ingresso no servidor também permite identificar uma nova entrada posterior ao vínculo. Ausência de cargo isolada, dados divergentes e falhas de API preservam o vínculo para revisão. Operações pendentes são preservadas e as saídas confirmadas ficam registradas até que possam ser processadas. Siga os procedimentos de recuperação já existentes para liberar operações interrompidas.
- Sem varredura periódica, casos incertos são verificados novamente na próxima inicialização ou quando o servidor volta a ficar disponível. Mantenha o relógio do host sincronizado para a comparação de datas. Retornos com o cargo já presente podem exigir análise manual. Uma tentativa de publicação com resultado incerto preserva o registro no SQLite, e os avisos automáticos seguem a política de tentativa única do canal de auditoria. Consulte `audit_logs` pelo prefixo de ação `team.reconcile.` se a entrega no Discord falhar.

### Validação manual com duas contas

1. No servidor de testes, use uma conta **A** em `DISCORD_ADMIN_USER_IDS` e uma conta comum **B**. Habilite a intent, registre os comandos e verifique a privacidade do canal de auditoria. Compare o `/help` das duas contas.
2. Com **A**, crie uma equipe aberta. Entre com **B** e, com o bot ligado, saia do servidor com **B**. Confira a vaga liberada, os recursos preservados e os eventos de saída, vínculo e cooldown na auditoria. Convide **B** de volta ao servidor e verifique a ausência do cargo e o bloqueio de entrada voluntária durante 24 horas. Convide **B** para a equipe e aceite pelo fluxo normal.
3. Pare o bot. Saia do servidor com **B** e reinicie com `npm start`. Confira a reconciliação da vaga e do cooldown e reinicie de novo para verificar que os mesmos avisos não se repetem. Reconvide **B** ao servidor e à equipe.
4. Transfira a liderança de **A** para **B**. Com **B**, abra uma confirmação de transferência para **A** e deixe-a pendente. Saia do servidor com **B**. Com **A**, confira o aviso em **Minha equipe**, no canal geral e na auditoria. Confira que os recursos continuam acessíveis e a equipe saiu da busca. Reconecte **B** e confirme que a revisão persiste e que as ações de liderança de **B** estão bloqueadas.
5. Com **A**, teste `/admin equipe remover` com identificação duplicada e depois só com `membro-id`. Mantendo **B** como líder em revisão, saia novamente do servidor com **B**. Informe **A** como sucessora e confirme em privado. Verifique sucessão, ocupação, cooldown e auditoria. Faça um novo teste com uma equipe descartável em que **B** seja o único integrante. Após a saída de **B**, confira a preservação dos recursos e use o comando administrativo de exclusão com confirmação.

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

### Operações pendentes

Um backup preserva o estado local. Alterações no Discord feitas após a cópia podem divergir do banco restaurado. Com o bot parado, confira os IDs e o estado real no Discord antes de liberar reservas. Use os procedimentos específicos abaixo, inclusive para estados `running`, `applying` ou `needs_review`.

- [Publicação do painel](../README.md#painel-de-equipes) e [criação de equipes](../README.md#migração-e-recuperação).
- [Participação](../README.md#migração-005-e-recuperação) e [intervenções administrativas](../README.md#recuperar-intervenção-administrativa).
- [Renomeação](../README.md#renomeação-auditoria-e-recuperação) e [exclusão](../README.md#recuperar-uma-exclusão-interrompida).

## Hospedagem Linux com systemd

O [exemplo de unidade](../deploy/gadget-bot.service) usa `/srv/gadget-bot`, o usuário de serviço `gadget-bot` e o Node.js 24 em `/usr/bin/node`. Ao preparar o host, ajuste os caminhos ao runtime e ao checkout reais. Coloque o runtime em um caminho acessível pelo serviço fora de diretórios pessoais, pois a unidade usa `ProtectHome=true`.

- Use um usuário de serviço sem privilégios administrativos. Mantenha o código e as dependências legíveis pelo serviço. Crie `/srv/gadget-bot/data` em volume persistente com modo `0700` e dono `gadget-bot`. Proteja o `.env` com modo `0600` e acesso apenas ao usuário de execução.
- Após a aprovação para deploy, o responsável pelo host pode instalar a unidade em `/etc/systemd/system/gadget-bot.service`, executar `systemctl daemon-reload` e habilitar e iniciar com `systemctl enable --now gadget-bot.service`. Use um único processo. A unidade chama o mesmo entry point de `npm start` diretamente para que o Node.js receba `SIGTERM`.
- Acompanhe `systemctl status gadget-bot.service` e `journalctl -u gadget-bot.service -f`. A unidade reinicia após falhas, com limite de tentativas. Em manutenção, use `systemctl stop gadget-bot.service` e confirme o encerramento no journal antes de tocar no banco. Se o prazo de parada de 90 segundos for excedido, investigue as reservas antes de retomar. [Serviços no systemd](https://www.freedesktop.org/software/systemd/man/latest/systemd.service.html)

## Atualizações

1. Valide a revisão candidata no checkout de testes com `npm ci`, `npm test` e o roteiro manual aplicável. Leia as migrações novas e identifique mudanças nos comandos.
2. Pare a instância a atualizar, registre a revisão atual e gere um backup íntegro. Confira as reservas pendentes antes de seguir.
3. Atualize o checkout para a revisão aprovada e instale com `npm ci`. Execute `npm test` sem carregar as credenciais da instância. O próximo `npm start` aplica automaticamente as migrações antes da conexão ao Discord. Em homologação, teste a atualização sobre uma cópia do banco do ambiente.
4. Registre os comandos do ambiente apenas quando necessário. Confirme o ID do servidor antes de executar `npm run deploy:commands`. Inicie ou reinicie uma única instância. Verifique a inicialização do SQLite, a conexão, o painel e a auditoria.
5. Em caso de falha, pare a instância. Consulte os logs, a versão de Node.js, as permissões de arquivos, `schema_migrations` e as reservas. Voltar à revisão anterior não desfaz migrações. Se for preciso voltar ao backup anterior à atualização, preserve o banco atual para revisão e reconcilie no Discord as ações posteriores ao backup antes de retomar.

## Checklist para liberar o servidor oficial

- [ ] Credenciais fora do Git, `.env` restrito e aplicação Discord privada com **Public Bot** desativado.
- [ ] Aplicação e servidor oficiais conferidos, painel e canal de auditoria exclusivos e banco separado do ambiente de testes.
- [ ] IDs administrativos conferidos e acesso ao bot validado com uma conta autorizada e uma conta comum.
- [ ] Cargo do bot acima dos cargos de equipe e permissões mínimas conforme [criação de equipes](../README.md#permissões-do-bot-e-validação-no-servidor-de-testes). Sem **Administrator** para o bot.
- [ ] Canal de auditoria privado, com negação explícita de **Ver canal** a `@everyone` e concessões individuais aos IDs autorizados e ao bot. Conferir quem recebe acesso por propriedade, **Administrator** ou concessões manuais.
- [ ] Canal da Central conferido. Categoria e canais das equipes sincronizados. Conferir atribuições manuais de cargos e os cargos profissionais selecionáveis.
- [ ] SQLite íntegro, sem operações pendentes de reconciliação, e backup verificado fora do host.
- [ ] Comandos registrados exclusivamente no servidor pretendido. Validar `/help`, painel e auditoria com um membro comum e confirmar que ele não consegue usar funções administrativas nem abrir canais privados de equipes alheias.

A Sprint 12.2 fica com a validação da configuração real, a escolha e preparação do host, a homologação do serviço e a aprovação para liberar a instância oficial. Consulte as [ressalvas da auditoria](../security_best_practices_report.md).
