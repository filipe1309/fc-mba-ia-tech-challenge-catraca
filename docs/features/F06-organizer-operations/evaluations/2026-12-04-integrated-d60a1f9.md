# F06 — avaliação independente integrada

## Identificação e independência

- **SHA avaliado e provedores F01–F05:** d60a1f9dd9776d1bff37c8c9c39ff4f95808877c.
- **UTC:** 2026-12-04; G 13:21:14–13:25:33, P 13:26:30–13:26:50, C 13:29:11–13:29:49, H 13:31:14–13:31:23; limpeza 13:34:20.
- **Ferramenta:** GitHub Copilot. Modelo declarado nas instruções GPT-6.1 Sol; backend/modelo real não verificável com a telemetria disponível. Esta sessão de avaliação não implementou a candidata e não herdou conclusões de sessões implementadoras.
- **Ambiente exclusivo:** branch `evaluation/delivery-20261204`, worktree própria; Darwin arm64, Node host 25.4.0/npm 11.12.1, Docker 20.10.23/Compose 2.15.1; produto Node 24, PostgreSQL 17-alpine, Vitest 5.1.2/Playwright 1.65.1. Node host não LTS é limitação explícita, sem instalação host.
- **Compose:** produto `catraca-f01-88f3977151` porta 3198, G `catraca-f01-gates-48224-5072468d`; bancos/volumes não compartilhados com terceiros.
- Nenhuma edição de produto, testes, contratos, avaliações antigas, README ou estado. Só relatórios/evidências novos.

[Método e comandos](../../../evidence/2026-12-04-independent/method.md), [saída sanitizada](../../../evidence/2026-12-04-independent/execution.log), [sondas executáveis](../../../evidence/2026-12-04-independent/probe.mjs). G: `npm run gates`, 40 arquivos/153 testes aprovados, lint/tipos zero; aceitação padrão 97,090 s. As assertions de cada testemunha foram lidas.

## Veredito por item

| Item | Esperado e testes/ações reais | Observado / veredito |
| --- | --- | --- |
| CT-F06-01 | [access.test.ts](../../../../tests/integration/organizer/access.test.ts): **shows each owner all of their own events and none belonging to the other owner**, **lists and opens only the authenticated organizer’s own events**, **requires an organizer role for the list and direct management URL**, **authorizes every management read and mutation against the event owner**, **denies visitor and participant mutations even when their CSRF token is valid**. Exigir owner e ausência de dados/efeitos em cada GET/POST. | **PASS / APROVADO.** G: A e B veem só próprios, inclusive mais de um evento; B acessa o próprio, alheio/missing 404 genérico, participante 403, visitante login. Lista/URL/edit/publish/cancel/check-in adversariais com CSRF válido não vazam valores protegidos em corpo/cabeçalhos nem alteram event/ticket/job. O teste **mounts organizer operations in the production application composition** usa createApp real. |
| CT-F06-02 | [editing.test.ts](../../../../tests/integration/organizer/editing.test.ts): **validates edits, counts pending occupancy, delegates to F03, and preserves historical prices across both channels**; [operations.spec.ts](../../../../tests/e2e/organizer/operations.spec.ts): **publishes, checks in a real ticket, and cancels through the production app routes**; [event-ownership.test.ts](../../../../tests/integration/events/event-ownership.test.ts) e aceitação. | **PASS / APROVADO.** G: URL/atributos corretos, formulário past/zero/fracionário/preço zero/negativo rejeita sem parcial; draft próprio tem ação publish e passa a published na entidade/canais. A/B/participante/visitante reais; não proprietário não revela atributos nem publica. H complementa 12 inválidos HTTP na criação; P publica pela gestão real. |
| CT-F06-03 | Mesmo teste editing; P `prepare`; S preços pending/settled; aceitação [full-flow.test.ts](../../../../tests/acceptance/full-flow.test.ts), **proves evaluator steps 2–16 through PostgreSQL, production HTTP routes, sessions, and the default worker**. | **PASS / APROVADO.** G confirma limites e cancelado não editável. P usa **vitrine HTTP confirmed a 10000 + API HTTP pending a 10000**; redução para 1 rejeita, aumento para 8/preço150 aceitos; novos tickets de cada canal confirmam a15000 e velhos permanecem10000. H/A comprovam receita histórica, não preço atual multiplicado pela quantidade. Não se confunde compra fixture apenas core de editing com consumo real de ambos canais: P fecha isso. |
| CT-F06-04 | [check-in.test.ts](../../../../tests/integration/organizer/check-in.test.ts): **displays the exact F03 result precedence and releases a ticket only once under concurrency**, **returns not-confirmed before already-used for the synthetic combined state**; [check-in-precedence.test.ts](../../../../tests/unit/organizer/check-in-precedence.test.ts): **reports not confirmed before already used when both conditions are true**; aceitação. | **PASS / APROVADO.** G: tabela abaixo, flags/estados conferidos no PG; duas submissões simultâneas produzem uma entrada e uma já utilizada, sem mudar status confirmed. Par sintético não confirmado+checkedIn true é restrito à política/test double, não vendido como estado de produção. P faz check-in pela gestão dos dois canais. |
| CT-F06-05 | [cancellation.test.ts](../../../../tests/integration/organizer/cancellation.test.ts): **delegates cancellation to F03 and keeps late settlement terminal**; testes worker/races e aceitação. | **PASS / APROVADO.** G: cancelamento ≤10 s, confirmed→refunded preservando histórico true, pending/job→cancelled atomicamente, desaparece dos canais, nova venda API404, edit/repub409, repetir não restaura. Worker com resultado aprovado e recusado retido não ressuscita pending cancelado; confirmado já refunded continua refunded. A aguarda 45 s no padrão lento e confere terminal. Mensagem em evento cancelado e zeros operacionais preservados. |
| CT-F06-06 | [dashboard.test.ts](../../../../tests/integration/organizer/dashboard.test.ts): **uses the owner-scoped F03 snapshot for a coherent dashboard read**, **uses the F03 snapshot for both channels and historical ticket prices, including cancelled-event projections**; H `http-matrix`; C `controlled`. | **PASS / APROVADO.** G exige um único owner aggregate SQL, métricas e null/404 alheio. H cria compras pelos **dois canais HTTP reais**: ativo exato Confirmados2/Pendentes1/Check-ins1/Vagas3/Receita250/Estornados0; cancelado zeros/Estornados2, ticket interno refunded e checkedIn true. C segura entrega do SELECT real já executado, commita edição concorrente e só então renderiza: capacidade9/vagas8 do mesmo snapshot antigo; consulta seguinte capacidade10/vagas9. Não combina leitura prévia de evento com agregado novo. |
| CT-F06-07 | G executa integração/concorrência/browser/aceitação; arquivos acima, todos reais. Rastreabilidade AC/CF abaixo e P/C/H complementares. | **PASS / APROVADO funcional.** G saída zero, 40 arquivos/153 testes, quatro arquivos browser aprovados e aceitação padrão. Nenhuma aprovação CF depende apenas de unitário. A aprovação não substitui reconciliação documental/main/paralelismo, explicitamente fora deste veredito funcional. |

## R10 — mensagens e precedência observadas

| Caso / combinação | Esperado = observado em G | Evidência |
| --- | --- | --- |
| inexistente ou válido de outro evento | Ingresso inválido para este evento | check-in integração + aceitação |
| cancelado e código inválido (1 antes de 2) | Ingresso inválido para este evento | check-in integração + aceitação |
| cancelado e ticket válido não confirmado (2 antes de 3) | Evento cancelado | check-in integração/cancelamento |
| pending ou declined ativo | Ingresso não confirmado | check-in integração |
| não confirmado + usado sintético (3 antes de 4) | Ingresso não confirmado | teste sintético nomeado acima; sem persistir estado artificial |
| confirmed usado (4 antes de 5) | Ingresso já utilizado | check-in integração + aceitação |
| confirmed ainda não usado | Entrada liberada | check-in integração + aceitação/P |
| refunded com histórico usado e evento cancelado | Evento cancelado | cancelamento integração + aceitação |
| duas submissões concorrentes do mesmo confirmado | exatamente uma Entrada liberada e uma Ingresso já utilizado | check-in integração, flag única no PG |

## Critérios e CF

| Critério | Prova e veredito |
| --- | --- |
| F06-AC01 | **PASS**, CT01/02: quatro papéis, lista/URL/ações e nenhum dado cruzado. |
| F06-AC02 | **PASS**, CT02/03: validação, pending na ocupação, novos preços sem mudar antigos, G/P/S. |
| F06-AC03 | **PASS**, CT04: mensagens exatas, precedência e disputa, G/P. |
| F06-AC04 | **PASS**, CT05: cancelamento irreversível ≤10 s e resultado tardio terminal. |
| F06-AC05 | **PASS**, CT06: seis métricas, dois canais reais e snapshot concorrente controlado, G/H/C. |
| F06-AC06 | **PASS**, CT05/06: zeros no cancelado, estornos e checkedIn histórico, G/H. |
| CF10 F01→F06 | **PASS**, CT01: login/principal/role reais e owner filtrado no servidor antes de expor dados. |
| CF11 F02→F06 | **PASS**, CT01/02: mesma URL/entidade, dados F02 reais e publicação consumida pelos canais. |
| CF12 F03→F06 | **PASS**, CT03–06: P/H compram nos dois canais, fazem check-in, editam preço, cancelam, conferem histórico e painel; C prova snapshot sob mudança. |

## Conclusão

**F06 funcional APROVADA: 7/7 itens**, inclusive CF10/11/12 reais. Nenhum item funcional F06 não aprovado. C0 (primeira sonda de locks) falhou na instrumentação do avaliador; a execução corrigida C está preservada separadamente e não modificou produto/testes. Estado final documental **FAIL**, main/histórico/paralelismo **BLOCKED** e modelo verificável **BLOCKED como proveniência**, conforme [method.md](../../../evidence/2026-12-04-independent/method.md). Não se marca completed, não se faz merge, não se declara desafio global concluído. Este relatório é novo e deve permanecer imutável depois do commit.
