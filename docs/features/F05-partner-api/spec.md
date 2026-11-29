# F05 — API de parceiros: especificação

**Feature:** F05 — API de parceiros

**Critérios do PRD:** F05-AC01 a F05-AC06

**Dependências reais:** F01 (autenticação e configuração), F02 (eventos e publicação), F03 (compras, ingressos, capacidade, gateway e cancelamento)

**Fonte normativa:** [DESAFIO.md](../../../DESAFIO.md), contrato fixo da API de parceiros; [PRD.md](../../PRD.md), seção 5.1.

## 1. Objetivo e limites

Expor a listagem de eventos à venda, a criação assíncrona de uma compra unitária e a consulta de qualquer ingresso por meio do contrato HTTP fixo. A API autentica um parceiro com `X-Api-Key`, delega a reserva e as transições ao núcleo transacional de F03 e não cria uma trilha de venda ou regras de capacidade paralelas.

F05 não implementa cadastro de parceiros, gestão de eventos, autenticação de participante, gateway, worker, reserva, cancelamento ou check-in. A chave demonstrativa tem escopo global: permite acesso a **todos os eventos publicados e não cancelados, independentemente do organizador**; não há chave, autorização ou isolamento por parceiro no MVP. Uma compra pela API guarda a origem externa e o e-mail informado, mas **não associa o comprador a um participante por coincidência de e-mail**.

## 2. Interfaces e dependências

| Provedor | Interface consumida por F05 | Regra de integração |
| --- | --- | --- |
| F01 | Validador/configuração da chave demonstrativa e middleware comum de autenticação | Chave ausente, vazia ou inválida encerra a requisição com 401 antes de decodificar ou validar o corpo. A autenticação é a mesma nas três rotas. |
| F02 | Consulta de eventos por ID e listagem de eventos publicados, incluindo estado, início, nome e preço vigente | Não filtrar por data. Evento em rascunho, inexistente ou cancelado não é comprável. A listagem não inclui rascunhos nem cancelados. |
| F03 | Consulta de disponibilidade; operação compartilhada de compra unitária; busca de ingresso por ID; projeção de status/check-in | Usar PostgreSQL real e os serviços/repositórios de F03. Não duplicar contagem, locks, transação, criação de job, liquidação ou regras de cancelamento. Compras internas e externas compartilham a mesma capacidade e a mesma projeção do ingresso. |

A adaptação HTTP transforma respostas de domínio de F02/F03 nos status e corpos definidos nesta especificação. Erros de validação do corpo são avaliados antes de consultar estado/capacidade do evento; não são convertidos em exceções HTTP genéricas.

## 3. Regras transversais

1. Todas as rotas abaixo exigem `X-Api-Key`. Nomes de cabeçalho HTTP não diferenciam maiúsculas de minúsculas; o valor da chave é comparado como valor configurado, sem espaços adicionais. Ausência, valor vazio ou valor incorreto produz `401` e `{"error":"unauthorized"}`.
2. A autenticação ocorre antes de qualquer parser/validador do corpo. Portanto, uma requisição não autenticada com JSON malformado continua recebendo 401, nunca erro de parsing ou 422. A implementação não pode depender de um parser global que consuma/rejeite o corpo antes do middleware de autenticação.
3. Respostas são JSON em UTF-8. Os corpos de erro abaixo contêm somente o campo `error`; respostas de sucesso não adicionam campos privados, mensagens de debug ou dados do comprador.
4. IDs são strings opacas; sua gramática interna não é exposta como formato de negócio. ID de ticket malformado e ID inexistente têm o mesmo resultado externo: `404 ticket_not_found`.
5. A API não oferece parâmetro de data, janela temporal, disponibilidade mínima ou filtro de eventos. Eventos publicados no passado permanecem listados enquanto não cancelados; a seleção segue somente o estado publicado/não cancelado definido pelo brief.
6. `availableSeats = max(capacity - pending - confirmed, 0)` para evento ativo. Recusados não ocupam vaga; cancelados têm zero vagas. O estado e as contagens vêm de F02/F03 e do PostgreSQL, não de cache independente da API.
7. Um ingresso externo não aparece em “Meus ingressos” de participante por igualdade de e-mail. A rota de consulta omite e-mail e identidade do comprador.

## 4. Contrato HTTP

### 4.1 GET /api/partner/events

**Cabeçalhos de requisição:** `X-Api-Key: <chave demonstrativa válida>`. Sem autenticação recebe a resposta 401 comum.

**Corpo de requisição:** nenhum.

**Resposta 200 — array JSON, inclusive quando vazio:** somente eventos publicados e não cancelados, incluindo eventos esgotados. Cada elemento contém exatamente os campos abaixo:

```json
[
  {
    "id": "evt_8f2k",
    "name": "Jazz no Porão",
    "startsAt": "2026-12-05T21:00:00-03:00",
    "priceCents": 10000,
    "availableSeats": 2
  }
]
```

`startsAt` preserva o instante e offset da data/hora do evento em ISO 8601; `priceCents` é inteiro em centavos; `availableSeats` é inteiro não negativo. Não há filtro por data. O evento publicado sem vagas aparece com `availableSeats: 0`, em vez de ser omitido.

**Resposta 401:** `{"error":"unauthorized"}` para chave ausente, vazia ou inválida. Não há 404 para evento nesta rota: estados não publicáveis simplesmente não fazem parte do array.

### 4.2 POST /api/partner/events/{eventId}/purchases

**Cabeçalhos:**

- `X-Api-Key: <chave demonstrativa válida>`
- `Content-Type: application/json`

**Payload aceito:** ambos os campos são obrigatórios e string:

```json
{ "buyerEmail": "ana@example.com", "cardNumber": "4000000000000001" }
```

`buyerEmail` precisa ser um endereço de e-mail válido. `cardNumber` precisa conter exatamente 16 dígitos decimais. Campos ausentes, tipos diferentes, e-mail inválido, cartão curto/long ou não numérico, JSON vazio ou JSON malformado são inválidos. Validar o corpo não cria ingresso/job, não reserva vaga e não chama o gateway. A política para propriedades adicionais não faz parte do contrato fixo; veja “Questões de interface em aberto”.

**Ordem obrigatória após a autenticação:**

1. Fazer parse do JSON e validar payload. Parse ou validação inválida → `422`.
2. Consultar o evento. ID inexistente, rascunho ou cancelado → `404`.
3. Solicitar a reserva ao núcleo F03, que serializa capacidade no PostgreSQL. Sem vaga → `409`.
4. Em sucesso, persistir a compra e o job pendente por F03 e responder sem aguardar o gateway → `202`.

Assim, corpo inválido prevalece sobre evento inexistente/indisponível e sobre esgotamento; evento indisponível prevalece sobre esgotamento. A autenticação prevalece sobre todos esses casos, inclusive parse JSON inválido.

| HTTP | Corpo exato | Condição |
| --- | --- | --- |
| 202 | `{"ticketId":"tkt_51xq","code":"K7Q2M9XA","status":"pending"}` | Reserva confirmada pelo núcleo F03; somente esses três campos. |
| 401 | `{"error":"unauthorized"}` | Chave ausente, vazia ou inválida, independentemente do corpo. |
| 422 | `{"error":"invalid_request"}` | JSON inválido ou campos obrigatórios ausentes/inválidos após autenticação. |
| 404 | `{"error":"event_not_available"}` | Evento inexistente, em rascunho ou cancelado, após corpo válido. |
| 409 | `{"error":"sold_out"}` | Evento disponível, mas sem vaga no ponto serializado da reserva. |

Não retornar `202` antes do commit da reserva. Não aguardar confirmação/recusa do pagamento. O status inicial é sempre `pending`. O e-mail do payload é dado da venda externa, não uma instrução de login, associação ou recuperação de conta.

### 4.3 GET /api/partner/tickets/{ticketId}

**Cabeçalho:** `X-Api-Key: <chave demonstrativa válida>`. Corpo de requisição ausente.

**Resposta 200 — mesma projeção para ingresso interno ou externo:**

```json
{ "ticketId": "tkt_51xq", "code": "K7Q2M9XA", "eventId": "evt_8f2k", "status": "confirmed", "checkedIn": false }
```

Os campos são exatamente `ticketId`, `code`, `eventId`, `status` e `checkedIn`. `status` é um de `pending`, `confirmed`, `declined`, `cancelled`, `refunded`; `checkedIn` é booleano independente do status. Resposta reflete o estado atual do PostgreSQL, inclusive mudanças do gateway, check-in ou cancelamento. A consulta inclui qualquer canal de venda e não revela e-mail, participante, cartão ou parceiro.

| HTTP | Corpo exato | Condição |
| --- | --- | --- |
| 200 | Objeto de cinco campos acima | ID existente de ticket, de qualquer canal. |
| 401 | `{"error":"unauthorized"}` | Chave ausente, vazia ou inválida. |
| 404 | `{"error":"ticket_not_found"}` | ID inexistente ou malformado. |

## 5. Critérios de aceite e rastreabilidade

| Critério | Decisão desta spec | Critério de contrato |
| --- | --- | --- |
| F05-AC01 | Três rotas, campos fixos, erros comuns e autenticação anterior ao parse/validação, inclusive com JSON malformado. | C-01 a C-08, C-16, C-26 |
| F05-AC02 | Ordem `422` → `404` → `409` depois de autenticar; sucesso `202` com os três campos e estado `pending`. | C-16 a C-25 |
| F05-AC03 (R09) | Consulta de ticket aceita qualquer canal e uniformiza ID inválido/inexistente em `404 ticket_not_found`. | C-26 a C-32 |
| F05-AC04 (R02, R05, R07) | Listagem de publicados não cancelados, inclusive esgotados em zero; sem filtro de data; disponibilidade inclui pendentes e confirmados. | C-09 a C-15, C-34, C-36 |
| F05-AC05 (R06, R08, R11) | Compra chama F03; pendência ocupa vaga; gateway atualiza estado; recusa libera; cancelamento transforma tickets e impede mutação tardia. | C-16 a C-18, C-30 a C-38 |
| F05-AC06 | Duas rajadas independentes de 30 compras em PostgreSQL real provam o limite sem mocks do núcleo. | C-39 a C-42 |

### Critérios cross-feature obrigatórios

| CF | Cobertura por integração real | Evidência do contrato |
| --- | --- | --- |
| CF07 (F01 → F05) | Usar a chave e configuração reais de F01 nas três rotas; ausência/inválida ganha de JSON malformado. | C-01 a C-08 |
| CF08 (F02 → F05) | Criar/publicar/consultar eventos reais de F02; rascunho não é listado nem comprável, publicar altera listagem, inexistente não é comprável. | C-09 a C-14, C-17, C-20, C-22 |
| CF09 (F03 → F05) | Fazer reservas, liquidações, recusa, consulta, cancelamento e concorrência usando F03/PostgreSQL reais; ingressos dos dois canais compartilham capacidade/projeção. | C-15 a C-18, C-23 a C-42 |

## 6. Privacidade e observabilidade

Não registrar cabeçalho `X-Api-Key`, chave em mensagens de erro, corpo de cartão ou número integral do cartão. Se houver diagnóstico de validação, registrar somente nomes de campos/categoria, sem valores. A resposta não reflete o e-mail do comprador. Logs podem registrar rota, status HTTP, duração e IDs internos não secretos, respeitando a política comum do projeto.

## 7. Questões de interface em aberto

1. A listagem não define ordenação; contrato não permite que o avaliador dependa de uma ordem específica. A ordem será definida pelo provedor F02 quando a integração for fechada.
2. O brief fornece um exemplo de `startsAt` com offset, mas não fixa a política de fuso. A resposta deve representar o instante real em ISO 8601 com offset; a escolha global de fuso continua sendo do produto.
3. O brief não fixa o tratamento de propriedades JSON adicionais nem o erro para `Content-Type` ausente/incorreto. Só são normativos os campos exigidos e os status/corpos explicitados acima; decidir a política na integração e mantê-la consistente.
4. O estado de pagamentos e o atraso são definidos pelo gateway F03; não há endpoint para aguardar pagamento nem prazo adicional de atualização nesta API.
