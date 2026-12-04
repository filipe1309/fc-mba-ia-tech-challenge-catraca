# F04 — avaliação independente integrada

## Identificação

- **SHA avaliado / provedores F01/F02/F03/F05:** d60a1f9dd9776d1bff37c8c9c39ff4f95808877c.
- **UTC:** 2026-12-04; gates 13:21:14–13:25:33, P 13:26:30–13:26:50 e H 13:31:14–13:31:23; limpeza final 13:34:20.
- **Ferramenta:** GitHub Copilot, sessão independente da implementação. Modelo declarado nas instruções GPT-6.1 Sol; modelo real do backend não verificável com a telemetria disponível. Sem herdar aprovação de relatórios antigos.
- **Ambiente/isolamento:** `evaluation/delivery-20261204`, worktree exclusiva; Darwin arm64, Node host 25.4.0/npm 11.12.1, Docker 20.10.23/Compose 2.15.1; produto Node 24/PostgreSQL 17-alpine, testes Vitest 5.1.2/Playwright 1.65.1. Host não LTS é desvio registrado. Compose produto `catraca-f01-88f3977151` porta 3198 e G `catraca-f01-gates-48224-5072468d`, bancos próprios.
- Somente relatórios/evidências novos; sem alterar produto/testes/contratos/relatórios antigos/README/estado ou worktrees alheias.

Comandos literais e limites: [method.md](../../../evidence/2026-12-04-independent/method.md); [saída G/P/H/D/S](../../../evidence/2026-12-04-independent/execution.log); [sonda](../../../evidence/2026-12-04-independent/probe.mjs).

## Testes reais e leitura de assertions

**SF** é [storefront-routes.test.ts](../../../../tests/integration/storefront/storefront-routes.test.ts), **13 testes** executados em G com app/PG/provedores reais. **B** é [participant-purchase.spec.ts](../../../../tests/e2e/storefront/participant-purchase.spec.ts), **creates a pending ticket, reloads the settled status, and hides a same-email partner sale**; executa Chromium com sessões/contextos próprios. **A** é [full-flow.test.ts](../../../../tests/acceptance/full-flow.test.ts), **proves evaluator steps 2–16 through PostgreSQL, production HTTP routes, sessions, and the default worker**. Não se supôs que a fixture de partner criada por serviço em SF/B fosse um POST real: P/H fecham essa lacuna.

| Item | Esperado / teste ou ação real | Observado e veredito |
| --- | --- | --- |
| F04-T01 | SF **shows only published events and reflects a real F02 publication on the next request**, **removes canceled events from the storefront and renders a confirmed ticket as refunded**; A. | **PASS / APROVADO.** G: draft ausente, mesmo ID publicado aparece no GET seguinte com local/preço; cancelamento real remove nome da vitrine. A/browser também conferem nome/data/status; não há mock de evento. |
| F04-T02 | SF **delegates public participant registration through F01 without allowing role elevation**, **requires participant authentication and reports the exact sold-out message**, **rejects purchase and logout posts without CSRF and leaves the participant session intact**, **provides a CSRF-protected logout form and invalidates the participant session**; B/A. | **PASS / APROVADO.** G: signup inválido 422 sem usuário, sem CSRF 403, role forjado vira participant; visitante não compra/zero ticket/job; login seed/novo reais, logout revoga lista, POST sem token não cria compra nem encerra sessão. H complementa replay após restart real. |
| F04-T03 | SF **rejects malformed cards before F03 and lists only the signed-in participant storefront tickets**; B contextos separados e logout; inspeção de [routes.ts](../../../../src/modules/storefront/routes.ts) e [storefront-service.ts](../../../../src/modules/storefront/storefront-service.ts). | **PASS / APROVADO.** G: dois participantes compram tickets distintos; lista do primeiro omite código do segundo e da venda partner, DB associa userId correto; outro contexto browser não recebe ticket alheio, visitante/logout negados. A rota não expõe filtro de participante: deriva exclusivamente do principal; SQL exige participant_user_id e canal storefront. Não se inventou teste de query parameter inexistente. |
| F04-T04 | SF **shows only published events and reflects a real F02 publication on the next request**, A. | **PASS / APROVADO.** G: publish F02 real reflete no GET seguinte sem restart; estado cancelado oculto confirmado por transição real em SF/A/H. |
| F04-T05 | SF **renders the current persisted status after F03 settles the payment job**, B/A, P. | **PASS / APROVADO.** G: POST <2 s, pending na resposta/tela, recarga confirmed com estado PG real; uma vaga ocupada após confirmar. B/A conferem evento/código/labels. P repete resposta rápida nos dois momentos de preço. Perfil padrão rápido, não acelerado. |
| F04-T06 | SF **releases the place after a real 0002 decline and accepts a subsequent 0001 purchase**. | **PASS / APROVADO.** G: pending esgota, depois de 2,8 s mostra recusado e uma vaga; nova compra pending/confirmed, PG statuses declined/confirmed, dois tickets/jobs mas só uma ocupação. Nada apagado. |
| F04-T07 | SF **requires participant authentication and reports the exact sold-out message**, **creates only one ticket and job when two sessions compete for the last place**, **keeps confirmed tickets occupying capacity after the background worker settles approval**; A. | **PASS / APROVADO.** G: Ingressos esgotados e POST stale 409; duas rodadas com evento novo, duas sessões autenticadas/CSRF próprios, resultados [303,409], um ticket/job/ocupação. As sessões usam a mesma conta seed, permitido pelo requisito de duas sessões distintas; não se alega duas contas nesse teste. |
| F04-T08 | SF **rejects malformed cards before F03 and lists only the signed-in participant storefront tickets**, **never includes a submitted PAN in captured application logs**; [card-validation.test.ts](../../../../tests/unit/storefront/card-validation.test.ts). | **PASS / APROVADO.** G: cinco formatos requeridos rejeitados, 422 sem refletir entrada, zero ticket/job; válido segue fluxo. Unitários cobrem ASCII/tipos. Código confirma validação antes de chamar purchaseTicket, sem depender de inferência apenas por zero linhas; captura de logs não contém PAN. |
| F04-T09 | SF/B isolam mesmo email com criação partner pelo core; P `prepare` e H `http-matrix` usam API real, lista própria e consulta externa. | **PASS / APROVADO.** G prova signup/conta nova e canal; P/H fecham POST parceiro real com email da conta seed e compra storefront, códigos externos ausentes da lista, interno presente; API consulta ticket interno e estados externos são comprovados por testes F05. Variação explícita: conta nova em B e conta seed em P/H, mesma política de associação por ID, sem considerar email autorização. |
| F04-T10 | SF **removes canceled events from the storefront and renders a confirmed ticket as refunded**, teste de recusa/recarga, B/A; estados reais e mapeamento de rótulos inspecionado. | **PASS / APROVADO.** G alcança pending/confirmed/declined/cancelled/refunded por compra/worker/cancelamento reais e verifica pendente/confirmado/recusado/cancelado/estornado; evento/código no item; checkedIn true não vira status novo. Tickets alheios continuam ocultos. |

## Critérios e CF

| Critério | Prova e veredito |
| --- | --- |
| F04-AC01 | **PASS**, T01/T04: vitrine pública e estados F02 reais. |
| F04-AC02 | **PASS**, T05/T06: resposta sem aguardar gateway e reload do status. |
| F04-AC03 | **PASS**, T05/T06/T07: ocupação pending/confirmed, liberação e corrida. |
| F04-AC04 | **PASS**, T03/T09/T10: identidade, dois canais, labels/código. |
| F04-AC05 | **PASS**, T08: inválido não alcança reserva, zero efeito persistido. |
| CF04 F01→F04 | **PASS**, T02/T03: signup/login/logout/sessões e privacidade reais, G/B/H. |
| CF05 F02→F04 | **PASS**, T01/T04: publicação/cancelamento reais na próxima leitura. |
| CF06 F03→F04 | **PASS**, T05–T10: reserva, worker padrão, capacidade, rótulos e isolamento; G/P/H. |

## Conclusão

**F04 funcional APROVADA: 10/10 itens.** G: lint/tipos e 40 arquivos/153 testes aprovados, aceitação padrão ~97 s. Nenhum item funcional F04 não aprovado. Não declara merge/main/completed nem conclusão global. Estado documental final **FAIL**, main/histórico/paralelismo **BLOCKED**, proveniência do backend/modelo **BLOCKED**, com limites detalhados no método. Este é relatório novo; não substituir ou editar depois do commit.
