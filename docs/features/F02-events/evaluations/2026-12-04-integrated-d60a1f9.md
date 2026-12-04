# F02 — avaliação independente integrada

## Identificação

- **SHA avaliado e provedores F01/F03/F04/F05/F06:** d60a1f9dd9776d1bff37c8c9c39ff4f95808877c.
- **UTC:** 2026-12-04; G 13:21:14–13:25:33; P/H 13:26:30–13:31:23; limpeza final 13:34:20.
- **Avaliador independente:** GitHub Copilot; modelo declarado nas instruções GPT-6.1 Sol, backend real sem telemetria verificável. Esta sessão não implementou a candidata e não reutilizou aprovações como execução própria.
- **Branch/ambiente:** `evaluation/delivery-20261204`; worktree exclusiva; Darwin arm64, Node host 25.4.0/npm 11.12.1, Docker 20.10.23/Compose 2.15.1; produto Node 24, PostgreSQL 17-alpine, Vitest 5.1.2/Playwright 1.65.1. Node host não é LTS, limitação registrada.
- **Compose:** produto `catraca-f01-88f3977151` porta 3198; G `catraca-f01-gates-48224-5072468d`, banco independente. Nenhuma escrita em produto/testes/contratos/relatórios antigos/README/estado.

Comandos e fixtures sanitizadas: [method.md](../../../evidence/2026-12-04-independent/method.md). Saída observada G/P/H/D/S: [execution.log](../../../evidence/2026-12-04-independent/execution.log). A/B/participante da seed usam sessões distintas; nomes/eventos novos criados durante as execuções.

## Itens do contrato

| Item | Esperado e teste/ação real inspecionado | Observado e veredito |
| --- | --- | --- |
| F02-01 | Campos/ownership/rascunho, normalização e cada entrada inválida sem persistência parcial. [event-ownership.test.ts](../../../../tests/integration/events/event-ownership.test.ts), **creates a draft for the authenticated organizer and hides it from other identities**, **shows field-level validation errors and never persists a partially valid event**; [create-event.test.ts](../../../../tests/unit/events/create-event.test.ts), **trims text, normalizes offset timestamps to UTC, and converts price exactly to cents**; H `http-matrix`. | **PASS.** G verifica UUID/dono A/status draft/centavos e UTC, erros de campo e ausência de linha parcial. H submete 12 formulários HTTP inválidos (nome/local, passado, data sem offset/inválida, capacidades zero/negativa/fracionária, preços zero/negativo/texto/3 casas), todos 422; count total de eventos permanece igual. Limites de tamanho/overflow e um centavo também têm assertions unitárias, não usados sozinhos para CF. |
| F02-02 | Draft oculto, publicação do mesmo ID habilita canais, idempotência e bloqueio não proprietário. [event-lifecycle.test.ts](../../../../tests/integration/events/event-lifecycle.test.ts), **keeps drafts private, publishes the same event idempotently, and hides cancelled events**; [organizer-events.spec.ts](../../../../tests/e2e/events/organizer-events.spec.ts), **creates a private draft, publishes it, and exposes it publicly without leaking it to visitors**; aceitação G. | **PASS.** G: oito publicações simultâneas e repetição não duplicam ID/atualização; browser vê draft privado e publicado público; API e vitrine verificadas pela aceitação no mesmo fluxo. A mutação SQL usada apenas na fixture de projeção cancelada do teste F02 não foi tratada como prova de cancelamento: aceitação/P/H usam cancelamento real. |
| F02-03 | Propriedade por principal real, listas e URL próprias, B 404 igual a inexistente, participante 403, visitante login, sem dados/efeitos. **creates a draft for the authenticated organizer and hides it from other identities** em [event-ownership.test.ts](../../../../tests/integration/events/event-ownership.test.ts); [access.test.ts](../../../../tests/integration/organizer/access.test.ts), **authorizes every management read and mutation against the event owner**. | **PASS.** G: organizerId forjado não transfere dono; ID persistido é de A; lista de B não mostra A; URL/mutações cruzadas não expõem nome/local/preço/estado/tickets/métricas e não alteram status/updatedAt/proprietário. A e B acessam seus próprios eventos. |
| F02-04 | EventRecord real consumido sob lock por F03 e URL por F06; draft não vende, publish habilita; lotação pending+confirmed e preço histórico. [purchase-ticket.test.ts](../../../../tests/integration/ticketing/purchase-ticket.test.ts), **rejects invalid identity, card, and unpublished events without reserving a ticket or job**; [event-mutations.test.ts](../../../../tests/integration/ticketing/event-mutations.test.ts), **counts pending and confirmed occupancy when rejecting a capacity reduction**; P/S. | **PASS.** G exercita criação/publicação F02 e core F03 contra PG, campos de evento/owner reais. P: compra real nos dois canais, redução para 1 rejeitada com pending+confirmed; aumento e preço aceitos. S: dois preços pending antes do settlement e 10000/15000 depois, receita 25000; F06 opera o mesmo registro e nega B. |
| F02-05 | Mesma entidade nas duas listagens, draft/cancelled não listáveis/vendáveis; vagas de F03. [events-list.contract.test.ts](../../../../tests/contract/partner/events-list.contract.test.ts), **lists only published non-cancelled events from every organizer, including past events**, **keeps a sold-out published event listed with exactly zero available seats**; [storefront-routes.test.ts](../../../../tests/integration/storefront/storefront-routes.test.ts), **shows only published events and reflects a real F02 publication on the next request**. | **PASS.** G: cinco campos exatos na API, preço/ID reais, lotado permanece com zero; publicação reflete no GET seguinte sem restart; draft/cancelled recusam compra. Aceitação e H provam cancelamento pela rota real; não foi presumida autoridade de vagas em F02. |

## Critérios e arestas

| Critério | Veredito e evidência funcional |
| --- | --- |
| F02-AC01 | **PASS**, F02-01, G/H: campos, normalização e matriz negativa sem parcial. |
| F02-AC02 | **PASS**, F02-02/F02-05, G: publicação real e consumo pela API/vitrine. |
| F02-AC03 | **PASS**, F02-03/F02-04: isolamento, URL própria e handoff F06. |
| CF01 F01→F02 | **PASS**, F02-01/F02-03: login A/B/participante reais e negações antes de exposição. |
| CF03 F02→F03 | **PASS**, F02-04: evento persistido, publicação, lock, lotação e preço; G/P/S. |
| CF05 F02→F04 | **PASS**, F02-02/F02-05: draft/publicação/cancelamento refletidos no GET público; G/H. |
| CF08 F02→F05 | **PASS**, F02-02/F02-05: API autentica, lê mesma entidade e capacidade F03; G. |
| CF11 F02→F06 | **PASS**, F02-03/F02-04: URL e dados por owner, criação/publicação reais; G/P/H. |

## Conclusão

**F02 funcional APROVADA: 5/5 itens.** G executou 40 arquivos/153 testes, lint/tipos e aceitação padrão em cerca de 97 s com saída zero; as assertions foram inspecionadas manualmente. Nenhum item funcional F02 não aprovado. Não declara merge/main/completed. Estado final documental **FAIL** e auditoria histórica/paralelismo/main **BLOCKED**, além da limitação de modelo/Node host, estão em [method.md](../../../evidence/2026-12-04-independent/method.md). Preservar este relatório imutável após commit.
