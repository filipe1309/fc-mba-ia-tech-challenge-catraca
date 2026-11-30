# F03 — Núcleo transacional: especificação

**Estado:** especificação documental para implementação; nenhum comportamento é declarado implementado ou aprovado.
**Fontes normativas:** [DESAFIO.md](../../../DESAFIO.md), [PRD.md](../../PRD.md) e [plano-geral.md](../../plano-geral.md).
**Feature:** F03 — Núcleo transacional. **AC cobertos:** F03-AC01 a F03-AC07.
**Dependências provedoras:** F01 (identidade, autenticação e PostgreSQL) e F02 (eventos e publicação reais).
**Consumidores:** F04 (CF06), F05 (CF09) e F06 (CF12).

## 1. Objetivo e limites

F03 é a única autoridade para reservar vagas, congelar o preço, registrar ingressos e jobs de pagamento, liquidar resultados, editar capacidade/preço respeitando ocupação, cancelar eventos e executar check-in e agregações operacionais. Vitrine, API de parceiros e gestão chamam o mesmo serviço e a mesma persistência PostgreSQL; nenhum canal mantém contador, estado de ingresso, regra de cancelamento ou simulador paralelo.

F03 consome autenticação/identidade e conexão PostgreSQL de F01 e o repositório/estado de eventos de F02. Para a compra no contrato F01→F03 (CF02), uma identidade participante autenticada real é validada e associada ao ingresso; entrada inválida falha antes de gravar ticket ou job. Para F02→F03 (CF03), F03 consulta e bloqueia o evento real: rascunho/inexistente/cancelado não vende, publicação habilita compra, preço vigente é congelado e capacidade não pode ser reduzida abaixo de pendentes mais confirmados. Testes com doubles dessas dependências não satisfazem CF02/CF03.

F03 não renderiza telas, não implementa rotas fixas da API, não autentica organizadores/parceiros, não envia pagamentos reais e não aguarda o tempo simulado do gateway no pedido HTTP. A autorização do organizador fica com o limite de acesso de F06/F01, mas F03 revalida o estado do evento e as invariantes transacionais em toda mutação.

## 2. Decisões normativas

1. PostgreSQL é a autoridade transacional; transações do núcleo usam `READ COMMITTED`.
2. A ordem global de locks é **evento → ingresso → job de pagamento**. Nenhum caminho adquire job antes de evento e ingresso. Operações em vários ingressos ordenam IDs crescentemente em cada nível. O worker trata um ticket por transação e não segura locks de um ticket ao passar para outro.
3. Toda operação que possa mudar capacidade, ocupação, estado vendável ou check-in adquire primeiro `FOR UPDATE` na linha do evento. O evento serializa compra, edição, cancelamento, liquidação e check-in para aquele evento.
4. Em compra, o `COUNT` de ocupação é uma instrução SQL separada, executada somente depois que o lock do evento foi adquirido. Não fundir lock e count em uma mesma instrução/CTE nem contar antes do lock.
5. Ingresso pendente e job de pagamento são inseridos na mesma transação. Não há espera de rede, timer, fila externa ou janela de resposta do simulador nessa transação nem antes da resposta de compra.
6. Resultado simulado e `due_at` são persistidos uma vez e imutáveis. O número do cartão e qualquer parte dele não são armazenados, incluídos em logs, métricas, tracing, erros ou evidências.
7. Cancelamento marca evento, ingressos aplicáveis e jobs de ingressos pendentes na mesma transação. Transições de ticket e job são condicionais ao estado observado enquanto bloqueado.
8. Estado terminal de ingresso nunca volta a `pending`; resultado tardio/duplicado não o altera.

## 3. Modelo de dados e restrições

O esquema abaixo é o contrato lógico. Tipos podem usar a convenção UUID/string adotada pelo projeto, mantendo os mesmos campos, nulabilidade, semântica e constraints. F03 não renomeia nem duplica campos do evento de propriedade de F02.

### 3.1 Evento existente, pertencente a F02

F03 exige que o registro de evento usado pelo serviço contenha `id`, `organizer_id`, `name`, `starts_at`, `venue`, `capacity`, `price_cents`, `status`, `created_at` e `updated_at`. `status` é `draft | published | cancelled`; `capacity` é inteiro ≥ 1; `price_cents` é inteiro > 0. `starts_at` deve permanecer no futuro ao criar/editar. `organizer_id` e campos de apresentação continuam propriedade de F02. F03 lê e bloqueia esta mesma linha; não cria tabela sombra de evento.

### 3.2 `tickets`

| Campo | Tipo/constraint | Semântica |
| --- | --- | --- |
| `id` | UUID, PK | ID público/estável do ticket |
| `event_id` | UUID, FK `events(id)`, NOT NULL, índice | Evento vendido |
| `participant_user_id` | UUID, FK para usuário, NULL permitido | Participante autenticado da vitrine; NULL para venda de parceiro |
| `buyer_email` | texto, NOT NULL | E-mail validado do comprador; não concede acesso a “Meus ingressos” |
| `channel` | enum/check `storefront` ou `partner`, NOT NULL | Canal de origem |
| `code` | texto, NOT NULL, UNIQUE | Código de check-in gerado aleatoriamente |
| `status` | enum/check com valores `pending`, `confirmed`, `declined`, `cancelled` ou `refunded`, NOT NULL | Estado do ingresso |
| `checked_in` | boolean, NOT NULL, default false | Informação independente do estado |
| `price_paid_cents` | inteiro > 0, NOT NULL | Preço congelado no instante da compra; nunca atualizado por edição do evento |
| `created_at` | timestamptz, NOT NULL | Criação da reserva |
| `updated_at` | timestamptz, NOT NULL | Última transição do ingresso |
| `checked_in_at` | timestamptz, NULL | Instante do primeiro check-in; permanece como histórico em cancelamento |

Constraints adicionais: índice `(event_id, status)` para ocupação/contagens; índice `(event_id, id)` para locks ordenados; índice por `participant_user_id` para ingressos internos. CHECK obrigatório: `(channel = 'partner' AND participant_user_id IS NULL) OR (channel = 'storefront' AND participant_user_id IS NOT NULL)`. O `participant_user_id` é NULL exatamente para canal `partner` e preenchido para canal `storefront`. Código é único globalmente. Não guardar `card_number`, PAN, últimos dígitos, CVV ou qualquer fragmento do cartão.

### 3.3 `payment_jobs`

| Campo | Tipo/constraint | Semântica |
| --- | --- | --- |
| `id` | UUID, PK | ID interno do job |
| `ticket_id` | UUID, FK `tickets(id)`, NOT NULL, UNIQUE | Um job por ingresso |
| `state` | enum/check com valores `pending`, `completed` ou `cancelled`, NOT NULL | Estado do job |
| `outcome` | enum/check com valores `approved` ou `declined`, NOT NULL | Resposta determinística do simulador, imutável depois do INSERT |
| `due_at` | timestamptz, NOT NULL | Instante elegível para liquidação; imutável depois do INSERT |
| `created_at` | timestamptz, NOT NULL | Instante de criação |
| `completed_at` | timestamptz, NULL | Instante de aplicação de resultado, apenas em `completed` |
| `cancelled_at` | timestamptz, NULL | Instante de terminalização sem liquidação, apenas em `cancelled` |
| `terminal_reason` | enum/texto controlado, NULL | `event_cancelled` ou `ticket_not_pending`; motivo de terminalização sem efeito |

Constraints: índice parcial `(due_at, id) WHERE state = 'pending'`; `completed_at` existe somente para `completed`; `cancelled_at` e `terminal_reason` existem somente para `cancelled`. Um trigger PostgreSQL rejeita qualquer UPDATE que altere `outcome` ou `due_at`; a camada de repositório também não expõe esses campos para update. Testes tentam mutação direta no banco e via repositório. Atualizações permitidas mudam somente `state`, timestamps e motivo terminal.

### 3.4 Transições permitidas

| Entidade | Origem | Destino | Condição e efeito |
| --- | --- | --- | --- |
| Ticket | — | `pending` | Compra válida; ocupa vaga; cria job na mesma transação |
| Ticket | `pending` | `confirmed` | Worker: job aprovado, vencido, ticket ainda pendente e evento não cancelado |
| Ticket | `pending` | `declined` | Worker: job recusado, vencido, ticket ainda pendente e evento não cancelado; libera vaga |
| Ticket | `pending` | `cancelled` | Cancelamento de evento publicado; libera vaga e cancela job na mesma transação |
| Ticket | `confirmed` | `refunded` | Cancelamento de evento; receita sai do total confirmado |
| Ticket | `declined`, `cancelled`, `refunded` | — | Terminal; nenhuma resposta tardia ou repetida altera o estado |
| Ticket | `confirmed` | `confirmed` | Check-in apenas altera `checked_in` falso→verdadeiro uma vez; não muda ocupação/status |
| Job | — | `pending` | Criado atomicamente com ticket, `outcome` e `due_at` imutáveis |
| Job | `pending` | `completed` | Resultado aplicado exatamente uma vez a ticket pendente de evento ativo |
| Job | `pending` | `cancelled` | Cancelamento do evento ou ticket já não pendente; nenhum resultado aplicado |
| Job | `completed`, `cancelled` | — | Terminal e idempotente |

Recusa só libera a vaga ao gravar `declined`; uma falha/indisponibilidade de worker mantém ticket `pending` e ocupando vaga. Estado cancelado e estornado não são substituídos por `declined`/`confirmed` tardios. `checked_in` é independente; pode permanecer verdadeiro em ticket estornado para auditoria, embora evento cancelado reporte zero check-ins.

### 3.5 Gateway simulado e temporização

O simulador padrão mapeia o final transitório do cartão para resultado e atraso sem chamada de rede: `0001` aprova em 2–5 segundos; `0002` recusa em 2–5 segundos; `0003` aprova em 30–40 segundos; `0004` recusa em 30–40 segundos; qualquer outro final recusa em 2–5 segundos. A implementação padrão usa atrasos determinísticos de 2,5 s e 35 s, respectivamente, ambos dentro das janelas. A validação exige exatamente 16 dígitos antes de criar ingresso. O pedido retorna `pending` após commit sem esperar qualquer janela; modo acelerado é exclusivo de testes nomeados e não substitui verificação no modo padrão.

## 4. Serviço público F03

Implementar como serviço de domínio chamado diretamente por F04/F05/F06, sem mocks no aceite cross-feature. O serviço recebe repositórios de F01/F02 e PostgreSQL; comandos internos não aceitam um preço fornecido pelo consumidor.

```text
purchaseTicket({ eventId, channel, participantUserId?, buyerEmail, cardNumber })
  -> { ticketId, code, eventId, status: "pending", pricePaidCents }

editEvent({ eventId, organizerId, startsAt, capacity, priceCents, name?, venue? })
  -> evento atualizado ou erro de domínio

cancelEvent({ eventId, organizerId })
  -> { eventId, status: "cancelled", ticketsCancelled, ticketsRefunded, jobsCancelled }

checkInTicket({ eventId, code })
  -> { result: uma das mensagens normativas de R10, ticket? }

getTicket({ ticketId })
  -> ticket e estado público, sem dado de cartão

getEventSalesSummary({ eventId })
  -> { confirmed, pending, checkIns, availableSeats, revenueCents, refunded }

getOwnedEventSalesSnapshot(organizerId, eventId)
  -> { event, summary } | null
```

Tipos TypeScript das projeções: `TicketStatus = 'pending' | 'confirmed' | 'declined' | 'cancelled' | 'refunded'`; `PurchaseResult = { ticketId: string; code: string; eventId: string; status: 'pending'; pricePaidCents: number }`; `EventSalesSummary = { confirmed: number; pending: number; checkIns: number; availableSeats: number; revenueCents: number; refunded: number }`. Todos os valores de contagem são inteiros não negativos. `availableSeats` é zero para evento cancelado e, caso contrário, `max(capacity - pending - confirmed, 0)`.

`purchaseTicket` exige `channel=storefront` com `participantUserId` validado pelo provedor de sessão F01, ou `channel=partner` sem `participantUserId`; combinações incoerentes dão erro de domínio antes de persistência. `buyerEmail` é validado no limite HTTP e revalidado no serviço. `cardNumber` serve apenas à validação de 16 dígitos e à simulação transitória; não é copiado para entity/DTO/log. Erros de domínio estáveis incluem `invalid_purchase`, `event_not_available`, `sold_out`, `capacity_below_occupancy`, `event_not_editable` e `ticket_not_found`; F04/F05 traduzem esses erros conforme seus próprios contratos, sem reimplementar invariantes.

F03 não promete nomes de rotas privadas. O consumidor não escreve diretamente em `tickets` nem `payment_jobs`. Queries administrativas somente leitura podem usar projeções do serviço.

## 5. Protocolos transacionais

### 5.1 Compra por `purchaseTicket()` — F03-AC01/02

1. Antes de abrir transação, validar canal/identidade, e-mail e exatamente 16 dígitos ASCII. Não inserir nada se a validação falhar. O simulador faz cálculo síncrono local de `outcome` e atraso; nenhuma chamada de gateway aguarda resposta externa.
2. Abrir transação `READ COMMITTED`.
3. Executar `SELECT ... FROM events WHERE id = $1 FOR UPDATE`; verificar o mesmo evento real de F02 e que esteja publicado e não cancelado. Evento inexistente, rascunho ou cancelado retorna erro sem ticket.
4. **Em uma instrução posterior e separada**, contar `tickets` do evento com `status IN ('pending','confirmed')`. A query deve iniciar depois do retorno do lock; seu snapshot `READ COMMITTED` inclui as compras/transições confirmadas pela transação que liberou o lock.
5. Comparar contagem com `events.capacity`; se ocupação ≥ capacidade, retornar `sold_out`, sem inserir linhas.
6. Copiar `events.price_cents` lido sob lock para `tickets.price_paid_cents`; nunca aceitar preço do cliente.
7. Gerar UUID/código único; inserir `tickets(status='pending', checked_in=false, ...)`; em seguida inserir `payment_jobs(state='pending', outcome, due_at, ...)`. O `due_at` é calculado no banco no INSERT (`clock_timestamp() + intervalo`), sem alterar após criação.
8. Commit e retornar imediatamente o DTO `pending`. O endpoint não espera `due_at`, worker, sleep ou gateway. Falha de qualquer INSERT/commit reverte ambas as linhas e a vaga fica livre.

Cada compra disputa o mesmo lock da linha do evento; ocupação não ultrapassa lotação sem depender de mutex em processo, cache, contador denormalizado ou comportamento do parceiro.

### 5.2 Edição de evento — F03-AC04

F02 continua dono dos dados-base; todas as edições com efeito em data, lotação ou preço passam pelo método de F03. Transação `READ COMMITTED`: lock de evento primeiro; exigir organizador proprietário e evento não cancelado; validar início futuro, lotação inteira mínima de um e preço inteiro em centavos > 0; contar pendentes+confirmados em uma instrução posterior ao lock; rejeitar se nova capacidade < ocupação; atualizar termos do evento atomicamente. Uma compra concorrente que ganha primeiro congela o preço antigo e entra na contagem; uma edição que ganha primeiro define o preço/capacidade vistos pela compra posterior. Ticket já criado nunca muda `price_paid_cents`.

### 5.3 Cancelamento de evento — F03-AC06/07

Uma transação `READ COMMITTED` bloqueia o evento e valida proprietário/estado `published`. Depois bloqueia ingressos do evento em ordem crescente de ID. Depois bloqueia jobs correspondentes a tickets pendentes, em ordem crescente de ID. Nenhum job é bloqueado antes de seus tickets. Atualiza evento para `cancelled`; condiciona update de `pending → cancelled` e `confirmed → refunded`; mantém `declined` e terminais; marca jobs pendentes associados aos tickets que estavam pendentes como `cancelled`, `terminal_reason='event_cancelled'`. Toda seleção e atualização usa estado atual bloqueado e condições no `WHERE`. Commit único: evento, tickets e jobs não podem ficar parcialmente cancelados.

Uma chamada repetida não desfaz nem reexecuta transições. Edição, publicação e compras seguintes rejeitam evento cancelado. A resposta é dada após commit; a transação não espera worker. Invariante operacional: finalizar cancelamento em até 10 segundos no cenário de aceite, inclusive com job lento aguardando `due_at`.

### 5.4 Check-in e leitura do painel — F03-AC05/07

Check-in bloqueia primeiro o evento, depois procura/bloqueia ticket do código sob aquele evento. A primeira condição verdadeira, na ordem exata de R10, determina o resultado:

| Ordem | Condição | `result` literal |
| --- | --- | --- |
| 1 | Código inexistente ou ingresso associado a outro evento | `Ingresso inválido para este evento` |
| 2 | Evento cancelado | `Evento cancelado` |
| 3 | Ingresso não confirmado | `Ingresso não confirmado` |
| 4 | Ingresso já utilizado | `Ingresso já utilizado` |
| 5 | Nenhuma condição anterior | `Entrada liberada` |

Para resultado liberado, condicionar update a `status='confirmed' AND checked_in=false`; set `checked_in=true` e `checked_in_at`. Uma nova tentativa para ingresso usado retorna `Ingresso já utilizado` sem novo efeito; código de outro evento é inválido mesmo se o evento atual estiver cancelado. Lock de evento torna check-in exclusivo com cancelamento e evita dupla entrada. Check-in não adquire lock de job.

Painel lê uma agregação consistente de tickets e evento; `availableSeats = 0` se cancelado, senão `capacity - COUNT(pending, confirmed)`; `revenueCents` soma `price_paid_cents` somente de `confirmed`; `confirmed` inclui check-in; `checkIns` conta `confirmed AND checked_in`; `refunded` conta estornados. Evento cancelado sempre projeta `checkIns=0` e `availableSeats=0`; `declined` não entra em ocupação/receita.

Para a página de gestão, `getOwnedEventSalesSnapshot(organizerId, eventId)` filtra propriedade e agrega os campos do evento e as métricas em uma única instrução SQL. O retorno é `{ event, summary }`; recurso inexistente ou não pertencente ao organizador retorna `null`, sem carregar uma segunda leitura de evento. O método existente `getEventSalesSummary(eventId)` permanece compatível com consumidores que precisam somente das métricas.

### 5.5 Worker, liquidação e candidatos obsoletos — F03-AC03/07

O worker procura candidatos `state='pending' AND due_at <= clock_timestamp()` pelo índice parcial. A consulta de candidatos é somente leitura e não mantém lock/lease de job: um candidato pode ficar obsoleto entre seleção e liquidação, e o protocolo abaixo sempre revalida. Cada candidato é processado em transação independente, sem bloqueio em lote.

Para cada candidato: começar `READ COMMITTED`; bloquear evento `FOR UPDATE`; bloquear ticket `FOR UPDATE`; só então bloquear job `FOR UPDATE`. Revalidar dentro da transação os predicados `job.state='pending'`, `job.due_at <= clock_timestamp()`, `ticket.status='pending'`, `ticket.event_id=event.id`, `event.status='published'` e relação `job.ticket_id=ticket.id`. Se todos valem, aplicar `outcome`: ticket vai a `confirmed` ou `declined`, job vai a `completed` e `completed_at` é preenchido, tudo no mesmo commit. Se evento estiver cancelado ou ticket já for terminal, nunca aplicar `outcome`; caso job ainda esteja pendente, terminalizá-lo `cancelled` com motivo apropriado. Se `due_at` ainda não venceu ou job já terminal, não alterar ticket nem resultado. Candidatos em que o registro relacionado não exista são erro de integridade observável, não motivo para fabricar ticket. A descoberta de candidatos nunca bloqueia jobs; uma lista pode ficar obsoleta e deve ser totalmente revalidada depois de adquirir os locks, nessa ordem.

Cancelamento e worker seguem a mesma ordem evento→ticket→job. Se worker confirma primeiro, o cancelamento subsequente transforma o ticket em `refunded`; se cancelamento vence, marca ticket/job terminais e o worker não aplica a resposta. Para recusa, settlement primeiro resulta em `declined`, que cancelamento preserva; cancelamento primeiro resulta em `cancelled`, sem aplicação tardia da recusa.

Na reinicialização, o worker reconsulta jobs pendentes vencidos; nenhum estado apenas em memória é necessário. Se cair antes do commit, tudo continua pendente e elegível; se cair depois, job/ticket já terminais e duplicatas não alteram resultado. Múltiplos workers podem selecionar o mesmo candidato; os locks e revalidação fazem um único commit aplicar resultado.

## 6. Compatibilidade cross-feature: serviços reais

Estes contratos são os limites que os consumidores usam. Toda evidência abaixo instancia a aplicação, PostgreSQL, autenticação e serviços reais das features provedoras; não é permitido simular F03 em CF06/09/12 nem simular F01/F02 nos CF02/03.

| Consumidor / CF | Serviço F03 real requerido | Contrato observável e critérios de aceite |
| --- | --- | --- |
| F04 / CF06 | `purchaseTicket` storefront, `getTicket`, `getEventSalesSummary` | Sessão real de participante F01 fornece identidade; evento publicado real de F02 permite compra; resposta imediata é pending com code; pending/confirmed ocupa vaga; recusa libera; falta de vaga vira mensagem da vitrine; somente conta interna dona lê em “Meus ingressos”. F03 não implementa autenticação nem a interface. |
| F05 / CF09 | `purchaseTicket` partner, `getTicket`, listagem/ocupação F03, `cancelEvent` | Rotas F05 autenticam com F01, obtêm evento real de F02 e chamam F03; retorno `202 pending`, leitura reflete liquidação, disponibilidade considera pendentes/confirmados, cancelamento e rajada seguem núcleo; F05 traduz erros para códigos/status do contrato fixo. |
| F06 / CF12 | `editEvent`, `cancelEvent`, `checkInTicket`, `getEventSalesSummary`, `getOwnedEventSalesSnapshot` | Gestão real usa propriedade/autorização F01 e evento F02; ticket originado pela vitrine e ticket parceiro alimentam check-in/painel/cancelamento; preço de cada compra permanece congelado; cancelamento reporta transições corretas e painel terminal. A página de gestão obtém evento e métricas pelo snapshot proprietário de statement único. |

CF02: teste de ponta a ponta inicia sessão real F01, faz compra pelo serviço comum com participante válido, verifica `participant_user_id`, e então tenta identidade ausente/inválida; nenhuma linha `tickets` ou `payment_jobs` aparece para a tentativa inválida. CF03: fixtures de evento são criadas/publicadas pelo serviço real F02; compra real recusa draft, habilita após publicar, congela o preço observado e bloqueia edição de capacidade abaixo da ocupação real.

## 7. Métricas e auditabilidade

Instrumentar métricas nomeadas no limite transacional/worker, sem incluir ID de comprador, e-mail, código, PAN ou qualquer dígito do cartão como label ou campo. Labels permitidos são `channel`, `outcome`, `reason` e `operation`, de cardinalidade limitada.

| Métrica | Tipo/unidade | Definição |
| --- | --- | --- |
| `ticket_purchase_total` | counter | Tentativas por canal e resultado `accepted`, `invalid`, `event_unavailable`, `sold_out`, `failed` |
| `ticket_purchase_duration_seconds` | histogram | Duração de serviço HTTP/domínio até commit e retorno, exclui liquidação do gateway |
| `event_lock_wait_seconds` | histogram | Tempo esperando lock da linha do evento, por operação |
| `ticket_state_transition_total` | counter | Transições válidas por `from`, `to`, `reason`; sem dados pessoais |
| `payment_job_pending` | gauge | Quantidade atual de jobs `pending` |
| `payment_job_lateness_seconds` | histogram | `max(0, now - due_at)` no início de processamento de job vencido |
| `payment_job_stale_candidate_total` | counter | Candidato que falhou revalidação por evento/ticket/job, por razão controlada |
| `payment_worker_recovery_total` | counter | Jobs recuperados em polling após startup/restart |
| `event_cancel_duration_seconds` | histogram | Tempo da aquisição inicial de cancelamento até commit |
| `ticket_occupancy_limit_violation_total` | counter | Incremento diante de detecção de ocupação > capacidade; esperado sempre zero |

As métricas devem ser consultáveis pelo adaptador de telemetria previsto pelo app ou, no mínimo, pelo coletor de teste sem alterar invariantes. Contrato exige presença e semântica das séries, além de ausência de dados de cartão. Métricas não substituem consultas ao banco ou evidência das transições.

## 8. Rastreabilidade AC e riscos

| Critério | Cobertura normativa nesta spec |
| --- | --- |
| F03-AC01 (R05/R06) | §§ 1, 2, 4, 5.1, 6; reserva comum, criação atômica e retorno sem espera |
| F03-AC02 (R07) | §§ 2, 5.1; lock do evento e count em statement posterior sob `READ COMMITTED` |
| F03-AC03 (R08) | §§ 3.4, 5.5, 7; resultado, liberação, revalidação, timing, recuperação e duplicata |
| F03-AC04 (R01/R03) | §§ 3.1/3.2, 5.2, 6; validação, capacidade, preço histórico e concorrência |
| F03-AC05 (R09) | §§ 3.2, 4, 5.4, 6; código único, leitura e check-in sem vínculo por e-mail |
| F03-AC06 (R11) | §§ 3.4, 5.3/5.5, 6; atomicidade, terminalização de jobs e respostas tardias |
| F03-AC07 | §§ 2, 3.4, 5, 7; rollback, ordem universal, corridas, workers concorrentes/reiniciados e auditabilidade |

Riscos cobertos pelo contrato: mudança acidental da ordem de locks; regressão a isolamento inadequado ou count combinado/pré-lock; erro de privacy/logging; job órfão; update tardio de ticket terminal; handler duplicar regra para um canal; medição de compra incluir a espera do gateway; cancelamento não marcar jobs pendentes. Não se considera o trabalho concluído enquanto os cenários do contrato não forem executados; esta spec não afirma resultados de teste.

O aceite segue dois checkpoints, sem dependência circular: (1) F03 está pronta como provedora quando AC01–07 e CF02/CF03 forem aprovados com provedores reais F01/F02, permitindo iniciar F04/F05/F06; nesse checkpoint, CF06/CF09/CF12 continuam `BLOCKED`, não aprovados; (2) os três CF só são aceitos após a Wave 4 integrada, com testes reais dos consumidores e novos relatórios independentes. Aprovar prontidão de F03 não significa aceitação ponta a ponta nem conclusão global.