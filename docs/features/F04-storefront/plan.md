# F04 — Vitrine e participante: plano de implementação

> **Para agentes executores:** usar `superpowers:subagent-driven-development` ou `superpowers:executing-plans` para executar o plano tarefa a tarefa. Cada etapa começa por um teste que falha. Os caminhos abaixo são alvos de implementação, não arquivos declarados como existentes.

**Objetivo:** fornecer vitrine pública, cadastro/login/logout integrados a F01, compra autenticada de um ingresso via `purchaseTicket()` de F03 e “Meus ingressos” privado.

**Arquitetura:** módulo SSR Express/EJS consome a consulta de eventos de F02, a sessão/CSRF de F01 e o serviço de compra/projeção de F03. Validação de cartão ocorre antes da chamada compartilhada; toda decisão de capacidade pertence ao núcleo transacional.

**Stack:** TypeScript, Express, EJS, PostgreSQL, Vitest, Supertest e Playwright, conforme baseline do PRD e do plano geral.

---

## 1. Arquivos sob responsabilidade de F04

Todos os caminhos são relativos à raiz do repositório. Os arquivos são planejados e só devem ser criados/modificados ao executar este plano.

| Ação | Caminho exato | Responsabilidade |
| --- | --- | --- |
| Criar | `src/modules/storefront/routes.ts` | Rotas GET públicas e rotas POST de cadastro, compra e logout; composição com serviços providos por F01–F03. |
| Criar | `src/modules/storefront/participant-controller.ts` | Fluxos de cadastro/login/logout e validação de entrada HTTP; sem implementar persistência de identidade. |
| Criar | `src/modules/storefront/purchase-controller.ts` | Validar 16 dígitos antes de invocar `purchaseTicket()` e mapear indisponibilidade para a mensagem fixada. |
| Criar | `src/modules/storefront/storefront-service.ts` | Projeção da vitrine e consulta de ingressos exclusivamente pelo participante da sessão. |
| Criar | `src/modules/storefront/view-models.ts` | Dados de apresentação e rótulos portugueses de status, sem regra duplicada de domínio. |
| Criar | `src/views/storefront/events.ejs` | Vitrine pública e estado sem vagas. |
| Criar | `src/views/storefront/register.ejs` | Cadastro de participante com token CSRF. |
| Criar | `src/views/storefront/login.ejs` | Formulário de login compatível com F01. |
| Criar | `src/views/storefront/my-tickets.ejs` | Lista privada com evento, status e código. |
| Criar | `src/views/storefront/purchase-result.ejs` | Resultado pendente/terminal de uma compra, incluindo código. |
| Criar | `tests/unit/storefront/card-validation.test.ts` | Formato de cartão validado antes da chamada de compra. |
| Criar | `tests/integration/storefront/storefront-routes.test.ts` | Sessão, CSRF, publicação, compra, status e privacidade contra PostgreSQL e provedores reais. |
| Criar | `tests/e2e/storefront/participant-purchase.spec.ts` | Fluxos browser de cadastro/login, compra, recarga e “Meus ingressos”. |
| Modificar | `src/app.ts` | Registrar rotas F04 sem alterar os provedores comuns. |
| Modificar | `tests/fixtures/participants.ts` | Helpers para participante da seed e participante novo, se a fixture compartilhada de F01 estiver nesse arquivo; preservar ownership e seed idempotente. |

F04 não altera `src/modules/identity/`, módulos de eventos/ticketing, migrations, contrato de `purchaseTicket()`, harness, seed, API de parceiros ou rotas de gestão. Se um bloqueio exigir alteração compartilhada, interromper a implementação, propor mudança ao responsável da feature provedora e atualizar contratos/rastreabilidade antes de editar.

## 2. Comandos-alvo

Os comandos seguem os scripts de projeto definidos no plano geral. A execução depende de sua implementação no harness; este documento não declara que estejam disponíveis na baseline.

- Teste unitário direcionado: `npm run test -- --run tests/unit/storefront/card-validation.test.ts`
- Testes de integração direcionados: `npm run test -- --run tests/integration/storefront/storefront-routes.test.ts`
- Teste de interface: `npm run test:e2e -- tests/e2e/storefront/participant-purchase.spec.ts`
- Gate geral: `npm run gates`
- Fluxo de aceite integrado, ambiente padrão e provedores reais: `npm run verify:acceptance`

Resultado exigido por comando: exit code `0`; testes direcionados mostram os casos selecionados aprovados; `gates` executa lint, tipos e testes automatizados definidos pelo repositório; `verify:acceptance` executa o fluxo final e não depende de mocks para CF04–CF06. Não reduzir os atrasos do gateway no fluxo de aceite padrão.

## 3. Tarefas incrementais, sempre teste primeiro

### Tarefa 1 — Proteger validação de cartão antes de compra (F04-AC05)

**Arquivos:** teste `tests/unit/storefront/card-validation.test.ts`; implementação `src/modules/storefront/purchase-controller.ts`.

- [ ] Escrever casos para 15 dígitos, 17 dígitos, letras, espaços/separadores e número de 16 dígitos. Para cada inválido, verificar resposta de validação e que o mock espião de `purchaseTicket()` não foi chamado.
- [ ] Executar `npm run test -- --run tests/unit/storefront/card-validation.test.ts` e confirmar falha inicial por comportamento ausente.
- [ ] Implementar apenas a validação de 16 dígitos ASCII antes da chamada ao provedor; não registrar o número em logs nem persistir fora do fluxo de F03.
- [ ] Reexecutar o comando direcionado e confirmar aprovação; inspecionar que entrada válida chega uma vez ao adaptador sem mudar a assinatura acordada de `purchaseTicket()`.

### Tarefa 2 — Criar projeções de vitrine e de ingressos próprios (F04-AC01, F04-AC04; CF04/CF05)

**Arquivos:** `tests/integration/storefront/storefront-routes.test.ts`, `src/modules/storefront/storefront-service.ts`, `src/modules/storefront/view-models.ts`.

- [ ] Escrever teste de integração com evento real de F02: rascunho e cancelado ausentes, publicado visível, inclusive atualização após publicação/reconsulta. Escrever teste com venda externa cujo `buyerEmail` iguala o participante e verificar que a consulta própria retorna somente tickets ligados ao ID interno autenticado.
- [ ] Executar o teste direcionado e confirmar que falha antes da projeção.
- [ ] Implementar leitura de vitrine via consulta de F02 e leitura “Meus ingressos” por ID de participante vindo da sessão F01. Mapear os cinco statuses aos rótulos da spec sem consultar por e-mail.
- [ ] Reexecutar `npm run test -- --run tests/integration/storefront/storefront-routes.test.ts` e confirmar CF04 e CF05 com F01/F02 reais.

### Tarefa 3 — Implementar rotas e telas públicas/autenticação integradas (F04-AC01; CF04/CF05)

**Arquivos:** `src/modules/storefront/routes.ts`, `src/modules/storefront/participant-controller.ts`, `src/views/storefront/events.ejs`, `src/views/storefront/register.ejs`, `src/views/storefront/login.ejs`, `src/app.ts`.

- [ ] Escrever testes Supertest/browser para vitrine anônima, formulário de cadastro, login/logout via F01 e CSRF ausente/inválido em cada POST. Verificar que visitante não compra e que CSRF inválido não altera estado.
- [ ] Executar testes direcionados e confirmar falhas por rotas/views ausentes ou integração incompleta.
- [ ] Montar rotas SSR e formulários usando cadastro, sessão, autorização e CSRF compartilhados; cadastro sempre cria papel participante; registrar rotas no app sem criar middleware de sessão próprio.
- [ ] Executar os testes de integração novamente e confirmar que logout invalida sessão e a vitrine continua pública após logout.

### Tarefa 4 — Compra de um ingresso, ocupação e esgotamento (F04-AC02, F04-AC03, F04-AC05; CF06)

**Arquivos:** `tests/integration/storefront/storefront-routes.test.ts`, `src/modules/storefront/purchase-controller.ts`, `src/views/storefront/events.ejs`, `src/views/storefront/purchase-result.ejs`.

- [ ] Escrever testes com F03 real: cartão final `0001` retorna estado inicial pending sem esperar gateway; final `0002` também nasce pending; ocupação inclui ambos enquanto pending; duas sessões compram concorrentemente o último lugar e só uma cria ingresso; vaga inexistente exibe exatamente `Ingressos esgotados`; cartão inválido não cria ingresso/job.
- [ ] Executar os testes contra PostgreSQL e confirmar falha antes de implementar o fluxo de interface.
- [ ] Criar formulário de uma unidade, incluir token CSRF, validar cartão antes do serviço compartilhado `purchaseTicket()` e traduzir o resultado sem vaga para o texto literal. Não duplicar lock, transação ou contagem de capacidade.
- [ ] Reexecutar os testes. Verificar no banco de teste exatamente um novo ingresso pending para o último lugar e nenhum ticket/job para a tentativa recusada por esgotamento ou cartão malformado.

### Tarefa 5 — Recarregar status e manter privacidade (F04-AC02, F04-AC04; CF04/CF06)

**Arquivos:** `tests/e2e/storefront/participant-purchase.spec.ts`, `src/modules/storefront/storefront-service.ts`, `src/views/storefront/my-tickets.ejs`, `src/views/storefront/purchase-result.ejs`.

- [ ] Escrever teste Playwright com participante recém-cadastrado: comprar usando final `0001`, observar pendente, recarregar e observar confirmado em até cinco segundos. Criar segundo participante e verificar que não enxerga o ingresso. Criar ticket externo com mesmo e-mail do primeiro e verificar que não aparece.
- [ ] Executar teste e confirmar falha por recarga, associação ou projeção incompleta.
- [ ] Renderizar o estado persistido consultado em cada GET, com evento, código e rótulo correto. Garantir que o identificador do filtro seja o ID de sessão, nunca e-mail ou valor enviado pelo cliente.
- [ ] Reexecutar o teste; confirmar atualização após reload e isolamento dos dois participantes e da venda externa.

### Tarefa 6 — Confirmar ciclo de recusa e regressões do contrato (F04-AC02/03/04; CF04/CF06)

**Arquivos:** `tests/integration/storefront/storefront-routes.test.ts`, `tests/e2e/storefront/participant-purchase.spec.ts`.

- [ ] Adicionar teste do final `0002`: observar pending, aguardar resposta padrão (até cinco segundos), recarregar e verificar rótulo recusado e liberação da vaga conforme F03.
- [ ] Adicionar verificação de estado terminal confirmado para final `0001` e de repetição concorrente/estouro sem sobre-reserva.
- [ ] Executar testes de integração e E2E direcionados, corrigindo somente código de ownership F04; defeito do provedor é encaminhado a F03 com evidência, não contornado por lógica duplicada.
- [ ] Executar `npm run gates` e `npm run verify:acceptance`; registrar SHA, comandos e resultados para a avaliação independente. Não declarar aprovação da feature; avaliador separado executa os itens de [contract.md](contract.md).

## 4. Handoff e restrições

- Confirmar worktree/branch F04 e baseline fornecida no despacho antes de qualquer escrita.
- Trabalhar apenas nos arquivos listados na seção 1; `src/app.ts` é o único ponto de composição compartilhado e requer coordenação do integrador.
- Consumir F01, F02 e F03 reais nos testes de contrato. Doubles só são aceitos nos testes unitários de validação.
- Não editar spec/contrato silenciosamente para adequar implementação, não alterar outros caminhos e não avaliar o próprio trabalho.
- Ao terminar, reportar arquivos, commits, comandos executados e saídas observadas. Se assinatura, middleware ou rota fornecida divergir, registrar bloqueio com o símbolo/contrato real e suspender a tarefa dependente até alinhamento.
