# F03 — Núcleo transacional: contrato de avaliação

**Escopo avaliado:** F03-AC01…F03-AC07, CF02, CF03 e serviços compartilhados exigidos por CF06/CF09/CF12.
**Estado:** critérios executáveis/documentais; nenhum item tem veredito ou evidência de execução nesta versão.
**Fonte normativa:** [DESAFIO.md](../../../DESAFIO.md), [PRD.md](../../PRD.md), [spec.md](spec.md), [plan.md](plan.md).

**Gate em dois checkpoints:** o primeiro relatório F03 avalia AC01–07, CF02 e CF03 para prontidão de consumo; CF06/CF09/CF12 recebem `BLOCKED` enquanto os consumidores F04/F05/F06 não estiverem implementados e integrados. Isso permite iniciar a Wave 4 depois da aprovação independente do provedor F03 sem fingir aceitação ponta a ponta. Após integrar a Wave 4, uma avaliação integrada independente reexecuta os itens CF06/CF09/CF12 com consumidores/provedores reais e atualiza o estado por relatório novo e imutável. Não marcar o produto global como completo até esse segundo checkpoint e o fluxo final.

## 1. Pré-requisitos e regras do avaliador

1. Usar worktree/branch F03 e SHA avaliado identificado; iniciar com `git status --short --branch` e confirmar que a branch é `docs/f03-docs` para esta entrega documental. Na futura avaliação do código, registrar a branch e commit corretos de implementação, não reutilizar este SHA como se fosse implementação.
2. Ambiente deve subir por `npm run up`, carregar seed idempotente, executar migrations F01/F02/F03 e worker; `npm run down` deve limpar serviços. Para ensaios direcionados: `npm run test:integration -- --run <caminho>` e `npm run test:concurrency -- --run <caminho>` conforme plan.md. `npm run gates` é o gate agregado. Se algum script de contrato ainda não estiver instalado, registrar item como bloqueado/falha e não inventar um comando substituto silenciosamente.
3. PostgreSQL real (mesma versão suportada pelo harness, PostgreSQL 17 no plano geral) deve ser usado para todos os testes de lock, isolamento, rollback e concorrência. Nada de SQLite, mocks ou fake repository como evidência de CF02, CF03, CF06, CF09, CF12 ou lotação.
4. Para CF02/03, criar sessão/usuário por F01 real e criar/publicar evento por F02 real. Para CF06/09/12, executar consumidor contra F03 real, rotas/aplicação e banco reais; não substituir provedores por stubs.
5. Usar eventos novos em cada rodada de lotação; resetar somente o banco de teste. Seed de usuário permanece idempotente. Registrar requests, respostas, tempos e queries sanitizados sem cartão, dígitos, CVV, código de ingresso ou e-mail em logs compartilhados.
6. O avaliador é independente do implementador; relatório futuro registra data UTC, SHA de código, ferramenta/modelo reais, item, veredito e evidência. Este contrato não afirma que testes foram executados ou passaram.

### Comandos base

| Finalidade | Comando |
| --- | --- |
| Ambiente local | `npm run up` |
| Derrubar ambiente | `npm run down` |
| Gate global | `npm run gates` |
| Compra/CF02/CF03 | `npm run test:integration -- --run tests/integration/ticketing/purchase-ticket.test.ts` |
| Mutação/cancelamento/check-in | `npm run test:integration -- --run tests/integration/ticketing/event-mutations.test.ts` |
| Worker/restart | `npm run test:integration -- --run tests/integration/ticketing/payment-worker.test.ts` |
| Concorrência do serviço 30×2 | `npm run test:concurrency -- --run tests/concurrency/ticketing/occupancy.test.ts` |
| Corridas determinísticas | `npm run test:concurrency -- --run tests/concurrency/ticketing/race-permutations.test.ts` |
| Privacidade/métricas | `npm run test:integration -- --run tests/integration/ticketing/privacy-and-metrics.test.ts` |

## 2. Itens verificáveis

Itens `F03-Txx` podem conter passos com assertions no teste automatizado, respostas HTTP/serviço, observação do banco e comandos de harness. O teste direcionado é um limite mínimo; `npm run gates` continua obrigatório para avaliação de feature integrada. Todo item deve guardar evidência reproduzível da execução efetivamente observada; resultado esperado abaixo não é afirmação de resultado.

### Reserva, capacidade, preço e provedores

| ID | Preparação e ação verificável | Resultado exigido / evidência |
| --- | --- | --- |
| F03-T01 | Criar usuário participante e sessão com F01 real; criar e publicar evento por F02 real; chamar `purchaseTicket` do fluxo storefront com identidade válida; observar a resposta antes do vencimento do job. | Um ticket `pending`, código único, `participant_user_id` correto e `price_paid_cents` do evento; uma linha de job `pending`; ambas existem após commit; resposta não espera liquidação. Capturar timestamps request/response e query sanitizada. **CF02.** |
| F03-T02 | Tentar pelo mesmo serviço, antes de qualquer INSERT, com participante ausente/inválido, canal incompatível, e-mail inválido e cartão de 15/17 caracteres. | Erro estável de domínio/validação e zero tickets/jobs novos; nenhuma vaga ocupada. A tentativa sem identidade não reutiliza nem cria participante implicitamente. **CF02.** |
| F03-T03 | Criar evento por F02 em `draft`; tentar compra; publicar esse mesmo evento pelo F02; repetir compra; usar também ID inexistente/cancelado. | Draft/inexistente/cancelado não cria ticket/job; publicação real habilita compra. Verificar estado da linha de evento, serviço e capacidade. **CF03.** |
| F03-T04 | Com evento publicado e capacity 2, iniciar duas compras independentes contra o serviço real em conexões PG distintas; repetir com capacity ocupada. | Com vagas há reserva pending e preço de F02; sem vaga a chamada resulta `sold_out`, sem linhas, sem exceção 500 e sem ocupação acima de 2. **CF03/F03-AC01/02.** |
| F03-T05 | Comprar ticket a 10.000 centavos, mantê-lo pending; editar preço do evento para 15.000 por F03; comprar segundo ticket ainda com ambos jobs pendentes. | Primeiro `price_paid_cents=10000`, segundo `15000`; editar não altera primeiro; ambos os preços continuam iguais após settlement/consulta do painel. Evidência inclui consulta antes e depois da liquidação. **CF03/F03-AC04.** |
| F03-T06 | Criar evento com occupancy por tickets pendentes e confirmados; solicitar edit de capacidade abaixo da occupancy, igual, e acima; tentar data passada e preço ≤ 0. | Capacidade menor é rejeitada; valor igual/maior é aceito se demais campos válidos; data não futura e preço inválido são rejeitados sem alteração parcial; contagem após lock inclui pending+confirmed. **CF03/F03-AC04.** |
| F03-T07 | Inspecionar tickets dos dois canais e tentar associar compra partner a conta por e-mail igual; observar resposta `getTicket`. | Código aleatório único com constraint DB, estado, `checkedIn`, evento e canal corretos; ticket de parceiro sem `participant_user_id`; e-mail igual não faz o ticket surgir em “Meus ingressos”. Nenhum PAN/dígito existe no schema/dto. **F03-AC05/CF06/09/12.** |

### Atomicidade, locks e corridas determinísticas

| ID | Agenda determinística (duas ordens quando indicado) | Resultado exigido / evidência |
| --- | --- | --- |
| F03-T08 | Forçar falha SQL depois do INSERT de ticket e antes do INSERT do job; repetir falha durante commit da transação, usando PostgreSQL de teste. | Rollback total: zero ticket, zero job e vaga disponível. Uma nova compra pode usar a vaga. Erro não deixa estado parcialmente persistido. |
| F03-T09 | Comprar enquanto pending; em seguida executar settlement aprovado e settlement recusado em fixtures separadas. | Aprovado: `pending→confirmed`, continua ocupando vaga. Recusado: `pending→declined`, vaga liberada exatamente após commit de settlement. Repetir delivery não muda estado nem contagem. |
| F03-T10 | **Compra vence lock de edição:** pausar operação depois do lock do evento; deixar edição de redução de capacity/preço aguardando; concluir compra e depois liberar edição. | Compra congela preço prévio e é incluída no count posterior; edição para capacidade inferior a nova ocupação falha sem update parcial. Confirmar lock wait e snapshot por conexões reais. |
| F03-T11 | **Edição vence lock de compra:** pausar edição depois do lock; iniciar compra; aplicar nova capacidade/preço e commitar antes de liberar compra. | Compra conta sob statement separado pós-lock e vê termos novos; preço congelado é o novo; capacidade reduzida só é aceita se não ficar abaixo da ocupação. Nenhum ticket com preço intermediário. |
| F03-T12 | **Compra vence lock de cancelamento:** pausar compra depois de adquirir lock do evento; iniciar cancelamento; commitar compra e depois executar cancelamento. | Cancelamento observa ticket criado e o terminaliza na mesma transação (`pending→cancelled`, job→`cancelled`); nenhum ticket pendente/job pendente órfão após o commit final. |
| F03-T13 | **Cancelamento vence lock de compra:** pausar cancelamento com evento bloqueado; iniciar compra; commitar cancelamento antes de liberar compra. | Compra revalida evento sob lock, recusa `event_not_available`, e não cria ticket/job. Evento permanece cancelado e não aceita nova compra. |
| F03-T14 | **Settlement aprovado vence cancelamento:** criar job aprovado vencido; worker seleciona e pausa após lock do evento/ticket e antes do job; iniciar cancelamento; concluir settlement e depois cancelar. | Settlement conclui ticket `confirmed`/job `completed`; cancelamento seguinte converte ticket em `refunded`, preserva job `completed`; contagem final e receita seguem estado refunded. |
| F03-T15 | **Cancelamento vence settlement:** worker seleciona candidato aprovado, mas pausa antes da transação; cancelamento bloqueia evento, tickets e jobs e commita; worker continua. | Ticket `cancelled`, job `cancelled`, nenhum `confirmed`; candidato stale revalida todos os predicados e não aplica outcome. Repetir com outcome recusado: ticket continua `cancelled`, não `declined`. |
| F03-T16 | Repetir disputa settlement/cancel com **outcome recusado em ordem settlement-first** e também com dois workers tendo selecionado o mesmo job. | Settlement-first deixa `declined`/job `completed`; cancelamento preserva `declined`. Entre dois workers somente uma transição ocorre; job/ticket ficam consistentes e não há deadlock. |
| F03-T17 | **Check-in vence cancelamento:** pausar check-in após event/ticket locks, iniciar cancelamento, completar entrada liberada e então cancelar. | Entrada foi registrada uma vez; cancelamento posterior estorna ticket confirmado. No resumo após cancelamento, check-ins exibidos são zero, checked_in histórico pode permanecer true. |
| F03-T18 | **Cancelamento vence check-in:** bloquear evento com cancelamento e iniciar check-in para código de ticket confirmado; commitar cancelamento antes de liberar check-in. | Check-in retorna `Evento cancelado`, não libera entrada, não muda ticket terminal. Lock order continua evento→ticket; nenhum job é bloqueado pelo check-in. |
| F03-T19 | Executar tentativa de `editEvent`, compra e check-in em paralelo em pelo menos um evento compartilhado e verificar locks/ordem no código e no harness. | Toda transação adquire primeiro evento; quando ticket necessário, adquire depois; quando job necessário, só depois do ticket. Não há rota que adquira job primeiro ou mantenha transação aberta durante espera do gateway. |

As pausas dos testes devem ser barreiras/hook de teste explícito que controla o ponto após aquisição do lock; devem atuar em conexões PostgreSQL reais e não podem substituir a lógica de lock. Os testes cobrem cada ordem descrita, sem depender de chance, sleep arbitrário ou ordem de execução do scheduler.

### Carga PostgreSQL, worker, gateway e privacidade

| ID | Ação verificável | Resultado exigido / evidência |
| --- | --- | --- |
| F03-T20 | Rodada 1: criar evento publicado novo com lotação 5 e executar 30 chamadas concorrentes ao serviço compartilhado `purchaseTicket()` em PostgreSQL real. Configurar jobs para não vencerem antes das respostas e consultar o estado após a rajada. | Exatamente 5 reservas aceitas como `pending` e 25 erros de domínio `sold_out`; cinco tickets/jobs pendentes e ocupação 5, sem exceder a capacidade. Guardar distribuição de resultados e query sanitizada. |
| F03-T21 | Rodada 2: evento novo distinto, mesma lotação 5, repetir as 30 chamadas concorrentes a `purchaseTicket()` sem reutilizar estado da rodada 1. | Novamente exatamente 5 reservas `pending`, 25 erros `sold_out`, cinco tickets/jobs e ocupação 5. Execução obrigatória em PostgreSQL real e repetível pelo comando de `occupancy.test.ts`. |
| F03-T22 | Para cartões de teste de 16 dígitos com finais `0001`, `0002`, `0003`, `0004` e outro final, criar uma compra por final em eventos isolados e observar job/estado. | `0001`: aprovado; `0002`: recusado; `0003`: aprovado; `0004`: recusado; outro final: recusado. Cada resposta inicial é pending e retorna antes da liquidação. Números usados são sintéticos e não entram em evidência persistida. |
| F03-T23 | Medir `created_at`, `due_at`, primeiro processamento e resultado final no modo padrão, usando relógio monotônico para duração e banco para elegibilidade. | Finais rápidos têm dueAt 2–5 s após criação e conclusão observável até 5 s no cenário de aceite; finais lentos têm dueAt 30–40 s e não liquidam antes de 30 s, terminam até 40 s. Valores predefinidos do plano (2,5 s e 35 s) são aceitáveis. Erro de clock/scheduler deve ser reportado, não escondido por modo acelerado. |
| F03-T24 | Recusar job rápido ainda pending e consultar disponibilidade antes/depois de settlement; repetir para aprovação. | Antes do resultado, pending ocupa; após `declined`, vaga volta; após `confirmed`, continua ocupada. Vagas sempre limitadas a capacity. |
| F03-T25 | Persistir job lento pending, parar worker antes de `due_at`, iniciar novamente após vencimento; observar polling e settlement. | Estado persistido é recuperado sem dado de memória; um ticket tem um resultado e um job terminal; métricas de recovery/stale pertinentes são observáveis. |
| F03-T26 | Executar mesmo candidato por dois workers e entregar duas vezes após um commit; repetir falha forçada antes do commit e restart. | Antes do commit job continua processável; depois do commit redelivery é no-op; nenhum ticket muda de terminal, nenhum job completa/cancela duas vezes e não há receita duplicada. |
| F03-T27 | Cancelar evento com ticket pending/job pending, incluindo job cujo `due_at` ainda está distante; acompanhar commit e apresentar candidato antigo ao worker após o cancelamento. | No mesmo commit, evento cancelado, pending→cancelled e job→cancelled com `event_cancelled`; duração observada ≤10 s; worker não aplica resposta tardia. Tickets confirmed viram refunded; declined permanece declined. |
| F03-T28 | Capturar logs, erros de validação, DTOs, métricas e linhas/esquema persistidos durante compra válida e inválida com cartões sintéticos. Verificar número completo e fragmentos distintivos do PAN em cada superfície observável. | Número completo e fragmentos não aparecem em persistência/log/label/DTO/erro/output nem há coluna para cartão; só resultado aprovado/recusado e `due_at` são persistidos. Retentativa não inclui cartão em mensagem de erro. |
| F03-T29 | Ler as séries definidas em `spec.md` durante compra, espera de lock, settlement, stale candidate, restart e cancelamento. | Counters/histograms/gauges existem e têm unidades/labels previstos; labels têm cardinalidade limitada e não contêm PII/card/ticket code; violações de ocupação ficam em zero em toda execução. |
| F03-T30 | Forçar erro de unicidade/colisão de código antes do commit e refazer a inserção de forma limitada; consultar estado. | Nenhum ticket/job parcial; código permanece único; retry não duplica consumo nem cria mais de um job por ticket. Se colisão não puder ser recuperada dentro do limite documentado, transação falha inteira. |

### Consumidores reais e painéis

| ID | Ação verificável | Resultado exigido / evidência |
| --- | --- | --- |
| F03-T31 / CF06 | Abrir vitrine e conta de participante reais (F04/F01), usar evento publicado real (F02), comprar; aguardar recusa em fixture e confirmação em outra; esgotar capacity. | F04 reflete pending/código, depois status confirmado/recusado, recusa libera vaga e esgotamento usa exatamente `Ingressos esgotados`; o ticket veio do `purchaseTicket` F03 real. |
| F03-T32 / CF09 | Usar as três rotas reais F05 com `X-Api-Key` real (F01), evento publicado real F02, compras e consultas por `ticketId`; incluir dois tickets ocupando lotação e cancelar evento. | API observa disponibilidade do F03, `202 pending`, estado final, erro sold_out/indisponível conforme contrato e cancelamento real. F05 não mantém cópia de capacidade nem status. |
| F03-T33 / CF12 | Com F06/F01/F02 reais, criar um ticket storefront e outro partner, liquidar, fazer check-in, alterar preço entre compras e cancelar evento em fixture separada. | Check-in encontra tickets de ambos canais; painel soma preço histórico certo, confirmed/pending/check-ins/available/refunded conforme spec; cancelamento gera `cancelled`/`refunded`, receita confirmada zero e check-ins/vagas zero. |
| F03-T34 | Executar checks R10 pelo serviço real: código inexistente e código válido de outro evento; evento cancelado com tickets `cancelled` e `refunded`; tickets `pending` e `declined` em evento ativo; confirmado já usado e confirmado válido. | Mensagens exatas e precedência R10; uma disputa de check-in produz uma única `Entrada liberada`; check-in não muda o status do ticket. `refunded` só é alcançável pelo cancelamento do evento e, portanto, sua resposta deve respeitar a precedência `Evento cancelado`. |
| F03-T35 | Comparar `getEventSalesSummary` com query independente sobre `tickets` para combinações pending/confirmed/declined/cancelled/refunded e checked_in; repetir em evento cancelado. | Cada métrica bate definição; receita só inclui confirmed e preço histórico; `refunded` não conta receita/confirmados; evento cancelado projeta zero disponibilidade/check-ins. |
| F03-T36 / CF12 | Como organizador A, obter `getOwnedEventSalesSnapshot(A, eventId)` para evento próprio com venda pendente; conferir evento e métricas no mesmo retorno. Repetir com organizador B e com evento inexistente. | Retorna `{ event, summary }` com propriedade, todos os campos atuais do evento e seis métricas agregadas em uma instrução SQL; organizador incorreto/inexistente recebe `null`. Evidência de código/query confirma uma única instrução, evitando combinar snapshots divergentes. O método `getEventSalesSummary` permanece compatível com os demais consumidores. |

## 3. Mapeamento F03-AC → itens

| Critério de aceite do PRD | Itens mínimos que o cobrem | Dependências/prova real |
| --- | --- | --- |
| F03-AC01 — reserva compartilhada, pending + job atômicos, resposta sem gateway (R05/R06) | F03-T01, T04, T08, T22, T24 | F01/F02 reais em T01; PostgreSQL real em T08 |
| F03-AC02 — não exceder lotação, 30 compras × 2 rodadas (R07) | F03-T04, T10–T13, T19–T21 | PostgreSQL real, 30 chamadas concorrentes ao serviço por rodada, 2 eventos novos |
| F03-AC03 — outcomes, liberação, restart e duplicidade (R08) | F03-T09, T14–T16, T22–T26 | Worker e DB reais; todos os finais e janelas em T22–T23 |
| F03-AC04 — edição/data/capacidade/preço histórico (R01/R03) | F03-T05, T06, T10, T11 | F02 real para evento; PostgreSQL real para corrida |
| F03-AC05 — código único e projeção (R09) | F03-T07, T30, T34, T35, T36 | Serviço/DB reais; sem associação por e-mail; snapshot protegido por organizador |
| F03-AC06 — cancelamento terminal ≤10 s e resposta tardia no-op (R11) | F03-T12, T13, T14–T18, T27, T32, T33 | PG real, worker real, F05/F06 reais para CF09/12 |
| F03-AC07 — rollback, concorrência, ordem, stale/idempotência e auditoria | F03-T08, T10–T19, T25–T30, T36 | PG real, falhas injetadas, workers reais, métricas e consistência do snapshot |

Critérios F03-AC01–07 preservam IDs do PRD; falha em qualquer item obrigatório reprova o critério associado. Passar item unitário sem o fluxo real não prova aceitação cross-feature.

## 4. Mapa cross-feature do PRD

| CF | Aresta e comportamento | Itens de evidência deste contrato |
| --- | --- | --- |
| CF02 | F01→F03: identidade participante real associa ingresso; entrada inválida não cria ticket/job. | F03-T01, T02 |
| CF03 | F02→F03: rascunho não vende; publicação habilita; preço congela; capacidade respeita ocupação. | F03-T03–T06, T10, T11 |
| CF06 | F03→F04: pending/confirmed/declined/código/vaga são refletidos pela vitrine real; recusa libera e esgotamento é claro. | F03-T31, apoiado por T01, T09, T24 |
| CF09 | F03→F05: API real usa reserva, estados, ocupação, cancelamento e concorrência do núcleo. | F03-T22–T27 e T32; F05-AC06 deve provar carga via rotas HTTP reais após a Wave 4. F03-T20/T21 são prova de concorrência do serviço provedor, não prova da API consumidora. |
| CF12 | F03→F06: os dois canais alimentam check-in, preço histórico, painel e cancelamento. | F03-T05, T07, T27, T33–T35 |

CF01/04/05/07/08/10/11 são responsabilidade de outros contratos; F03 não os declara aprovados. Os contratos F04/F05/F06 devem mapear também as arestas que consomem F03, conforme PRD; este contrato cobre a prova F03 e aponta os itens exatos a executar.

## 5. Matriz de cenários de corrida e audit trail

### Permutações obrigatórias

| Disputa | Ordem A | Estado final exigido | Ordem B | Estado final exigido |
| --- | --- | --- | --- | --- |
| Compra × edição de preço/capacidade | Compra obtém event lock primeiro | Ticket congela preço antigo; edição conta a ocupação nova e não reduz abaixo dela | Edição obtém event lock primeiro | Compra observa preço/capacity atualizados e congela preço novo |
| Compra × cancelamento | Compra obtém event lock primeiro | Cancelamento posterior converte pending→cancelled e job→cancelled | Cancelamento obtém event lock primeiro | Compra revalida evento cancelado e não insere nada |
| Settlement aprovado × cancelamento | Settlement termina primeiro | confirmed/job completed; cancelamento seguinte converte confirmed→refunded | Cancelamento termina primeiro | ticket/job cancelled; worker stale não confirma |
| Settlement recusado × cancelamento | Settlement termina primeiro | declined/job completed; cancelamento preserva declined | Cancelamento termina primeiro | cancelled/job cancelled; worker não recusa tardiamente |
| Check-in × cancelamento | Check-in termina primeiro | check-in gravado uma vez; cancelamento estorna e painel mostra zero check-ins | Cancelamento termina primeiro | check-in responde evento cancelado, sem entrada |

Cada ordem é rodada com duas conexões ou processos independentes contra o mesmo PostgreSQL; barreira determinística indica aquisição/liberação de locks, e a evidência inclui ordem observada, contagens antes/depois, estado de evento/ticket/job e ausência de deadlock. Para settlement/cancel, repetir com worker selecionando candidato antes do cancelamento e pausado antes de abrir a transação para provar revalidação de stale candidate.

### Verificação da ordem e dos predicados

O avaliador examina SQL e prova em runtime que:

- Todas as transações relevantes iniciam em `READ COMMITTED`.
- Compra: `SELECT event FOR UPDATE` acontece antes do `COUNT` e ambos são statements distintos. O count considera exatamente `pending + confirmed` e usa snapshot após espera do lock.
- Edição, cancelamento, settlement e check-in adquirem evento antes de ticket/job; settlement e cancelamento adquirem ticket antes de job. Locks multi-row são ordenados por ID ascendente. Nenhum caminho dá `FOR UPDATE` no job durante a seleção do candidato.
- Settlement aplica resultado somente se `job.state='pending'`, `due_at <= clock_timestamp()`, `ticket.status='pending'`, `ticket.event_id=event.id`, evento publicado/não cancelado e job aponta para aquele ticket. Predicados são revalidados dentro da transaction sob locks.
- Cancelamento de evento publica estado terminal e cancela jobs de todos os tickets que estavam pending no mesmo commit; falha em qualquer update reverte evento, tickets e jobs juntos.
- Nenhuma transação contém espera de gateway, `sleep`, request HTTP externo ou espera até `due_at`.

## 6. Política de veredito

Cada item recebe `PASS`, `FAIL` ou `BLOCKED`, com comando/fixture, timestamps úteis, expected/observed e evidência redigida. `BLOCKED` não equivale a aprovação. Problema de ambiente ou comando é registrado e retomado após correção. Nenhuma evidência deve conter PAN completo, fragmentos do cartão, CVV, credenciais ou dados pessoais desnecessários. O relatório futuro aponta SHA avaliado e nunca é editado depois do commit; correção exige novo relatório de avaliação. A aprovação só ocorre se todos os itens obrigatórios aplicáveis e CF02/03/06/09/12 passarem, sem violações de lotação, transições, privacidade ou lock order.