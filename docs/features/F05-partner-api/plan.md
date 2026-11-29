# F05 — API de parceiros: plano de implementação

**Objetivo:** expor as três rotas fixas de parceiros como adaptadores HTTP finos sobre autenticação F01, eventos F02 e núcleo transacional F03, preservando exatamente respostas, prioridade dos erros, capacidade e estados compartilhados.

**Arquitetura:** separar autenticação/parsing, validação do payload e handlers por rota em `src/modules/partner/`; ligar a composição em `src/app.ts`. Consultas e mutações de negócio chamam serviços existentes de eventos/ticketing; não criar tabela, contador ou worker exclusivo da API. Usar testes HTTP/integração contra PostgreSQL real antes da implementação de cada comportamento.

**Tecnologias:** TypeScript, Express, PostgreSQL, Vitest e Supertest, conforme stack e harness previstos no PRD. Os caminhos abaixo são os arquivos exatos a criar/modificar para F05; mudanças em `src/app.ts` ficam limitadas ao registro do router.

## 1. Ownership de arquivos

### Código de F05

| Ação | Caminho | Responsabilidade |
| --- | --- | --- |
| Criar | `src/modules/partner/partner-auth.middleware.ts` | Validar `X-Api-Key` via provedor real F01 antes do parser do corpo da rota. |
| Criar | `src/modules/partner/partner.schemas.ts` | Validar corpo de compra e normalizar falhas em `invalid_request`. |
| Criar | `src/modules/partner/partner.router.ts` | Declarar os três caminhos e ordenar middleware de autenticação/parsing/handler. |
| Criar | `src/modules/partner/partner-events.controller.ts` | Serializar listagem de eventos públicos, preço e disponibilidade. |
| Criar | `src/modules/partner/partner-purchases.controller.ts` | Adaptar validação, compra compartilhada F03 e erros HTTP ordenados. |
| Criar | `src/modules/partner/partner-tickets.controller.ts` | Projetar ticket por ID para os cinco campos externos. |
| Criar | `src/modules/partner/partner.service.ts` | Compor consultas F02 e operações/projeções F03 sem repetir regras de domínio. |
| Modificar | `src/app.ts` | Registrar router uma única vez e garantir que parser global não anteceda auth nas rotas de parceiro. |

F05 não altera migrations, seed, modelos/repos/provedores de F01/F02/F03, configurações de gateway nem layout da vitrine. Caso as interfaces reais não correspondam às chamadas necessárias, abrir decisão de integração e ajustar primeiro a interface sob ownership do provedor; não criar substituto local.

### Testes de F05

| Caminho | Responsabilidade |
| --- | --- |
| `tests/contract/partner/events-list.contract.test.ts` | Campos e status da listagem, filtros por estado, evento esgotado e ausência de filtro temporal. |
| `tests/contract/partner/purchase.contract.test.ts` | Payload, status e corpos exatos da compra, ordem de validação e autenticação. |
| `tests/contract/partner/ticket-lookup.contract.test.ts` | Projeção exata e consulta de ticket de ambos canais; ID inválido/inexistente. |
| `tests/integration/partner/auth-before-body.test.ts` | Autenticação real F01 antes de parse/validação em todas as rotas e com JSON malformado. |
| `tests/integration/partner/real-events.test.ts` | Eventos/estados reais F02 para CF08. |
| `tests/integration/partner/real-ticketing.test.ts` | Compra, disponibilidade e ciclo real F03 para CF09. |
| `tests/integration/partner/ticket-channels.test.ts` | Consulta externa e interna; ausência de associação por e-mail. |
| `tests/integration/partner/cancellation.test.ts` | Estados antes/depois do cancelamento e resposta tardia do gateway. |
| `tests/concurrency/partner-purchases.test.ts` | Duas rodadas de 30 requisições simultâneas por HTTP com PostgreSQL real. |
| `tests/fixtures/partner-api.fixtures.ts` | Fixtures isoladas de usuários/chave/eventos/tickets reais e limpeza não destrutiva. |

## 2. Execução teste-primeiro

Executar em ambiente com dependências do projeto instaladas e PostgreSQL real iniciado pelo harness. As chamadas abaixo são os comandos exatos de cada ciclo: escrever somente os testes da etapa, executar e observar falha por comportamento ainda ausente; depois implementar o mínimo, repetir o mesmo comando e só então avançar. `npm exec vitest -- run` seleciona os caminhos explicitamente; não usar mocks de F01/F02/F03 nos testes cross-feature. O plano não afirma que esses testes ou scripts já existam ou estejam passando.

### Etapa 1 — autenticação antes do corpo (F05-AC01, CF07)

1. Escrever em `tests/integration/partner/auth-before-body.test.ts` testes por rota para header ausente, vazio e chave incorreta; para POST, enviar JSON malformado em cada caso e verificar 401, sem resposta de parser.
2. Executar primeiro: `npm exec vitest -- run tests/integration/partner/auth-before-body.test.ts`.
3. Implementar middleware em `src/modules/partner/partner-auth.middleware.ts`; em cada rota POST, ordenar explicitamente autenticação F01 → `express.json()` → schema → controller. Não registrar `express.json()` global antes do router de parceiros. Montar o router antes do parser global em `src/app.ts`, ou excluir explicitamente os caminhos de parceiro do parser global.
4. Reexecutar o mesmo comando; então estender o arquivo de contrato de compra e executar `npm exec vitest -- run tests/contract/partner/purchase.contract.test.ts` para confirmar o mapeamento de 401/422.

### Etapa 2 — formato da listagem e publicação (F05-AC04, CF08)

1. Escrever `tests/contract/partner/events-list.contract.test.ts` para array/campos exatos, JSON vazio, evento draft ausente, publicado visível, cancelado ausente, esgotado presente com zero vagas e evento passado ainda visível.
2. Executar primeiro: `npm exec vitest -- run tests/contract/partner/events-list.contract.test.ts`.
3. Escrever integração contra F02 real em `tests/integration/partner/real-events.test.ts`: criar draft por F02, provar ausência, publicar pelo fluxo real e provar presença/valores, cancelar e provar ausência.
4. Executar: `npm exec vitest -- run tests/integration/partner/real-events.test.ts`.
5. Implementar `src/modules/partner/partner-events.controller.ts` e a consulta fina em `src/modules/partner/partner.service.ts`; serializar `startsAt`, `priceCents`, `availableSeats`, não adicionar filtro de data e não filtrar esgotados.
6. Executar: `npm exec vitest -- run tests/contract/partner/events-list.contract.test.ts tests/integration/partner/real-events.test.ts`.

### Etapa 3 — validação e ordem de compra (F05-AC02, CF07/CF08)

1. Escrever `tests/contract/partner/purchase.contract.test.ts` para cada campo ausente, tipo inválido, e-mail malformado, cartão inválido, JSON vazio/malformado, sucesso e corpos/status exatos.
2. Cobrir precedência com combinações: chave inválida + JSON malformado → 401; corpo inválido + eventId ausente → 422; corpo válido + inexistente/draft/cancelado → 404; corpo inválido + evento lotado → 422; corpo válido + evento lotado → 409.
3. Executar primeiro: `npm exec vitest -- run tests/contract/partner/purchase.contract.test.ts`.
4. Implementar `src/modules/partner/partner.schemas.ts` e `src/modules/partner/partner-purchases.controller.ts`, sem parser anterior a auth e sem delegar a F03 até corpo válido e evento disponível.
5. Executar novamente: `npm exec vitest -- run tests/contract/partner/purchase.contract.test.ts`.

### Etapa 4 — delegação a F03 e ticket dos dois canais (F05-AC03/05, CF09)

1. Escrever `tests/integration/partner/real-ticketing.test.ts`: compra válida retorna rapidamente 202 com exatamente `ticketId`, `code`, `status`; ingresso é pending; reserva usa capacidade comum; chave errada e validações não criam ingresso/job.
2. Escrever `tests/integration/partner/ticket-channels.test.ts`: criar ticket via vitrine/F03 e consultar pela API; criar via API e consultar pela API; conferir os cinco campos, status atual e que e-mail coincidente não associa ingresso externo ao participante.
3. Escrever `tests/contract/partner/ticket-lookup.contract.test.ts` incluindo ID malformado e desconhecido, ambos 404 idênticos.
4. Executar primeiro: `npm exec vitest -- run tests/integration/partner/real-ticketing.test.ts tests/integration/partner/ticket-channels.test.ts tests/contract/partner/ticket-lookup.contract.test.ts`.
5. Implementar `src/modules/partner/partner-tickets.controller.ts` e composição em `src/modules/partner/partner.service.ts` com as operações/projeções reais F03; mapear ID inválido/inexistente ao mesmo erro e não expor e-mail/participante.
6. Executar novamente: `npm exec vitest -- run tests/integration/partner/real-ticketing.test.ts tests/integration/partner/ticket-channels.test.ts tests/contract/partner/ticket-lookup.contract.test.ts`.

### Etapa 5 — liquidação, recusa e cancelamento (F05-AC05, CF09)

1. Ampliar `tests/integration/partner/real-ticketing.test.ts` para confirmar atualização por gateway aprovado, recusa e vaga liberada; testar consulta após cada transição usando as operações reais F03.
2. Escrever `tests/integration/partner/cancellation.test.ts`: reservar por API e confirmar outro ticket, cancelar o evento pela operação real de F03, consultar `cancelled`/`refunded`, verificar remoção da listagem e compra nova 404; deixar job atrasado completar e provar que os estados não mudam.
3. Executar primeiro: `npm exec vitest -- run tests/integration/partner/real-ticketing.test.ts tests/integration/partner/cancellation.test.ts`.
4. Corrigir apenas o adaptador de F05 se houver erro de mapeamento; defeito de estado/transação retorna ao owner de F03 com reprodução, sem duplicar lógica em F05.
5. Executar novamente: `npm exec vitest -- run tests/integration/partner/real-ticketing.test.ts tests/integration/partner/cancellation.test.ts`.

### Etapa 6 — capacidade concorrente no PostgreSQL real (F05-AC06, CF09)

1. Escrever `tests/concurrency/partner-purchases.test.ts` com duas rodadas sequenciais, cada uma criando evento novo publicado com lotação 5, disparando 30 POSTs simultâneos pela aplicação HTTP real e cartão final `0003` (aprovação simulada em 30–40 segundos). Cada rajada deve concluir antes de 30 segundos, sem mock do gateway, e conferir cinco 202, 25 409, zero 500 e exatamente cinco pendentes+confirmados no PostgreSQL após o lote.
2. Executar primeiro: `npm exec vitest -- run tests/concurrency/partner-purchases.test.ts`.
3. Verificar no diagnóstico se as requisições passam pela rota de F05, autenticação F01, evento publicado F02 e reserva F03; remover mock de camada compartilhada caso exista. A preparação do evento pode usar serviço real de F02, sem bypass da operação de compra.
4. Se houver excesso de aceites, corrigir/integrar o protocolo sob ownership de F03; F05 apenas transmite os resultados de domínio para 202/409.
5. Reexecutar: `npm exec vitest -- run tests/concurrency/partner-purchases.test.ts`.

### Etapa 7 — composição e regressão

1. Registrar o router em `src/app.ts`, verificando que rotas comuns e parser de corpo não capturem a API antes da autenticação por rota.
2. Executar toda a suíte F05: `npm exec vitest -- run tests/contract/partner tests/integration/partner tests/concurrency/partner-purchases.test.ts`.
3. Executar o gate geral disponível no harness: `npm run gates`.
4. Fazer avaliação independente contra todos os itens C-01 a C-42 do contrato; corrigir falhas e solicitar nova avaliação com relatório novo, sem alegar aprovação antes de evidência.

## 3. Feito quando

- Cada F05-AC01..06 tem teste/evidência correspondente e cada CF07/08/09 é exercitado com F01/F02/F03 reais.
- Contrato HTTP, priorização de erros, status e campos estão exatos; não há conteúdo privado na resposta/log.
- As duas rodadas de concorrência usam PostgreSQL real e validam resultado HTTP e ocupação persistida.
- Testes F05 e `npm run gates` foram executados pelo implementador com resultados registrados; avaliador independente ainda decide o veredito de contrato.
- Nenhuma implementação de evento, ticketing, autenticação, cancelamento ou gateway foi duplicada em F05.
