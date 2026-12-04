# F01 — avaliação independente integrada

## Identificação

- **SHA avaliado:** d60a1f9dd9776d1bff37c8c9c39ff4f95808877c, inclusive todos os provedores/consumidores integrados.
- **Data UTC:** 2026-12-04; gates 13:21:14–13:25:33, sondas 13:26:30–13:34:20.
- **Avaliador:** GitHub Copilot, sessão independente da implementação da candidata. Modelo declarado nas instruções: GPT-6.1 Sol; backend/modelo real não verificável por telemetria disponível. Não se herdou aprovação de relatório anterior.
- **Isolamento:** branch `evaluation/delivery-20261204`, worktree exclusiva; produto Compose `catraca-f01-88f3977151`, porta 3198; gates `catraca-f01-gates-48224-5072468d`, PostgreSQL próprio.
- **Ambiente observado:** Darwin arm64, Node host 25.4.0, npm 11.12.1, Docker 20.10.23, Compose 2.15.1, produto Node 24, testes Playwright 1.65.1/Vitest 5.1.2, PostgreSQL 17-alpine. Host Node não LTS: desvio explícito, sem certificação de outro host LTS.
- **Escopo de escrita:** somente evidências/relatórios novos. Nenhum produto, teste, contrato, relatório antigo, README ou estado alterado.

Método, comandos literais, limites e proveniência: [method.md](../../../evidence/2026-12-04-independent/method.md). Saídas sanitizadas G/L/P/H/D/S: [execution.log](../../../evidence/2026-12-04-independent/execution.log). Sonda reproduzível: [probe.mjs](../../../evidence/2026-12-04-independent/probe.mjs).

## Contrato: esperado × observado

| Item | Testes/ações reais e assertions inspecionadas | Observado e veredito |
| --- | --- | --- |
| F01-T01 | `npm run up`, seed duas vezes, `npm run gates`, down/up/down; [seed.test.ts](../../../../tests/integration/db/seed.test.ts), **is idempotent and preserves pre-existing non-seed identities**. Exigir seed 2 organizadores/1 participante, preservação, gates zero e limpeza. | **PASS.** L/P: subida limpa sem instalação host, health 200, seed repetida sem duplicação, evento + quatro ingressos/jobs e check-ins preservados; G: 40 arquivos/153 testes, lint/tipos zero; D/S: nova subida com logins seed, volume preservado, porta fechada e nenhum container próprio, quatro códigos finais zero. Limite: worktree limpa com cache Docker, não novo clone remoto; Node host não LTS. |
| F01-T02 | [signup.test.ts](../../../../tests/unit/identity/signup.test.ts), **normalizes email and always stores a participant, ignoring forged organizer fields**, **returns a generic conflict for a duplicate normalized email**. Apesar da pasta unit, ambos usam app/PG reais. | **PASS.** G: papel persistido participant mesmo com role/organizerId forjados; email normalizado, hash diferente da senha e verificação de senha válida; duplicado 409 genérico e uma linha. Implementação de hash scrypt/salt inspecionada, sem divulgar hash/senha. |
| F01-T03 | [session.test.ts](../../../../tests/integration/identity/session.test.ts), **rotates the session id at login and survives application recreation**, **uses generic invalid-credential errors and destroys sessions on POST logout**; [csrf.test.ts](../../../../tests/unit/security/csrf.test.ts), **rejects form mutations without a token and accepts a token bound to its session**; sondas P/H. | **PASS.** G: ID muda, sessão existe no PG, POST sem token/replay em outra sessão negados, logout elimina sessão, cookie antigo 401 e GET não faz logout. P: HttpOnly/Lax/Secure sob proxy HTTPS confiável, login regenera. H: mesmo cookie autentica depois de restart real do web. Não se confunde recriação do app no teste com restart de processo; H fecha essa diferença. |
| F01-T04 | [organizer-guard.test.ts](../../../../tests/integration/identity/organizer-guard.test.ts), **denies visitors and participants before the protected handler and allows organizers**; signup forjado seguido da tentativa. | **PASS.** G: contador do handler permanece zero para visitante/participante, passa para organizador; conta forjada não eleva papel. Ownership é provado pelos consumidores, não presumido do guard. |
| F01-T05 | [auth-order.test.ts](../../../../tests/contract/partner/auth-order.test.ts), **authenticates before parsing malformed JSON and lets valid keys reach the parser**; [auth-before-body.test.ts](../../../../tests/integration/partner/auth-before-body.test.ts), **does not write API keys, card numbers, or buyer emails to console logs on auth failures**. | **PASS.** G: sem chave/errada → corpo exato 401 unauthorized antes do parser/handler; válida alcança parsing. Na API integrada, JSON malformado autenticado é 422 conforme contrato F05; o canário genérico classifica parsing, não 401. Captura de console não contém segredo/corpo/identidade. |

Não existe procedimento F01-T06 no contrato: a menção a T06 no modelo de campos é inconsistência editorial, não um teste aprovado/inventado.

## Critérios e consumidores reais

| Critério | Prova e veredito |
| --- | --- |
| F01-AC01 | **PASS funcional:** T01, L/P/G/D/S; limites de ambiente acima. |
| F01-AC02 | **PASS:** T02/T03; signup/login/logout reais, H para restart. |
| F01-AC03 / R13 | **PASS:** T02/T03/T04 e negações efetivas nos consumidores F02/F06. |
| F01-AC04 | **PASS:** T05, roteador F05 real e matriz H de payload válido sem/com chave inválida. |
| CF01 F01→F02 | **PASS:** [event-ownership.test.ts](../../../../tests/integration/events/event-ownership.test.ts), **creates a draft for the authenticated organizer and hides it from other identities**: A/B/participante/visitante, identidade persistida e nenhuma exposição/mutação cruzada. G e aceitação. |
| CF02 F01→F03 | **PASS:** [purchase-ticket.test.ts](../../../../tests/integration/ticketing/purchase-ticket.test.ts), **derives the storefront participant from a real F01 login session before calling the shared service**: ticket ligado ao principal; anônimo 401, zero tickets/jobs. G. |
| CF04 F01→F04 | **PASS:** [storefront-routes.test.ts](../../../../tests/integration/storefront/storefront-routes.test.ts), **rejects malformed cards before F03 and lists only the signed-in participant storefront tickets**, **provides a CSRF-protected logout form and invalidates the participant session**; browser com contextos separados e H. |
| CF07 F01→F05 | **PASS:** [auth-before-body.test.ts](../../../../tests/integration/partner/auth-before-body.test.ts), **rejects unauthenticated requests on every route before parsing malformed JSON**, **rejects empty and invalid keys on every route, including an existing ticket lookup**; H complementa POST válido nas três variantes. |
| CF10 F01→F06 | **PASS:** [access.test.ts](../../../../tests/integration/organizer/access.test.ts), **authorizes every management read and mutation against the event owner**, **denies visitor and participant mutations even when their CSRF token is valid**; G comprova lista/URL/ações e estado inalterado. |

## Conclusão

**F01 funcional APROVADA: 5/5 itens próprios e os cinco CF acima observados.** Não equivale a `completed`, merge ou conclusão global. Pendências compartilhadas: estado final documental **FAIL**, gates na main / prova histórica de paralelismo **BLOCKED**, modelo real verificável **BLOCKED como proveniência**, conforme [method.md](../../../evidence/2026-12-04-independent/method.md). Nenhum item funcional F01 não aprovado. O relatório deve permanecer imutável depois do commit.
