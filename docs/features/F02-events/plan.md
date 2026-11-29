# F02 — Criação e publicação de eventos Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Entregar criação, publicação e consulta de eventos com validação R01, visibilidade R02 e propriedade protegida R04/R13, consumíveis por F03/F04/F05/F06.

**Architecture:** O módulo `src/modules/events/` é o dono do modelo, validação, criação, publicação e consultas de evento. A identidade vem de F01; repositório PostgreSQL persiste `organizerId`; F03 recebe acesso transacional à mesma linha para reserva/edição/cancelamento, e os demais consumidores leem projeções sem duplicar estado. As rotas SSR protegem cada leitura e mutação.

**Tech Stack:** TypeScript, Express, EJS, PostgreSQL (`pg`), Zod, Vitest, Supertest e Playwright; dependências/testes executados no ambiente Docker do projeto.

---

## Arquivos e ownership

- Criar `src/modules/events/events.types.ts`: tipos `EventRecord`, `PublicEvent`, `CreateEventInput`, `EventActor`, IDs e estados conforme `spec.md`.
- Criar `src/modules/events/events.schema.ts`: parse de campos, datas com offset, dinheiro/capacidade e erros de domínio.
- Criar `src/modules/events/events.repository.ts`: consultas próprias/públicas, `findByIdForUpdate` e gravação transacional.
- Criar `src/modules/events/events.service.ts`: `createDraft()` e `publish()`; nunca aceita proprietário do cliente.
- Criar `src/modules/events/events.routes.ts`: rotas SSR e autorização em todos os acessos.
- Criar `src/modules/events/events.views.ts` e `src/views/organizer/events/`: renderização de lista, formulário, gestão e erros.
- Criar `src/modules/events/index.ts`: exportar os tipos, consultas e comandos públicos do módulo.
- Criar `tests/unit/events/create-event.test.ts` e `tests/unit/events/publish-event.test.ts`.
- Criar `tests/integration/events/event-lifecycle.test.ts` e `tests/integration/events/event-ownership.test.ts`.
- Criar `tests/e2e/events/organizer-events.spec.ts`.
- Modificar apenas pontos de registro/composição previstos em `src/app.ts`, `src/modules/events/index.ts` ou migrations; F01 controla sessões/middleware comuns e migrações compartilhadas têm dono único. Qualquer ajuste fora dos arquivos F02 exige coordenação e continua fora do escopo de edição deste plano.

## Comandos de teste previstos

Os comandos abaixo são intenção executável após F01 fornecer scripts e container de teste; no baseline documental nenhum desses alvos está implementado. Não registrar resultado de teste antes da implementação.

- Unitários: `npm run test -- --run tests/unit/events/create-event.test.ts tests/unit/events/publish-event.test.ts`
- Integração: `npm run test -- --run tests/integration/events/event-lifecycle.test.ts tests/integration/events/event-ownership.test.ts`
- E2E: `npm run test:e2e -- tests/e2e/events/organizer-events.spec.ts`
- Gate completo do projeto após integração: `npm run gates`
- Ambiente: iniciar via `npm run up`; executar testes dentro do serviço/container de testes do Compose, com banco isolado; encerrar com `npm run down`.

## Task 1: Validar entrada e criar rascunho

**Arquivos:**
- Criar: `src/modules/events/events.types.ts`
- Criar: `src/modules/events/events.schema.ts`
- Criar: `src/modules/events/events.service.ts`
- Testar: `tests/unit/events/create-event.test.ts`

- [ ] **Step 1: Escrever testes unitários de criação antes do serviço**

  Cobrir criação válida, trim de nome/local, data futura com offset, lotação 1, preço positivo em centavos e proprietário derivado de `EventActor`. Cobrir em casos separados nome/local vazio, data ausente ou sem offset, início no passado/no instante atual, capacidade fracionária/zero, preço zero/negativo e mais de duas casas em reais; cada erro deve ser o código da spec e não deve retornar evento.

- [ ] **Step 2: Rodar os testes e confirmar falha inicial**

  Executar `npm run test -- --run tests/unit/events/create-event.test.ts`. Resultado esperado na primeira implementação: falha porque parser/serviço F02 ainda não existe; salvar a saída no registro de trabalho, não em relatório de avaliação.

- [ ] **Step 3: Implementar parser e criação em memória mínima**

  Definir exatamente `EventRecord`, `EventActor` e `CreateEventInput`; validar cada campo em `events.schema.ts`; comparar `startsAt` com relógio injetável/UTC; converter reais para inteiro `priceCents` sem arredondamento. `createDraft(actor,input)` define `organizerId = actor.id`, `status = 'draft'` e datas de auditoria no servidor. Não exportar forma que receba proprietário do payload.

- [ ] **Step 4: Rodar novamente os testes unitários**

  Executar `npm run test -- --run tests/unit/events/create-event.test.ts`. Resultado esperado: todos os casos da criação e validação aprovados; nenhuma persistência/rota é presumida por este teste unitário.

## Task 2: Persistir evento e aplicar isolamento de proprietário

**Arquivos:**
- Criar: `src/db/migrations/002_events.sql`, após a migration-base `src/db/migrations/001_foundation.sql` de F01
- Criar: `src/modules/events/events.repository.ts`
- Modificar: `src/modules/events/events.service.ts`
- Testar: `tests/integration/events/event-ownership.test.ts`

- [ ] **Step 1: Escrever testes de integração contra PostgreSQL real**

  Com sessões F01 reais para `organizador-a@catraca.local` e `organizador-b@catraca.local`, criar evento como A e verificar no banco que `organizerId` é o ID autenticado de A, mesmo que o corpo tente enviar ID de B. Verificar lista de A contém o evento, lista de B não contém e `findOwnedBy(B,eventId)` retorna `null`. Testar também `GET /organizer/events/{eventId}` e `POST /organizer/events/{eventId}/publish` como B sem dados/alteração, e como participante/visitante sem acesso.

- [ ] **Step 2: Rodar o teste para provar que a proteção ainda falha**

  Executar `npm run test -- --run tests/integration/events/event-ownership.test.ts`. Resultado esperado antes da proteção: falha nos casos de propriedade/rota que ainda não existem; o teste deve usar banco PostgreSQL de teste, não mock de identidade.

- [ ] **Step 3: Implementar persistência e consultas com ownership**

  Persistir campos da spec, chaves primária/estrangeira e preço/capacidade como inteiros; gravar `organizerId` apenas a partir de `actor.id`. Implementar `findById`, `findOwnedBy`, `listOwnedBy`, `findPublicById` e `listPublished`; listas públicas filtram `status = 'published'`, listas privadas filtram `organizerId = actor.id`. A consulta de proprietário deve combinar ID e proprietário no banco e retornar `null` indistinguível de inexistente.

- [ ] **Step 4: Proteger leitura e mutação no servidor**

  Registrar middleware F01 de sessão/papel; para cada URL de gestão, carregar por `findOwnedBy(actor.id,eventId)` antes de renderizar ou mutar. Não confiar em link oculto ou ID não adivinhável. Visitante é redirecionado para login, participante recebe `403`, dono diferente recebe `404` sem nome, métricas, códigos ou ingressos. Formulários POST verificam CSRF.

- [ ] **Step 5: Rodar testes de integração de ownership**

  Executar `npm run test -- --run tests/integration/events/event-ownership.test.ts`. Resultado esperado: identidade de A persistida, isolamento de lista e URL direta, publicações indevidas sem efeito, nenhuma resposta contendo dado de A para B/participante/visitante.

## Task 3: Publicar e ligar leituras dos consumidores

**Arquivos:**
- Criar: `src/modules/events/events.routes.ts`
- Criar: `src/modules/events/index.ts`
- Criar: `src/modules/events/events.views.ts`
- Criar: `src/views/organizer/events/`
- Modificar: `src/app.ts` para montar as rotas do módulo
- Modificar: `src/modules/events/events.service.ts` e `events.repository.ts`
- Testar: `tests/unit/events/publish-event.test.ts`
- Testar: `tests/integration/events/event-lifecycle.test.ts`
- Testar: `tests/e2e/events/organizer-events.spec.ts`

- [ ] **Step 1: Escrever testes da transição e das projeções públicas**

  Cobrir `draft → published`, publicação idempotente, evento inexistente/alheio com retorno neutro, bloqueio de `cancelled` e filtragem de rascunho/cancelado em `listPublished()`/`findPublicById()`. Criar cenário com evento A rascunho, verificar F04/F05 não o recebem; publicar o mesmo ID e verificar a projeção pública conter `id`, `name`, `startsAt`, `venue` e `priceCents`.

- [ ] **Step 2: Confirmar falha dos testes de ciclo de vida antes da implementação**

  Executar `npm run test -- --run tests/unit/events/publish-event.test.ts tests/integration/events/event-lifecycle.test.ts`. Resultado esperado antes da feature: métodos/rotas de publicação e projeções não disponíveis.

- [ ] **Step 3: Implementar comandos de publicação e leituras exatas**

  `publish(actor,eventId)` só publica evento próprio em `draft`, atualiza `updatedAt` e não modifica capacidade/preço/dono. Repetir em `published` retorna estado sem efeito lateral; `cancelled` não volta. Consultas públicas só expõem `PublicEvent` para publicados não cancelados. Expor ao F03 `findByIdForUpdate(PoolClient,eventId)` e `saveInTransaction(PoolClient,event)` sem criar uma segunda camada de disponibilidade.

- [ ] **Step 4: Implementar rotas e telas de F02**

  Expor `GET /organizer/events`, `GET /organizer/events/new`, `POST /organizer/events`, `GET /organizer/events/{eventId}`, `POST /organizer/events/{eventId}/publish` e leitura pública `GET /events`, conforme a spec. O formulário aceita `price` em reais e o serviço persiste centavos. Mostrar estado `Rascunho`/`Publicado`, campos e URL de gestão própria. Esconder controles indisponíveis por estado, mantendo toda a autorização no servidor.

- [ ] **Step 5: Passar integração e testes de navegador**

  Executar `npm run test -- --run tests/unit/events/publish-event.test.ts tests/integration/events/event-lifecycle.test.ts` e depois `npm run test:e2e -- tests/e2e/events/organizer-events.spec.ts`. Resultado esperado: rascunho não aparece; publicação do proprietário torna o evento visível após recarga; campos inválidos não persistem; usuário alheio não vê dados nem altera estado.

## Task 4: Provar CF01 e preparar integração de consumidores

**Arquivos:**
- Modificar: `tests/integration/events/event-ownership.test.ts`
- Modificar: `tests/integration/events/event-lifecycle.test.ts`
- Modificar: `tests/e2e/events/organizer-events.spec.ts`

- [ ] **Step 1: Acrescentar cenário CF01 com identidade F01 real**

  Criar evento e publicar pela sessão real de A; abrir a URL direta como B, participante e visitante; tentar a ação POST de publicação de cada um. Comparar resposta e banco antes/depois. A deve manter acesso aos próprios dados; os demais não recebem dado algum nem mudam o estado. Verificar também que forjar `organizerId` no form de criação não muda proprietário.

- [ ] **Step 2: Acrescentar cenário de handoff para F03/F04/F05/F06**

  Conferir a projeção de leitura e os métodos exportados contra a seção 5 da `spec.md`. Rascunho não passa em `findPublicById`/`listPublished`; publicação do mesmo ID passa. Confirmar que F02 não retorna `availableSeats`, não inicia compra e não fornece mutação de capacidade/preço/cancelamento.

- [ ] **Step 3: Executar todos os alvos F02 e gates de integração**

  Executar `npm run test -- --run tests/unit/events tests/integration/events` e `npm run test:e2e -- tests/e2e/events/organizer-events.spec.ts`; após merge das dependências, executar `npm run gates`. Resultado esperado: testes da feature passam no ambiente integrado e nenhum teste é omitido por mock do provedor F01.

- [ ] **Step 4: Registrar a evidência sem declarar avaliação independente**

  Anotar SHA de implementação, comandos e saídas para entrega ao avaliador novo. O implementador não cria relatório de aprovação nem declara os critérios avaliados; relatório só é criado por avaliador de contexto separado, contra `contract.md`.
