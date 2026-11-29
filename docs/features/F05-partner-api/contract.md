# F05 — API de parceiros: contrato de avaliação

**Feature:** F05 — API de parceiros

**Base de comportamento:** [DESAFIO.md](../../../DESAFIO.md), contrato fixo; [PRD.md](../../PRD.md), F05-AC01..06 e CF07/08/09.

**Avaliação:** executar cada item contra a aplicação e PostgreSQL reais. Os testes de concorrência não podem substituir a camada F03 por mocks. Não declarar itens aprovados sem registrar saída HTTP, consulta observável ou evidência de banco no relatório da avaliação.

## 1. Pré-requisitos e isolamento

1. Checkout da revisão candidata F05 e dependências/seed configuradas pelo harness; consultar README/AGENTS.md do produto para o comando de ambiente vigente. O contrato não presume credenciais ou chave além da chave demonstrativa documentada pelo projeto.
2. PostgreSQL real iniciado pelo Compose de teste ou ambiente isolado de avaliação; migrations e seed aplicadas. Reservar banco/namespace/identificador de execução exclusivo e limpar fixtures próprias ao final sem remover dados da seed.
3. Disponibilizar organizadores A e B reais, participante real, chave de parceiro válida `K_VALID` e valor inválido `K_INVALID`. Valores são inputs de fixture, nunca literals que devam ser impressos em evidência. Associar A/B a eventos diferentes para verificar escopo global da chave.
4. Usar clientes HTTP que mostrem status, headers relevantes e corpo integral. Para casos concorrentes, guardar todas as respostas e resultado de contagem no PostgreSQL. Mascarar a chave em logs.
5. A criação/publicação/cancelamento de evento usa F02 real; compra, transições, disponibilidade e leitura de ingressos usam F03 real. Preparar tickets internos pela vitrine/serviço real antes da consulta externa. Não mockar auth F01, eventos F02, PostgreSQL, reserva, worker ou cancelamento nos critérios cross-feature.
6. Usar datas futuras para eventos novos, salvo item explicitamente relativo à listagem sem filtro temporal. Quando necessário, avançar para depois do prazo do gateway configurado pelo cenário e consultar o estado novamente.

## 2. Oráculos do contrato

- URL base: `/api/partner`; cabeçalho de autenticação `X-Api-Key`.
- Respostas são JSON. Em sucesso, o esquema não contém campos além dos enumerados. Erros são exatamente um campo `error` e o status listado.
- Chave ausente/vazia/incorreta: `401 {"error":"unauthorized"}`.
- Compra: validação do corpo `422 {"error":"invalid_request"}`; evento inexistente/draft/cancelado `404 {"error":"event_not_available"}`; evento ativo sem vaga `409 {"error":"sold_out"}`; compra reservada `202 {"ticketId":"<id gerado>","code":"<código gerado>","status":"pending"}` com somente esses campos.
- Ticket inválido ou inexistente: `404 {"error":"ticket_not_found"}`. Ticket existente retorna exatamente `ticketId`, `code`, `eventId`, `status`, `checkedIn`.
- Listagem: array de `{id,name,startsAt,priceCents,availableSeats}`. Somente publicado/não cancelado, mas evento esgotado continua presente com vagas zero. Sem parâmetro/filtro de data; ordenada por início ascendente e `id` ascendente.
- Estados de ingresso válidos: `pending`, `confirmed`, `declined`, `cancelled`, `refunded`; `checkedIn` é booleano independente.
- Campos, corpos, mensagens e statuses não variam conforme canal de origem. E-mail do comprador não é exposto nem usado para associação a participante.

## 3. Tabelas completas das rotas

### 3.1 Listagem de eventos

| Item | Contrato |
| --- | --- |
| Requisição | `GET /api/partner/events` |
| Cabeçalho obrigatório | `X-Api-Key: <chave demonstrativa válida>` |
| Corpo da requisição | Nenhum. |
| 200 | Array JSON (ou `[]` se não houver eventos elegíveis). Cada evento tem exatamente `id`, `name`, `startsAt`, `priceCents`, `availableSeats`; exemplo: `[ {"id":"evt_8f2k","name":"Jazz no Porão","startsAt":"2026-12-05T21:00:00Z","priceCents":10000,"availableSeats":0} ]`. `startsAt` é UTC ISO 8601 (`Z`); ordena por instante ascendente e `id` ascendente. Inclui evento publicado esgotado com zero; exclui draft/cancelado; sem filtro por data. |
| 401 | `{"error":"unauthorized"}` para chave ausente, vazia ou inválida. |

### 3.2 Compra unitária

| Item | Contrato |
| --- | --- |
| Requisição | `POST /api/partner/events/{eventId}/purchases` |
| Cabeçalhos obrigatórios | `X-Api-Key: <chave demonstrativa válida>` e `Content-Type: application/json`. |
| Payload | `{"buyerEmail":"ana@example.com","cardNumber":"4000000000000001"}`; ambos strings, e-mail válido, cartão com exatamente 16 dígitos decimais; somente esses campos e `Content-Type: application/json` são aceitos. |
| 202 | `{"ticketId":"tkt_51xq","code":"K7Q2M9XA","status":"pending"}`; exatamente esses três campos, após commit da reserva real F03 e sem esperar gateway. |
| 401 | `{"error":"unauthorized"}` para chave ausente, vazia ou inválida; auth ocorre antes do parsing, inclusive para JSON malformado. |
| 422 | `{"error":"invalid_request"}` para JSON malformado, campo obrigatório ausente, tipo inválido, e-mail inválido ou cartão diferente de 16 dígitos. |
| 404 | `{"error":"event_not_available"}` para ID inexistente, evento em rascunho ou cancelado, desde que o corpo seja válido. |
| 409 | `{"error":"sold_out"}` para evento publicado/não cancelado sem vaga no ponto serializado da reserva. |
| Precedência | Depois de autenticar: validar body/parse (422) → consultar disponibilidade do evento (404) → reservar capacidade (409) → sucesso (202). |

### 3.3 Consulta de ingresso

| Item | Contrato |
| --- | --- |
| Requisição | `GET /api/partner/tickets/{ticketId}` |
| Cabeçalho obrigatório | `X-Api-Key: <chave demonstrativa válida>` |
| Corpo da requisição | Nenhum. |
| 200 | Exatamente `{"ticketId":"tkt_51xq","code":"K7Q2M9XA","eventId":"evt_8f2k","status":"confirmed","checkedIn":false}`. Consulta qualquer canal e reflete status atual; não expõe e-mail ou participante. |
| 401 | `{"error":"unauthorized"}` para chave ausente, vazia ou inválida. |
| 404 | `{"error":"ticket_not_found"}` para ID inexistente ou malformado, sem distinção na resposta. |

## 4. Matriz de cenários verificáveis

### Autenticação, parsing e CF07

| ID | Preparação e ação | Resultado obrigatório |
| --- | --- | --- |
| C-01 | Sem `X-Api-Key`, chamar `GET /api/partner/events`. | `401`, corpo exato `{"error":"unauthorized"}`. |
| C-02 | Sem chave, chamar `POST /api/partner/events/{eventId}/purchases` com corpo válido. | Mesmo 401; nenhum ingresso/job/vaga alterada. |
| C-03 | Sem chave, chamar a rota POST com bytes que não formam JSON. | Mesmo 401; não responder 400, 413 ou erro de parser; nenhuma escrita. |
| C-04 | Sem chave, chamar `GET /api/partner/tickets/{ticketId}` para ID existente. | Mesmo 401; nenhum dado de ticket é revelado. |
| C-05 | Repetir C-01 a C-04 com `X-Api-Key` presente mas vazio e depois com `K_INVALID`. | Em cada rota/variante, mesmo 401 e corpo exato. |
| C-06 | Com `K_VALID`, chamar listagem, compra válida em evento com vaga e consulta de ticket existente. | Rotas autenticadas processam normalmente; cada resultado corresponde ao respectivo item de contrato. |
| C-07 | Enviar `Content-Type: application/json`, chave errada e corpo truncado/inválido no POST. | 401 ocorre antes do parsing; nenhuma resposta de sintaxe e nenhuma escrita. |
| C-08 | Para todas as falhas de auth, conferir no log de teste que não há valor da chave nem corpo/cartão e que nenhuma identidade de comprador é revelada. | Evidência sem segredo; códigos/status permanecem genéricos. |

### Integração F02, listagem e CF08

| ID | Preparação e ação | Resultado obrigatório |
| --- | --- | --- |
| C-09 | Com F02 real, criar evento A em `draft`; chamar `GET /api/partner/events` com K_VALID. | HTTP 200; evento draft ausente. |
| C-10 | Publicar A por F02 e repetir GET. | HTTP 200; evento aparece com `id`, `name`, `startsAt`, `priceCents` e `availableSeats`; valores refletem o evento F02 e capacidade real F03. |
| C-11 | Criar evento B com outro organizador e publicá-lo por F02. Listar com a mesma chave válida. | B também aparece: a chave é global para eventos publicados de todos os organizadores, não por parceiro/organizador. |
| C-12 | Consumir todas as vagas de evento publicado por compras reais e listar outra vez. | Evento permanece no array com `availableSeats: 0`; não é filtrado por esgotamento. |
| C-13 | Cancelar um evento publicado por F03/F02 e listar novamente. | Evento cancelado não aparece. Evento em rascunho também não aparece; evento inexistente não gera elemento. |
| C-14 | Com relógio de teste compartilhado, criar e publicar via F02 real um evento que começa logo após o instante de teste; avançar esse relógio além do início sem alterar o evento nem o banco e listar sem query params. | Evento segue na listagem; API não impõe filtro por data. Cada elemento da listagem tem exatamente os cinco campos acordados. |
| C-15 | Com evento com pending e confirmed reais, conferir `availableSeats` após cada criação/transição. | Vaga diminui por pending e confirmed; declined não ocupa vaga; cálculo corresponde à ocupação F03. |

### Payload, ordem de erro e CF07/CF08

| ID | Preparação e ação | Resultado obrigatório |
| --- | --- | --- |
| C-16 | Com K_VALID e evento ativo com vaga, enviar `{ "buyerEmail":"ana@example.com", "cardNumber":"4000000000000003" }`. | `202`; JSON contém somente `ticketId`, `code`, `status`; status é `pending`; a compra retorna sem esperar gateway. Ticket e job existem no PostgreSQL após o commit. |
| C-17 | Com K_VALID, para evento de cada estado draft, cancelado e ID inexistente, enviar payload válido. | Cada caso `404 {"error":"event_not_available"}`; não cria ticket/job nem ocupa vaga. |
| C-18 | Criar evento publicado lotado e enviar payload válido. | `409 {"error":"sold_out"}`; sem ticket/job adicional. |
| C-19 | Autenticado, repetir os payloads abaixo em evento válido e, quando indicado, já lotado: campo `buyerEmail` ausente; `cardNumber` ausente; e-mail malformado; cartão com 15 dígitos; cartão com 17 dígitos; cartão com letra; valores não-string; corpo vazio; JSON truncado; campo adicional; `Content-Type` ausente ou diferente de `application/json`. | Cada caso `422 {"error":"invalid_request"}`; sem ticket/job, chamada ao gateway ou consumo de vaga. JSON malformado também resulta 422 após auth. |
| C-20 | Combinar body inválido com ID de evento inexistente, draft e cancelado. | Todos retornam 422, comprovando que corpo é validado antes da disponibilidade. |
| C-21 | Combinar body inválido com evento publicado esgotado. | Retorna 422, não 409. |
| C-22 | Combinar body válido com ID inexistente, draft e cancelado, incluindo evento cancelado e cheio antes do cancelamento. | Retorna 404 em todos, não 409. |
| C-23 | Combinar body válido com evento publicado e esgotado. | Retorna 409, depois de auth, parse/validação e disponibilidade. |
| C-24 | Repetir compra bem-sucedida e inspecionar corpo JSON. | `202`; campos extras como `buyerEmail`, `eventId`, `paymentUrl` ou `message` não aparecem; `status` começa `pending`. |
| C-25 | Com evento ativo, enviar cartão inválido e imediatamente listar vagas/consultar ocupação no banco. | Ocupação e disponibilidade permanecem exatamente iguais antes/depois; nenhuma compra pendente foi criada. |

### Consulta de ticket, ambos canais e CF09

| ID | Preparação e ação | Resultado obrigatório |
| --- | --- | --- |
| C-26 | Consultar ID de ticket externo recém-criado, ainda pending. | 200 com exatamente `ticketId`, `code`, `eventId`, `status`, `checkedIn`; IDs/código correspondem ao POST; `status: pending`, `checkedIn: false`. |
| C-27 | Criar ticket por compra interna real da vitrine com participante autenticado; consultar seu ID pela API com K_VALID. | 200 com a mesma projeção dos cinco campos; comprova que consulta não se restringe a canal externo. |
| C-28 | Consultar ID válido em formato geral porém inexistente e também ID malformado. | Ambos `404 {"error":"ticket_not_found"}` com corpo idêntico; não vazar distinção. |
| C-29 | Consultar ticket externo comprado com e-mail igual ao de um participante existente. | API não retorna e-mail/identidade; “Meus ingressos” do participante não ganha esse ticket por coincidência de e-mail. |
| C-30 | Após gateway F03 aprovar ticket externo, consultar o mesmo ID. | Status atual `confirmed`; demais campos estáveis; consulta reflete PostgreSQL real. |
| C-31 | Após gateway F03 recusar ticket externo, consultar e listar evento. | Status `declined`; vaga liberada e `availableSeats` incrementado em uma unidade, respeitando outras ocupações. |
| C-32 | Marcar ticket confirmado de qualquer canal como utilizado pelo check-in real e consultar pela API. | `checkedIn: true`; `status` continua `confirmed`. |

### Cancelamento e ciclo do núcleo F03 / CF09

| ID | Preparação e ação | Resultado obrigatório |
| --- | --- | --- |
| C-33 | Em evento publicado, criar ticket externo pendente com cartão final `0003` e confirmar outro ticket com cartão final `0001`; cancelar evento pelo fluxo real F03. Consultar ambos. | Pendência fica `cancelled`; confirmado fica `refunded`; consulta externa encontra ambos e conserva campos/código. |
| C-34 | Após cancelamento, consultar listagem e tentar nova compra com corpo válido. | Evento some da listagem e compra retorna `404 event_not_available`; não criar ticket/job. |
| C-35 | Deixar job de gateway do cartão final `0003` pendente, cancelar evento antes do vencimento, aguardar a resposta/processamento tardio e consultar ticket. | Estado continua `cancelled`; worker tardio não ressuscita nem altera o ticket. |
| C-36 | Conferir vaga de evento ativo com tickets pending/confirmed e declined; depois cancelar o evento. | Disponibilidade ativa reflete pending+confirmed; evento cancelado tem zero vagas e não fica listável. |
| C-37 | Comprar por API e conferir a mesma contagem por painel/consulta de F03; comprar pela interface interna e conferir listagem/disponibilidade da API. | Ambos canais compartilham tabela, capacidade e ciclo de estado, sem contadores paralelos. |
| C-38 | Fazer compras válidas em evento dos organizadores A e B com a mesma chave K_VALID. | Ambas funcionam após publicação; a chave não é limitada ao organizador ou a um parceiro individual. |

### Concorrência obrigatória em PostgreSQL real / CF09

| ID | Preparação e ação | Resultado obrigatório |
| --- | --- | --- |
| C-39 | **Rodada 1:** criar por F02 um evento novo, publicado, lotação 5 e nenhum ticket ocupado; configurar perfil explícito de teste para manter jobs sem liquidação até o fim da rajada (worker pausado ou relógio controlado), sem substituir `purchaseTicket`, F05, F02 ou PostgreSQL por mocks; enviar 30 POSTs simultâneos reais com e-mails distintos. | Exatamente 5 respostas 202 e 25 respostas 409; zero 500/outros status. No PostgreSQL real, exatamente cinco tickets pending ocupam o evento após o lote; nenhum excede lotação. O perfil é exclusivo da suíte de teste e não altera timings do modo padrão. |
| C-40 | **Rodada 2:** evento novo distinto, mesmo estado e lotação 5; repetir as 30 requisições no mesmo perfil controlado, sem reusar estado da primeira rodada. | Novamente exatamente cinco 202, 25 409 e zero 500/outros; ocupação persistida exatamente cinco. |
| C-41 | Nas duas rodadas, confirmar cabeçalho válido em cada request, rota F05 real, evento F02 real, transação/reserva F03 real e conexão PostgreSQL; consultar estado após todas as respostas. | Evidência mostra que nenhuma camada relevante foi mockada e que eventos são independentes; não basta contar códigos HTTP de cliente simulado. |
| C-42 | Repetir a execução completa dos testes concorrentes em processo isolado, sem compartilhar DB mutável com outros avaliadores. Em avaliação separada, executar os timings reais do gateway padrão conforme contrato F03. | As duas rodadas permanecem reproduzíveis; nenhum resultado depende de uma única execução de sorte ou de alteração de sleeps para passar. Os timings reais são avaliados no perfil padrão, nunca substituídos pelo perfil de concorrência. |

## 5. Cobertura dos critérios F05 e cross-feature

| Requisito | Itens do contrato | Evidência mínima |
| --- | --- | --- |
| F05-AC01 | C-01 a C-08 | Matriz 3 rotas × chave ausente/vazia/inválida; POST malformado sem chave; corpo de resposta e ausência de dados/logs sensíveis. |
| F05-AC02 | C-16 a C-25 | HTTP + payloads de erro e sucesso; prova das precedências 422→404→409 após autenticação e ausência de side effects inválidos. |
| F05-AC03 | C-26 a C-32 | Consultas por API de tickets externos e internos, estados e ID malformado/inexistente. |
| F05-AC04 | C-09 a C-15, C-34, C-36 | Listagem integrada com F02/F03: publicação, rascunho, cancelamento, esgotado=0, sem filtro de data e disponibilidade. |
| F05-AC05 | C-16 a C-18, C-30 a C-38 | Estados reais pelo worker, liberação, ambos canais, cancelamento e resposta tardia. |
| F05-AC06 | C-39 a C-42 | Duas rodadas de 30 concorrentes, cada uma com evento novo de lotação 5 e PostgreSQL real; saída HTTP e ocupação persistida. |
| CF07 (F01→F05) | C-01 a C-08 | Autenticador/configuração reais F01 e precedência sobre parser real em todas as rotas. |
| CF08 (F02→F05) | C-09 a C-14, C-17, C-20, C-22 | Eventos criados/publicados/cancelados em F02 real; API reflete transições e estados. |
| CF09 (F03→F05) | C-15 a C-18, C-23 a C-42 | Reserva, jobs, tickets, consultas, capacidade, gateway/cancelamento e concorrência F03 reais. |

## 6. Itens explicitamente não assumidos

- A API não associa comprador externo a participante por e-mail.
- A chave não é uma credencial por parceiro nem restringe eventos por organizador.
- Não existe filtro por data; item C-14 verifica a ausência dessa regra.
- Ordem da listagem, política de propriedades extras e mensagem para `Content-Type` inválido não são critérios fixos do brief; não reprovar por uma opção coerente até que a integração da equipe a registre.
- Não afirmar que testes existem, que comandos passaram ou que F05 foi aprovado neste documento. O avaliador registra data, commit avaliado, ferramenta/modelo, veredito e evidência em relatório independente separado.
