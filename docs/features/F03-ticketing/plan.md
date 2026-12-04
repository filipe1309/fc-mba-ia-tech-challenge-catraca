# F03 — Núcleo transacional: plano de implementação

> Plano de implementação futura. Executar em worktree isolado após F01 e F02 aprovadas/integradas. Cada tarefa segue teste primeiro: teste PostgreSQL real falhando, implementação mínima, verificação direcionada. Este plano descreve arquivos a serem criados/modificados; não declara que código ou testes já existem ou passaram.

**Objetivo:** fornecer a F04/F05/F06 um núcleo PostgreSQL transacional único para compra, edição, liquidação, cancelamento, check-in e métricas, mantendo a lotação e o histórico de preço corretos.
**Arquitetura:** monólito TypeScript/Express com serviço de domínio compartilhado, PostgreSQL `READ COMMITTED` e worker independente que processa jobs persistidos. Todas as transições usam a ordem de lock evento→ingresso→job; compra conta ocupação em statement posterior ao lock do evento.
**Tecnologias:** Node.js LTS, TypeScript, PostgreSQL 17, `pg`, Vitest, Supertest; Docker Compose para testes PostgreSQL. Reutilizar o harness e validação compartilhados existentes, sem criar um segundo banco ou um segundo simulador.

## 1. Arquivos e ownership

| Ação durante implementação | Caminho exato | Responsabilidade |
| --- | --- | --- |
| Criar | `src/modules/ticketing/domain/ticket.ts` | Estados, transições, erro de domínio e invariantes puros |
| Criar | `src/modules/ticketing/domain/payment-schedule.ts` | Mapeamento transitório final→resultado/atraso; não recebe logger nem persiste cartão |
| Criar | `src/modules/ticketing/application/ticketing-service.ts` | `purchaseTicket`, edição, cancelamento, check-in e queries públicas |
| Criar | `src/modules/ticketing/application/payment-worker.ts` | Poll, revalidação, settlement e recuperação idempotente |
| Criar | `src/modules/ticketing/infrastructure/ticketing-repository.ts` | SQL, locks explícitos, inserts/updates condicionais e agregações |
| Criar | `src/modules/ticketing/infrastructure/payment-job-repository.ts` | Leitura de candidatos e SQL de terminalização dentro da transação existente |
| Criar | `src/modules/ticketing/infrastructure/ticketing-metrics.ts` | Instrumentação de métricas com labels limitados e sem dados sensíveis |
| Criar | `src/db/migrations/create-tickets-and-payment-jobs.sql` | Tabelas, constraints, trigger de imutabilidade e índices F03 |
| Criar | `tests/unit/ticketing/domain/ticket.test.ts` | Transições puras e estados terminais |
| Criar | `tests/unit/ticketing/domain/payment-schedule.test.ts` | Cartões e janelas do simulador, com verificação de não persistência |
| Criar | `tests/integration/ticketing/purchase-ticket.test.ts` | Compra/rollback/preço/CF02/CF03 em PostgreSQL real e provedores reais |
| Criar | `tests/integration/ticketing/event-mutations.test.ts` | Edição, cancelamento, check-in e painel em PostgreSQL real |
| Criar | `tests/integration/ticketing/payment-worker.test.ts` | Settlement, stale candidates, restart e idempotência |
| Criar | `tests/concurrency/ticketing/occupancy.test.ts` | 30 chamadas concorrentes ao serviço × duas rodadas, PostgreSQL real |
| Criar | `tests/concurrency/ticketing/race-permutations.test.ts` | Agendamentos determinísticos de compra/edição/cancelamento/check-in/settlement |
| Criar | `tests/integration/ticketing/privacy-and-metrics.test.ts` | Auditoria de logs/telemetria e semântica das métricas |
| Modificar | `src/db/migrations/index.ts` | Registrar migration F03 seguindo convenção de F01/F02 |
| Modificar | `src/app.ts` | Compor/exportar instâncias reais de serviço para F04/F05/F06, sem duplicar regras |
| Modificar | `src/worker.ts` | Montar worker F03 com conexão e lifecycle de shutdown compartilhados |
| Modificar | `package.json` | Scripts direcionados `test:integration` e `test:concurrency` compatíveis com o harness em container |
| Modificar | `compose.test.yaml` | Garantir PostgreSQL real isolado e pronto para testes de integração/concorrência |

O arquivo de migration tem nome estável e será registrado pelo mecanismo de migrations já existente, sem renomear migrations de F01/F02. Nenhuma rota ou tela de F04/F05/F06 é criada por F03. O módulo e os testes acima são ownership exclusivo de F03; alteração de `src/app.ts`, migration index, `src/worker.ts` e scripts compartilhados deve ser coordenada com dono do arquivo.

## 2. Comandos de validação previstos

Os scripts-raiz devem delegar ao container de testes conforme harness do plano geral. Comandos abaixo são os nomes exatos que a implementação do harness deverá oferecer:

- Teste unitário direcionado: `npm run test:unit -- --run tests/unit/ticketing/domain/ticket.test.ts`
- Compra e provedores reais: `npm run test:integration -- --run tests/integration/ticketing/purchase-ticket.test.ts`
- Mutação/check-in: `npm run test:integration -- --run tests/integration/ticketing/event-mutations.test.ts`
- Worker: `npm run test:integration -- --run tests/integration/ticketing/payment-worker.test.ts`
- Privacidade/métricas: `npm run test:integration -- --run tests/integration/ticketing/privacy-and-metrics.test.ts`
- Rajada PostgreSQL: `npm run test:concurrency -- --run tests/concurrency/ticketing/occupancy.test.ts`
- Permutações: `npm run test:concurrency -- --run tests/concurrency/ticketing/race-permutations.test.ts`
- Feature gate: `npm run gates`

`npm run test:concurrency` precisa iniciar/aguardar PostgreSQL de teste real e terminar com cleanup; os testes não usam SQLite, memória ou stubs como prova de lock. O modo acelerado de relógio/gateway é permitido só em testes explicitamente nomeados; o contrato de timing também roda em modo padrão. Nunca executar dois comandos concorrentes contra o mesmo compose/banco.

## 3. Tarefas pequenas, test-first

### Tarefa 1 — Estados, transições e schedule puro

**Arquivos:** `src/modules/ticketing/domain/ticket.ts`, `src/modules/ticketing/domain/payment-schedule.ts`, `tests/unit/ticketing/domain/ticket.test.ts`, `tests/unit/ticketing/domain/payment-schedule.test.ts`.

- [ ] Escrever testes de transição pending→confirmed/declined/cancelled, confirmed→refunded, check-in sem mudança de status e rejeição de qualquer reabertura terminal; executar `npm run test:unit -- --run tests/unit/ticketing/domain/ticket.test.ts` e confirmar que falham antes dos módulos existirem.
- [ ] Escrever tabela de schedule para `0001`, `0002`, `0003`, `0004` e final genérico: resultado e atraso dentro da faixa rápida 2–5 s ou lenta 30–40 s. Rodar `npm run test:unit -- --run tests/unit/ticketing/domain/payment-schedule.test.ts` para verificar a falha inicial.
- [ ] Implementar tipos/enums e transições fechadas; o schedule deve aceitar cartão apenas em memória e retornar `outcome` mais duração, sem guardar, retornar, logar ou instrumentar número/final.
- [ ] Reexecutar os dois comandos unitários; resultado esperado nesta etapa é todos os testes direcionados aprovados, sem declarar que gates globais passaram.

### Tarefa 2 — Schema, constraints e repositório transacional

**Arquivos:** `src/db/migrations/create-tickets-and-payment-jobs.sql`, `src/db/migrations/index.ts`, `src/modules/ticketing/infrastructure/ticketing-repository.ts`, `src/modules/ticketing/infrastructure/payment-job-repository.ts`, `tests/integration/ticketing/purchase-ticket.test.ts`.

- [ ] Criar primeiro testes de constraints: unicidade de código/job por ticket, estados permitidos, preço > 0, `checked_in` independente, `outcome`/`due_at` imutáveis e nulabilidade coerente; executar `npm run test:integration -- --run tests/integration/ticketing/purchase-ticket.test.ts` contra PostgreSQL real para observar falhas.
- [ ] Implementar migration e rollback seguro de migration não aplicada; adicionar índice `(event_id,status)`, índice de candidatos pendentes por `due_at`, constraints da spec e trigger PostgreSQL que rejeita alterações em `outcome`/`due_at` após INSERT.
- [ ] Implementar helper de transação `READ COMMITTED` e métodos que recebem um client/transaction já aberto. Métodos de ticket/job não podem abrir transaction aninhada nem adquirir job lock antes de evento/ticket.
- [ ] Rodar o teste de migration/constraints com o comando da etapa e verificar que `outcome`/`due_at` não são atualizados pela aplicação nem aceitos em update no repositório.

### Tarefa 3 — Compra real com CF02 e CF03

**Arquivos:** `src/modules/ticketing/application/ticketing-service.ts`, `src/modules/ticketing/infrastructure/ticketing-repository.ts`, `tests/integration/ticketing/purchase-ticket.test.ts`.

- [ ] Escrever testes usando login/sessão F01 real, usuário participante real, criação/publicação de evento por F02 real e PostgreSQL real: compra válida, identidade ausente/inválida, evento draft, evento publicado, cartão inválido, preço congelado. Executar o comando de compra e registrar as falhas observadas antes da implementação.
- [ ] Implementar validação do canal e identidade antes da persistência; dentro da transação: `READ COMMITTED`, `SELECT event FOR UPDATE`, depois `SELECT COUNT` em statement SQL separado, checagem de lotação, cópia do preço e INSERT de ticket seguido de job.
- [ ] Derivar schedule transitório sem chamar rede; persistir apenas `outcome` e `due_at`, com prazo baseado no relógio PostgreSQL. Redigir/ocultar campos sensíveis de bodies e erros antes que alcancem logs.
- [ ] Garantir que o DTO `pending` só sai depois do commit e antes de expirar o job; não aguardar o worker.
- [ ] Reexecutar `npm run test:integration -- --run tests/integration/ticketing/purchase-ticket.test.ts`; a prova CF02 deve associar participante real, e CF03 deve usar evento real F02.

### Tarefa 4 — Rollback, preço durante pendência e edição concorrente

**Arquivos:** `src/modules/ticketing/application/ticketing-service.ts`, `src/modules/ticketing/infrastructure/ticketing-repository.ts`, `tests/integration/ticketing/purchase-ticket.test.ts`, `tests/concurrency/ticketing/race-permutations.test.ts`.

- [ ] Escrever teste que injeta falha após INSERT de ticket e antes de INSERT de job; verificar que transação reverte ambas e capacidade fica disponível. Executar os dois testes direcionados para observar falha.
- [ ] Escrever cenário de ticket pending com preço antigo, editar preço usando método real, e comprar novo ticket antes da liquidação; verificar preço antigo e novo imutáveis mesmo com ambos pending.
- [ ] Implementar `editEvent`: lock do evento; ownership/estado e validações; count em statement posterior ao lock; rejeitar capacity < occupied; update de preço/capacidade em mesma transação.
- [ ] Adicionar hooks de teste fora do caminho normal para impor edit-first e purchase-first; não adicionar lock ou sleep de sincronização à aplicação de produção.
- [ ] Rodar `npm run test:integration -- --run tests/integration/ticketing/purchase-ticket.test.ts` e `npm run test:concurrency -- --run tests/concurrency/ticketing/race-permutations.test.ts`.

### Tarefa 5 — Worker, job terminal e liquidação

**Arquivos:** `src/modules/ticketing/application/payment-worker.ts`, `src/modules/ticketing/infrastructure/payment-job-repository.ts`, `src/modules/ticketing/infrastructure/ticketing-repository.ts`, `src/worker.ts`, `tests/integration/ticketing/payment-worker.test.ts`.

- [ ] Escrever testes para job não vencido, aprovado, recusado, evento/ticket terminal após seleção do candidato, dois workers com o mesmo candidato, crash antes do commit, restart e redelivery depois do commit. Executar `npm run test:integration -- --run tests/integration/ticketing/payment-worker.test.ts` e registrar falhas.
- [ ] Implementar polling de jobs vencidos sem manter lock de job; para cada candidato, abrir transaction e lockear/revalidar evento→ticket→job e todos os predicados da spec; concluir ticket/job atomicamente.
- [ ] Job pendente cujo ticket não está pendente ou evento cancelou vira `cancelled` com motivo controlado, sem aplicar `outcome`; job ainda não vencido permanece pendente.
- [ ] Ligar startup/shutdown ao worker persistente e garantir restart retoma vencidos; falha antes de commit não perde job e falha depois do commit não repete transição.
- [ ] Reexecutar comando de worker direcionado; confirmar efeitos uma única vez por queries PG antes de avançar.

### Tarefa 6 — Cancelamento atômico, check-in e painel

**Arquivos:** `src/modules/ticketing/application/ticketing-service.ts`, `src/modules/ticketing/infrastructure/ticketing-repository.ts`, `src/modules/ticketing/infrastructure/payment-job-repository.ts`, `tests/integration/ticketing/event-mutations.test.ts`.

- [ ] Escrever testes de cancelamento com tickets pending/confirmed/declined e jobs pendentes/concluídos; incluir falha injetada entre updates e verificar rollback total. Rodar `npm run test:integration -- --run tests/integration/ticketing/event-mutations.test.ts` para observar falhas.
- [ ] Implementar cancelamento: event lock; lock de tickets em ordem de ID; job locks depois, também ordenados; uma transaction atualiza evento, pending→cancelled, confirmed→refunded e jobs do pending→cancelled. Revalidar estado no `WHERE` e preservar declined/terminal.
- [ ] Implementar check-in com event→ticket, ordem de mensagens R10, condição atômica e sem job lock; evento cancelado retorna mensagem normativa.
- [ ] Implementar projeção de painel por definições exatas: confirmed, pending, check-ins de confirmados, vagas, receita por `price_paid_cents`, refunded; evento cancelado força zero vagas/check-ins. Para a gestão, expor `getOwnedEventSalesSnapshot(organizerId, eventId)` com campos do evento e métricas agregados na mesma instrução SQL e filtro de proprietário; manter `getEventSalesSummary(eventId)` para consumidores que precisam somente das métricas.
- [ ] Reexecutar comando de mutações e consultar banco depois de cada cenário; cancelamento deve terminar sem esperar `due_at` de jobs lentos.

### Tarefa 7 — Permutações determinísticas e concorrência PostgreSQL

**Arquivos:** `tests/concurrency/ticketing/occupancy.test.ts`, `tests/concurrency/ticketing/race-permutations.test.ts`, `compose.test.yaml`.

- [ ] Criar primeiro dois casos de rajada no provedor: evento publicado com capacity 5, 30 chamadas concorrentes ao serviço real `purchaseTicket()` em PostgreSQL, jobs ainda não vencidos até as reservas serem decididas; executar duas rodadas com eventos novos. Confirmar cinco reservas pendentes e 25 `sold_out` por rodada.
- [ ] Não criar rota HTTP temporária em F03 para simular F05. O teste de carga das rotas reais e seus status HTTP pertence ao consumidor F05-AC06/CF09 e permanece bloqueado até a API F05 existir na Wave 4; T20/T21 provam somente o núcleo concorrente do provedor.
- [ ] Completar as seis provas de compra/edição/cancelamento/check-in/settlement da matriz do contrato; usar barreiras de teste explícitas e conexões PostgreSQL distintas para forçar a ordem pretendida. Nenhum scheduler em memória substitui a prova do lock.
- [ ] Se qualquer cenário exceder lotação, ajustar protocolo na origem (não apenas o teste), preservar ordem global e repetir todos os cenários.
- [ ] Executar `npm run test:concurrency -- --run tests/concurrency/ticketing/occupancy.test.ts` e `npm run test:concurrency -- --run tests/concurrency/ticketing/race-permutations.test.ts`; verificar contagens e estados com queries na mesma instância PostgreSQL.

### Tarefa 8 — Privacidade, métricas e contrato de consumo

**Arquivos:** `src/modules/ticketing/infrastructure/ticketing-metrics.ts`, `src/modules/ticketing/application/ticketing-service.ts`, `src/modules/ticketing/application/payment-worker.ts`, `tests/integration/ticketing/privacy-and-metrics.test.ts`, `src/app.ts`.

- [ ] Escrever testes antes da instrumentação: captura de logs/telemetria não contém cartão completo nem qualquer dígito; métricas incluem counters/histograms/gauges nomeados e labels limitados; F04/F05/F06 chamam a mesma instância do serviço.
- [ ] Implementar métricas da spec sem labels de alta cardinalidade nem informações pessoais, acrescentando observabilidade para wait de evento, duração de compra/cancelamento, transição, fila/atraso, candidato stale e violação de ocupação.
- [ ] Expor a interface estável dos métodos `purchaseTicket`, `editEvent`, `cancelEvent`, `checkInTicket`, `getTicket`, `getEventSalesSummary` na composição real; não adicionar regras de canal nas rotas.
- [ ] Rodar `npm run test:integration -- --run tests/integration/ticketing/privacy-and-metrics.test.ts` e os testes de consumo CF06/09/12 disponíveis em seus contratos reais. Confirmar em CF12 que a leitura combinada usa `getOwnedEventSalesSnapshot` e que organizador diferente recebe `null` sem dados do evento.

### Tarefa 9 — Gate de feature e entrega do commit

**Arquivos:** todos os caminhos F03 acima; `docs/features/F03-ticketing/spec.md`, `docs/features/F03-ticketing/plan.md`, `docs/features/F03-ticketing/contract.md` permanecem alinhados com implementação.

- [ ] Executar primeiro todos os comandos direcionados deste plano e resolver falhas sem reduzir a especificação.
- [ ] Executar `npm run gates` no worktree F03, com PostgreSQL teste limpo e worker/processos encerrados ao final.
- [ ] Executar o contrato F03 integral em modo padrão, coletar evidências, registrar SHA e somente então pedir avaliação por agente/contexto independente; não escrever veredito de aprovação próprio.
- [ ] Fazer commit somente dos arquivos autorizados da implementação F03 e evidências que pertençam ao escopo acordado; revisar status/branch para impedir inclusão de artefatos alheios. Nenhum passo presume merge.

## 4. Ordem de dependências e limites de conclusão

Tarefas 1–2 precedem a aplicação; compra e rollback precedem worker/cancelamento; os dois lados devem estar implementados antes de executar corridas. F04, F05 e F06 consomem os provedores F01/F02/F03 somente depois que suas APIs estiverem congeladas e integradas.

**Dois checkpoints separam prontidão do núcleo e aceitação integrada:**

1. **F03 pronta para consumo:** AC01–07 e CF02/CF03 passam com F01/F02 reais; os comportamentos próprios do núcleo e PostgreSQL têm evidência independente. CF06/CF09/CF12 permanecem explicitamente `BLOCKED` até F04/F05/F06 existirem. A avaliação pode aprovar F03 como provedora para iniciar a Wave 4, mas não pode declarar aceitação cross-feature nem conclusão global.
2. **F03 cross-feature aceita:** após F04/F05/F06 implementadas e integradas na Wave 4, executar novamente os itens CF06/CF09/CF12 deste contrato com consumidores e provedores reais. Somente então registrar esses CF como aprovados. A aprovação inicial de F03 não dispensa nem antecipa essa prova.

Assim, a Wave 4 pode começar após aprovação independente do primeiro checkpoint F03, evitando dependência circular. Cada contrato consumidor continua dono de seus critérios, e a conclusão geral segue o gate de merge e fluxo integrado do plano geral. Este documento não declara testes passados nem conclusão.