# F05 — avaliação independente integrada

## Identificação

- **SHA avaliado e provedores F01/F02/F03/F04/F06:** d60a1f9dd9776d1bff37c8c9c39ff4f95808877c.
- **UTC:** 2026-12-04; G 13:21:14–13:25:33, repetição R 13:29:55–13:30:16, P/H até 13:31:23; limpeza final 13:34:20.
- **Avaliador independente:** GitHub Copilot; modelo declarado nas instruções GPT-6.1 Sol. Backend/modelo real não verificável com a telemetria disponível; não se copiou identidade de outro relatório. Esta sessão não implementou a candidata nem tomou aprovações antigas como resultado próprio.
- **Ambiente/isolamento:** branch `evaluation/delivery-20261204`, worktree exclusiva; Darwin arm64, Node host 25.4.0/npm 11.12.1, Docker 20.10.23/Compose 2.15.1; produto Node 24, PostgreSQL 17-alpine, Vitest 5.1.2/Playwright 1.65.1. Node host não LTS é desvio registrado.
- **Compose:** G `catraca-f01-gates-48224-5072468d`, R `catraca-concurrency-tests-50310-84f448ad`, produto `catraca-f01-88f3977151`/porta 3198. Três bancos de execução separados, sem recursos de terceiros.
- Somente relatórios/evidências novos; sem alteração em produto, testes, contratos, avaliações antigas, README ou estado.

[Método e comandos literais](../../../evidence/2026-12-04-independent/method.md), [saídas sanitizadas](../../../evidence/2026-12-04-independent/execution.log), [sondas P/H](../../../evidence/2026-12-04-independent/probe.mjs). G é `npm run gates`, 40 arquivos/153 testes, lint/tipos zero e aceitação padrão de 97,090 s. R executou `npm run test:concurrency -- --run tests/concurrency/partner-purchases.test.ts`, arquivo aprovado em processo/projeto novo. Nenhum veredito abaixo decorre só da contagem verde: as assertions foram lidas.

## Registro de testemunhas (nomes reais)

As siglas abaixo identificam **estes testes exatos**, não apenas um arquivo com nome sugestivo.

| Sigla | Arquivo e testes reais |
| --- | --- |
| AUTH | [auth-before-body.test.ts](../../../../tests/integration/partner/auth-before-body.test.ts): **rejects unauthenticated requests on every route before parsing malformed JSON**; **rejects empty and invalid keys on every route, including an existing ticket lookup**; **returns the same unauthorized response for empty and incorrect keys with malformed JSON**; **maps malformed authenticated JSON to the fixed invalid-request response**; **mounts the real partner router in createApp and preserves auth-before-parse behavior**. |
| LOG | Mesmo arquivo AUTH: **does not write API keys, card numbers, or buyer emails to console logs on auth failures**. Captura log/info/warn/error nas três rotas com valor privado de fixture, sem imprimi-lo. |
| LIST | [events-list.contract.test.ts](../../../../tests/contract/partner/events-list.contract.test.ts): **lists only published non-cancelled events from every organizer, including past events**; **keeps a sold-out published event listed with exactly zero available seats**. |
| BUY | [purchase.contract.test.ts](../../../../tests/contract/partner/purchase.contract.test.ts): **validates before event lookup and returns fixed status and fields for reservation outcomes**. Um teste contém a matriz explícita de payload/precedência e consulta final ticket/job/ocupação. |
| LOOK | [ticket-lookup.contract.test.ts](../../../../tests/contract/partner/ticket-lookup.contract.test.ts): **projects partner and storefront tickets identically without exposing buyer identity**; **returns the identical not-found contract for malformed and unknown ticket identifiers**. |
| REAL | [real-ticketing.test.ts](../../../../tests/integration/partner/real-ticketing.test.ts): **commits a shared pending ticket and default 35-second payment job before responding**; **persists the standard gateway outcomes and quick/slow delays without awaiting settlement**; **reads an internally created F03 ticket through the same public projection**; **counts pending and confirmed seats while releasing a declined reservation**; **keeps checkedIn independent from confirmed status after real F03 check-in**; **allows the global partner key to purchase another organizer’s published event**. |
| CANCEL | [cancellation.test.ts](../../../../tests/integration/partner/cancellation.test.ts): **keeps a cancelled pending ticket terminal when a previously selected slow payment job resumes**; **exposes F03 payment approval and decline transitions in ticket status and availability**. |
| LOAD | [partner-purchases.test.ts](../../../../tests/concurrency/partner-purchases.test.ts): **accepts exactly five of thirty simultaneous HTTP purchases in each of two fresh rounds**. Os asserts exigem distribuição exata 5/25, zero outros, tickets/jobs pending=5 e ocupação 5, com slowJobs=5. |
| ACCEPT | [full-flow.test.ts](../../../../tests/acceptance/full-flow.test.ts): **proves evaluator steps 2–16 through PostgreSQL, production HTTP routes, sessions, and the default worker**. |

## Todos os itens C-01 a C-42

| Item | Esperado × assertion/observação efetiva | Veredito |
| --- | --- | --- |
| C-01 | Sem chave no GET eventos: AUTH/ACCEPT retornam exatamente 401 e `{error: unauthorized}`. G. | **PASS** |
| C-02 | POST válido sem chave: H envia compra válida, exige 401/corpo exato e após as variantes mantém quatro tickets/jobs, sem escrita extra. Complementa AUTH, cujo caso sem chave era malformado. | **PASS** |
| C-03 | POST JSON inválido sem chave: AUTH/ACCEPT exigem 401, não erro de parser; auth instalada antes de express.json inspecionada. G. | **PASS** |
| C-04 | GET ticket existente sem chave: ACCEPT usa ticket real já criado e compara 401/corpo exato, sem dados; AUTH também nega consulta sem chave. G. | **PASS** |
| C-05 | AUTH repete GETs/POST válido e malformado com chave vazia e errada, incluindo ticket existente; H repete POST válido nas três variantes. Todos 401 genéricos. | **PASS** |
| C-06 | LIST/BUY/LOOK/ACCEPT com chave válida: 200 lista, 202 compra e 200 consulta; provedores/PG reais. G/P/H. | **PASS** |
| C-07 | AUTH chave errada/vazia + JSON truncado: 401 antes de parsing, nenhum erro de sintaxe exposto. G. | **PASS** |
| C-08 | LOG: captura console de falhas de auth nas três rotas e exige ausência de chave/PAN/email; AUTH verifica corpos genéricos; H não imprime nenhuma entrada sensível. G/H. Prova limitada às superfícies capturadas, não a logs externos inexistentes. | **PASS** |
| C-09 | LIST cria draft por F02 real e verifica ausência no array 200. G. | **PASS** |
| C-10 | LIST publica pelo F02 e compara ID/nome/startsAt/priceCents/availableSeats exatos; ACCEPT repete após publish HTTP, vagas=2/preço=10000. G. | **PASS** |
| C-11 | LIST publica evento de B, usa a mesma chave e exige presença e vagas corretas, sem filtro por owner. G. | **PASS** |
| C-12 | LIST compra a única vaga pela API real e verifica evento ainda listado com exactly zero seats e cinco campos. G. | **PASS** |
| C-13 | LIST/CANCEL usam cancelamento real e exigem ausência de cancelled e draft; nenhum elemento fictício. G. | **PASS** |
| C-14 | LIST usa clock injetado no F02 anterior ao início, cria evento válido com início já passado relativamente ao relógio da API e lista sem query params; exige presença e cinco campos exatos UTC. Porém **não executa criação/publicação e posterior avanço do mesmo relógio compartilhado**, procedimento obrigatório. A observação favorável de ausência de filtro não substitui esse procedimento; não se alterou produto/teste/contrato para suprir a lacuna. G. | **BLOCKED — procedimento contratual não executado** |
| C-15 | REAL/CANCEL/ACCEPT observam disponibilidade antes/depois de pending/confirmed/declined; ambos canais usam a ocupação F03. G. | **PASS** |
| C-16 | REAL primeira compra slow exige resposta <2 s, três campos, status pending, ticket/job persistidos, due futuro padrão; BUY confirma formato exato. G. | **PASS** |
| C-17 | BUY body válido em inexistente/draft/cancelled: cada 404 `{error: event_not_available}`; nenhum ticket/job adicional no evento ativo. ACCEPT/CANCEL confirmam cancelado real. G. | **PASS** |
| C-18 | BUY preenche vaga e repete: 409 `{error: sold_out}` e persistência final um ticket/job/ocupação. G. | **PASS** |
| C-19 | BUY testa campos ausentes, email inválido, tamanhos/letra, tipo não-string, extra, vazio e Content-Type ausente/texto; AUTH malformado autenticado. Cada assert é 422/corpo exato e total final somente da compra válida. G. | **PASS** |
| C-20 | BUY itera inexistente/draft/cancelled com cartão inválido, exige 422 antes do 404. G. | **PASS** |
| C-21 | BUY repete inválido após lotar, exige 422 antes de 409. G. | **PASS** |
| C-22 | BUY exige 404 para estados indisponíveis com body válido; CANCEL usa capacidade 2 com um pending e um confirmed antes de cancelar, depois compra 404 (não 409). G. | **PASS** |
| C-23 | BUY evento published cheio + body válido: 409 exato, só após auth/validação/disponibilidade. G. | **PASS** |
| C-24 | BUY e REAL comparam `Object.keys` a code/status/ticketId e pending; nenhum email/eventId/paymentUrl/message. G. | **PASS** |
| C-25 | BUY total final ticket=1/job=1/occupied=1 após matriz de inválidos e uma compra válida; ACCEPT consulta zero tickets/jobs para identidades inválidas, sem consumo de capacidade. G. | **PASS** |
| C-26 | LOOK/REAL: parceiro pending retorna 200 com exatamente ticketId/code/eventId/status/checkedIn=false e mesmos IDs/código. G. | **PASS** |
| C-27 | LOOK/REAL usam compra interna core real; **H complementa compra pela vitrine HTTP com sessão**, consulta seu ID na API e compara as cinco chaves exatas. Não se chama uma fixture apenas core de compra na UI. | **PASS** |
| C-28 | LOOK exige corpo idêntico 404 ticket_not_found para malformed e UUID inexistente. G. | **PASS** |
| C-29 | LOOK projeta sem email/identidade; P/H compram na API com email da conta e confirmam códigos externos ausentes da lista própria, mantendo o interno. G/P/H. | **PASS** |
| C-30 | CANCEL/REAL/ACCEPT esperam worker padrão e consultam confirmed com demais campos estáveis. G. | **PASS** |
| C-31 | CANCEL/REAL esperam declined e verificam vaga devolvida; ACCEPT faz recusa lenta padrão e nova venda. G. | **PASS** |
| C-32 | REAL faz check-in F03 verdadeiro e exige checkedIn=true/status confirmed; P faz pela gestão com ticket externo e interno. G/P. | **PASS** |
| C-33 | CANCEL: slow pending e quick confirmed no mesmo evento, cancelamento real, GETs externos cancelled/refunded, job cancelado; ACCEPT/P/H repetem pelo fluxo de gestão. G. | **PASS** |
| C-34 | CANCEL/ACCEPT: some da lista e POST válido 404 event_not_available; não há reserva adicional. G. | **PASS** |
| C-35 | CANCEL aguarda due lento padrão (~35 s), seleciona candidato e pausa antes de processar; cancela, retoma, continua cancelled/job cancelled. ACCEPT cancela antes de 30 s e observa ainda cancelled após 45 s. G. | **PASS** |
| C-36 | REAL/CANCEL: conta pending+confirmed e libera declined; resumo cancelado availableSeats=0 e array não contém evento. G. | **PASS** |
| C-37 | ACCEPT e H: compras reais nos dois canais alimentam painel/consulta/vagas; H compara painel exato 2/1/1/3/250/0, não contador paralelo. G/H. | **PASS** |
| C-38 | REAL **allows the global partner key to purchase another organizer’s published event**, ACCEPT cria E2 como B e compra com a mesma chave. G. | **PASS** |
| C-39 | LOAD rodada 1, F02 real, 30 POSTs, worker sem liquidação e delays padrão lentos: exatamente 5×202/25×409, nenhuma outra resposta; PG cinco pending/tickets/jobs. G/R. | **PASS** |
| C-40 | LOAD rodada 2, evento novo com capacidade 5, mesmas assertions e persistência. G/R. | **PASS** |
| C-41 | Leitura da montagem LOAD/fixtures: router F05 + chave F01 reais, evento F02 e serviço F03/PG reais, nenhum stub de camada; counts SQL depois de todas as respostas. G/R. | **PASS** |
| C-42 | R executa o arquivo completo de LOAD em processo, rede e DB novos: aprovado, duas rodadas novamente. G/W/ACCEPT separadamente exercitam timings padrão rápidos/lentos; não houve redução de delays para passar. | **PASS** |

## AC e CF

| Critério | Itens observados / veredito |
| --- | --- |
| F05-AC01 | **PASS**, C-01–C-08, AUTH/LOG/H: matriz real e precedência de autenticação. |
| F05-AC02 | **PASS**, C-16–C-25: payload/corpos exatos e 422→404→409. |
| F05-AC03 | **PASS**, C-26–C-32: cinco campos, ambos canais, estados e check-in. |
| F05-AC04 | **BLOCKED para aprovação integral**, pois C-14 não teve o procedimento exigido. Demais itens C-09–C-13/C-15/C-34/C-36 aprovados; há observação favorável, mas insuficiente para dispensar o relógio compartilhado. |
| F05-AC05 | **PASS**, C-16–C-18/C-30–C-38: pending/gateway/cancelamento/canais reais. |
| F05-AC06 | **PASS**, C-39–C-42: duas rodadas 30×5, repetidas em DB novo; ACCEPT ainda executa duas rajadas rápidas com worker ativo. |
| CF07 F01→F05 | **PASS**, C-01–C-08, middleware verdadeiro antes do parser. |
| CF08 F02→F05 | **BLOCKED para aprovação integral**, pela lacuna C-14. Os demais itens C-09–C-13/C-17/C-20/C-22 usam F02 real e foram aprovados. |
| CF09 F03→F05 | **PASS**, C-15–C-18/C-23–C-42, reserva/worker/ocupação/transições/consulta/cancelamento e concorrência reais. |

## Conclusão

**F05 com aprovação integral BLOCKED: 41 PASS / 1 BLOCKED (C-14)**. Não se identificou defeito funcional na listagem temporal, mas faltou executar o procedimento obrigatório do relógio compartilhado; a aprovação integral de **F05-AC04 e CF08** também fica bloqueada. Não se substitui contrato por equivalência presumida. Além disso, estado final documental **FAIL**, gates na main/histórico/paralelismo **BLOCKED**, modelo verificável **BLOCKED como proveniência**, conforme método. Não houve push/merge nem alteração de estado. Relatório novo, imutável depois do commit.
