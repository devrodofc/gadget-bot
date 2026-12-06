# Instruções do repositório

- Respeite o escopo de cada sprint. Deixe as funcionalidades das próximas sprints para quando forem solicitadas.
- Priorize segurança e simplicidade. Mantenha o código legível e modular e evite duplicação e abstrações prematuras.
- Consulte documentação oficial e atualizada e use skills especializadas quando forem úteis.
- Aplique o princípio do menor privilégio. Nunca exponha tokens ou credenciais e nunca versione arquivos contendo segredos.
- Execute alterações no Discord exclusivamente no servidor de testes autorizado. É proibido alterar o servidor de produção.
- Justifique cada nova dependência.
- Defina categoria, descrição e requisitos de autorização no registro central de cada comando para que ele apareça automaticamente no `/help` conforme as permissões do usuário. Aplique a autorização também na execução do comando.
- Evolua o banco com novas migrações sem editar as já aplicadas. Na auditoria, grave antes de publicar e inclua somente campos validados de uma lista permitida, sem mensagens privadas, credenciais ou objetos completos de interações.
- Teste todas as novas funcionalidades.
- Aguarde revisão e aprovação antes de fazer commit ou push.

## Manutenção da documentação

- Mantenha instalação, configuração e utilização inicial no [README.md](README.md).
- Registre regras de negócio e permissões funcionais em [docs/equipes.md](docs/equipes.md).
- Descreva infraestrutura, hospedagem e manutenção em [docs/operacao.md](docs/operacao.md).
- Documente diagnóstico, inconsistências e recuperação em [docs/recuperacao.md](docs/recuperacao.md).
- Preserve as evidências, os resultados e as ressalvas das auditorias realizadas em [docs/security_best_practices_report.md](docs/security_best_practices_report.md).
- Ao implementar uma funcionalidade, atualize somente os documentos afetados e confira as regras no código e os links alterados.
