# Equipes

## Central de Equipes

| Botão | Ação |
| --- | --- |
| **➕ Criar equipe** | Abre o formulário no painel ativo. |
| **👥 Minha equipe** | Mostra liderança, ocupação, recrutamento, integrantes e links dos canais disponíveis. Permite ao integrante comum pedir saída e ao líder único pedir exclusão. Contas sem equipe podem consultar, aceitar ou recusar convites em privado. Criação, renomeação, exclusão e liderança em revisão têm avisos próprios. |
| **🔎 Buscar equipes** | Lista até cinco equipes ativas por página, incluindo fechadas e lotadas. A navegação é privada e restrita à conta que iniciou a consulta. Equipes com liderança em revisão ficam fora da busca. |

O SQLite guarda um painel ativo por servidor. Republicar no mesmo canal atualiza a mensagem ou cria uma substituta se o Discord confirmar a exclusão. Publicar em outro canal mantém a mensagem antiga no histórico com os botões inativos.

## Criação e templates

O formulário **Criar equipe** contém **Nome da equipe** e **Recrutamento** obrigatórios, **Descrição** opcional de até 500 caracteres e **Procurando integrantes** quando houver cargos elegíveis. O nome tem de 3 a 50 caracteres, começa com letra ou número e admite letras, números, espaços, hífens e sublinhados. O bot usa normalização Unicode, reduz sequências de espaços e compara nomes sem distinção de caixa. Nomes ativos e reservados devem ser únicos por servidor. A descrição passa por validação de caracteres de controle.

Os cargos procurados vêm de `DISCORD_TEAM_RECRUITMENT_ROLE_IDS`. O bot filtra e revalida os cargos existentes e elegíveis, incluindo permissões e gerenciamento por integrações. São preferências de recrutamento e aparecem sem notificações.

| Recurso | Template real para `Pixel Forge` |
| --- | --- |
| Cargo com zero permissões globais, sem destaque e sem menção habilitada | `Pixel Forge` |
| Categoria com decoração e estilização Unicode | `✦ 𝗣𝗜𝗫𝗘𝗟 𝗙𝗢𝗥𝗚𝗘 ✦` |
| Texto geral | `「💬・ɢᴇʀᴀʟ」` |
| Texto de mídias | `「🖼️・ᴍɪᴅɪᴀꜱ」` |
| Texto de planejamento | `「📋・ᴘʟᴀɴᴇᴊᴀᴍᴇɴᴛᴏ」` |
| Voz | `「🔊・ᴄᴀʟʟ」` |

A categoria usa caixa alta, remove diacríticos latinos e estiliza letras ASCII e dígitos. Categoria e canais recebem as mesmas permissões locais. A confirmação privada usa **✅ Equipe criada com sucesso**, **Equipe**, **Líder**, **Integrantes** (inicialmente `1/6`), **Recrutamento** (`Aberto` ou `Fechado`), **Procurando** quando preenchido e **Seus canais** com os links. [Templates de criação](../src/templates/team-creation.js) · [Regras de nomenclatura e canais](../src/modules/teams/creation-rules.js)

O criador se torna líder e primeiro integrante. A capacidade padrão é seis e cada usuário pode ter um único vínculo por servidor. Uma criação ou participação pendente pode impedir uma nova criação.

## Ingresso, convites e cooldown

- **Entrada voluntária** pela busca exige equipe ativa, recrutamento aberto, vaga e conta sem vínculo, sem operação pendente e sem cooldown ativo. O bot revalida a capacidade e as reservas. A ocupação mostra integrantes confirmados, e vagas reservadas ficam indisponíveis. As verificações do cargo e da privacidade dos canais precedem a atribuição.
- **Convites** exigem líder válido, vaga e destinatário humano presente no servidor, sem equipe e sem operação de participação pendente. A mesma equipe só pode ter um convite pendente por destinatário. O convite dura 48 horas e é gravado antes da tentativa de DM. Caso a entrega falhe, continua disponível em **Minha equipe**, com até quatro convites por página e sem exposição dos canais privados da equipe.
- **Aceite e recusa** são ações do destinatário. Aceitar ignora recrutamento fechado e cooldown, mas respeita vínculo único e capacidade. Após confirmar o cargo, o bot grava o vínculo, aceita o convite e cancela outros pendentes na mesma transação. Um aceite já reservado pode terminar após a expiração. Novos aceites usam a validade atual. Aceitar ou recusar conserva o cooldown existente.
- **Saída voluntária da equipe** exige confirmação privada de uso único, vinculada à conta e válida por cinco minutos. O líder pode transferir antes de sair. Depois de retirar o cargo, o bot encerra o vínculo e inicia o cooldown de 24 horas na mesma transação.
- **Cooldown** também é aplicado por expulsão, remoção administrativa ou saída confirmada do servidor. Conta 24 horas corridas, com término exibido em Brasília. Restringe somente a entrada voluntária. Criação de equipe, convites, adição administrativa e consultas continuam sujeitos às suas próprias regras.

## Gestão e exclusão

- **Editar** permite alterar nome, descrição, recrutamento e funções procuradas. Deixe campos opcionais vazios para limpá-los. Fechar o recrutamento aguarda entradas voluntárias já reservadas e preserva integrantes e convites. Renomear altera o cargo e a categoria existentes, com a estilização da criação, preservando IDs, canais, vínculos e permissões. Enquanto a renomeação estiver reservada, a equipe fica indisponível para novas operações.
- **Transferir liderança** exige confirmação e outro integrante da mesma equipe. Aguarda operações de participação pendentes, preserva os dois vínculos e cancela os convites pendentes do líder anterior. Formulários e confirmações de gestão são privados, vinculados à conta e ao canal, de uso único e expiram em cinco minutos. Alterações de liderança invalidam solicitações anteriores.
- **Expulsar** exige outro integrante, motivo de até 250 caracteres e confirmação. Após retirar o cargo, o bot encerra o vínculo e inicia o cooldown. O motivo fica na auditoria. Expulsões e renomeações concluídas notificam a lista autorizada no canal de auditoria quando a privacidade é confirmada.
- **Excluir** está disponível ao líder único ou a um administrador autorizado com qualquer ocupação. O caminho administrativo exige motivo e seleção da equipe por autocomplete. Ambos usam confirmação privada de uso único, vinculada à conta, ao canal e à equipe, com prazo de cinco minutos. Operações de participação pendentes bloqueiam a exclusão. A reserva retira a equipe da busca e bloqueia alterações, ingressos e aceites.
- A exclusão apaga os canais registrados, a categoria e o cargo, nessa ordem, incluindo o conteúdo dos canais. O bot verifica identidade, topologia, permissões e hierarquia antes de apagar. Ao concluir, libera o nome e remove os vínculos e convites em transação, preservando cooldowns e auditoria. Canais movidos ou desconhecidos e divergências de cargos ou permissões podem bloquear a operação. [Recuperação de exclusão parcial](recuperacao.md#exclusão-parcial)

## Intervenções administrativas

A autorização vem de `DISCORD_ADMIN_USER_IDS`. Selecione a equipe por autocomplete quando exigido e confirme a operação em privado em até cinco minutos. Os comandos exigem motivo de até 250 caracteres e a confirmação é de uso único.

| Ação | Regra |
| --- | --- |
| **Adicionar** | Aceita membro humano presente e sem equipe. Dispensa recrutamento aberto, convite, cooldown e limite de capacidade. Conserva o cooldown e cancela convites incompatíveis. A exceção da Sprint 11 protege a última vaga já reservada por uma entrada comum em andamento. |
| **Remover** | Exige exatamente uma identificação, `membro` ou `membro-id`. Aplica cooldown e verifica vínculo, reservas, cargo e hierarquia. Uma ausência confirmada dispensa retirada de cargo. A divergência de cargo em membro presente exige revisão, com a exceção específica do líder em revisão que voltou sem o cargo. Para remover um líder com outros integrantes, indique um sucessor presente com vínculo e cargo da equipe. |
| **Resetar cooldown** | Exibe o término original e remove apenas o cooldown ativo que foi confirmado. Preserva vínculo, cargos e convites. |

## Reconciliação e liderança ausente

- Saída voluntária do servidor, expulsão e banimento produzem o mesmo evento. Para um integrante comum, a saída confirmada encerra o vínculo, libera a vaga e aplica cooldown de 24 horas por saída do Discord, com auditoria na mesma transação. O bot dispensa a remoção de cargo e o retorno mantém o antigo vínculo encerrado.
- **Líder com outros integrantes.** O bot grava a saída confirmada e o prazo de 24 horas no SQLite. Preserva vínculos, cargo, categoria e canais. Durante a revisão, bloqueia ingressos, convites e ações de liderança. O prazo aparece em **Minha equipe** e, com a privacidade validada, no canal geral. A auditoria privada avisa os administradores autorizados.
- **Retorno antes de 24 horas.** O bot registra o retorno antes de restaurar o cargo. A confirmação do retorno impede a sucessão, mesmo se o cargo ainda precisar ser recuperado depois do prazo. A recuperação revalida o vínculo, a liderança, o ingresso no servidor, a hierarquia, o cargo e as permissões dos canais. A revisão termina após a confirmação do acesso. Uma nova saída confirmada inicia uma nova avaliação.
- **🔄 Atualizar acesso.** Aparece em **Minha equipe** apenas para o líder registrado que retornou no prazo, está presente e segue sem o cargo. O clique verifica a conta, a equipe e a versão da liderança e repete as verificações de segurança. A recuperação automática usa a mesma reserva e o resultado é auditado com a origem da ação.
- **Sucessão automática.** Ao completar 24 horas consecutivas de ausência confirmada, assume o integrante elegível com o vínculo mais antigo. O desempate é pela ordem textual do ID do usuário. O sucessor deve ser humano, estar presente com o cargo da equipe e ter vínculo válido, sem saída pendente. A transferência encerra o vínculo anterior, aplica o cooldown de 24 horas por saída do servidor a partir da remoção do vínculo e invalida convites e confirmações anteriores. O bot avisa o sucessor no canal geral privado e notifica os administradores pela auditoria. Retornar depois da transferência segue as regras comuns de ingresso.
- **Líder único.** Se o líder era o único integrante na saída confirmada e continua ausente, o bot inicia a exclusão imediatamente pelo fluxo existente. Remove os recursos próprios e os registros ativos, preservando auditoria e cooldowns já registrados. Se houver divergência ou falha parcial, a administração revisa a reserva antes de retomar. Quando a exclusão já está reservada e o líder volta durante a execução, o bot interrompe as próximas etapas ao confirmar a presença.
- **Intervenção administrativa.** Use `/admin equipe remover` com o líder registrado, um `novo-lider` válido e motivo para resolver a revisão antes da sucessão automática ou quando ela ficar inconclusiva. A reserva de recuperação de cargo precisa estar resolvida. Use `/admin equipe excluir` para exclusões administrativas ou para retomar exclusões parciais. [Procedimentos de recuperação](recuperacao.md#reconciliação-de-integrantes-e-liderança-ausente)

### Limitações conhecidas

O bot varre os vínculos na inicialização e quando o servidor volta a ficar disponível. Para as revisões de liderança com prazo, a verificação periódica também consulta a situação no Discord. HTTP 404 com código `10007` confirma ausência naquele instante. Quando essa consulta é a primeira evidência de uma saída, o prazo começa na hora da confirmação. Um retorno identificado sem registro anterior de saída fica em revisão administrativa se não for possível determinar a duração da ausência. O Discord informa o ingresso atual e não fornece ao bot um histórico completo de saídas e retornos ocorridos enquanto esteve desconectado. As datas dependem do relógio do host. Proprietários e contas com **Administrador** do Discord podem ignorar overwrites.

## Matriz de permissões

As autorizações são cumulativas. Uma conta na lista administrativa do bot só pode executar ações de líder se também tiver liderança válida no SQLite.

| Ação | Membros | Líder da própria equipe | Administrador autorizado |
| --- | --- | --- | --- |
| Usar a Central e criar ou ingressar | Conforme vínculo e restrições | Consultar, com ingresso bloqueado pelo vínculo atual | Mesmas regras de membro |
| Aceitar ou recusar convite e sair da equipe | Conforme destinatário e vínculo | Saída após transferir a liderança | Mesmas regras de membro |
| Convidar, editar, expulsar e transferir | — | Sim | Só se também for líder válido |
| Recuperar acesso em Minha equipe | — | Sim, se voltou no prazo e segue sem o cargo | Mesmas regras de líder |
| Excluir como líder | — | Sim, quando sozinho | Só se também cumprir a regra de líder |
| Publicar painel, intervir em vínculos ou cooldowns e excluir como administrador | — | Só com autorização administrativa | Sim |
