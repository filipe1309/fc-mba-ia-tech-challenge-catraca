# F06 — Operação do organizador: plano de implementação

> **Para agentes executores:** implementar tarefa a tarefa, respeitando o contrato desta feature e os serviços compartilhados de F01, F02 e F03. Os passos usam checkbox para acompanhamento; primeiro escreva cada teste, execute-o para confirmar falha e só então implemente a menor mudança necessária.

**Objetivo:** fornecer gestão de eventos segura por proprietário, edição/publicação/cancelamento, check-in conforme R10 e painel consistente conforme R12.
**Arquitetura:** páginas server-rendered Express/EJS no módulo de organizador. F01 identifica sessão e papel; F02 é fonte de eventos; F03 é fonte transacional de edição, publicação, cancelamento, check-in e métricas. Toda ação é autorizada no servidor e usa os locks/snapshots do núcleo.
**Stack:** TypeScript, Express, EJS, PostgreSQL, Vitest, Supertest e Playwright, conforme `docs/PRD.md`.

---

## 1. Arquivos de responsabilidade

Todos os caminhos abaixo são relativos à raiz do repositório. Os arquivos de produto e testes são alvos futuros deste plano, não arquivos criados neste conjunto documental.

| Caminho | Responsabilidade |
| --- | --- |
| `src/modules/organizer/organizer.routes.ts` | Rotas SSR e despacho de ações de gestão |
| `src/modules/organizer/organizer.service.ts` | Orquestração F01/F02/F03 sem duplicar regras transacionais |
| `src/modules/organizer/organizer.validation.ts` | Validação de entrada e erros de formulário |
| `src/views/organizer/events.ejs` | Lista filtrada de eventos próprios |
| `src/views/organizer/event-management.ejs` | Edição, estado, check-in e painel de um evento próprio |
| `tests/integration/organizer/access.test.ts` | Lista, URL direta, ações e ausência de vazamento por papel/proprietário |
| `tests/integration/organizer/editing.test.ts` | Validação R01/R03, lotação pendente e preço histórico |
| `tests/integration/organizer/check-in.test.ts` | Mensagens e precedência R10, incluindo casos combinados |
| `tests/integration/organizer/cancellation.test.ts` | Cancelamento, API/vitrine, efeitos de gateway tardio e irreversibilidade |
| `tests/integration/organizer/dashboard.test.ts` | Snapshot, canais, preço histórico, estorno e check-in |
| `tests/e2e/organizer/operations.spec.ts` | Fluxos observáveis na UI com contas e provedores reais |

Interfaces fornecidas pelo F01/F02/F03 são dependências; não alterar seus contratos ou arquivos de ownership para fazer F06 passar. Mudança necessária deve ser proposta ao responsável pela feature provedora e integrada antes da aceitação de F06.

## 2. Pré-condições e comandos de trabalho

- F01, F02 e F03 aprovadas e integradas na branch-base, incluindo `npm run up`, `npm run down` e `npm run gates` funcionais.
- PostgreSQL real para integração; seed idempotente com organizadores A/B e participante; ambiente de teste isolado com IDs/projeto Compose próprios.
- Perfil de gateway controlável por teste para reter e liberar respostas, sem alterar os atrasos do modo padrão.
- Comandos planejados pelo projeto:
  - Integração pontual: `npm exec vitest -- run tests/integration/organizer/access.test.ts`
  - Cada arquivo de integração: substituir o caminho pelo arquivo da tarefa correspondente, mantendo o mesmo comando.
  - E2E: `npm exec playwright -- test tests/e2e/organizer/operations.spec.ts`
  - Gates integrados: `npm run gates`
- Resultado esperado em cada passo de teste: primeiro executar contra a implementação ainda não feita e observar falha correspondente ao comportamento ausente; depois da mudança, obter código de saída zero e asserções aprovadas.
- Este plano não afirma que esses arquivos, scripts ou testes existem ou já foram executados. Se o bootstrap aprovado escolher uma sintaxe equivalente para Vitest/Playwright, registrar o comando equivalente sem enfraquecer os mesmos cenários.

## 3. Tarefas

### Tarefa 1 — Provar isolamento da lista e da URL direta (F06-AC01, CF10, CF11)

**Arquivos:**
- Criar `tests/integration/organizer/access.test.ts`
- Criar `src/modules/organizer/organizer.routes.ts`
- Criar `src/modules/organizer/organizer.service.ts`
- Criar `src/views/organizer/events.ejs`
- Criar `src/views/organizer/event-management.ejs`

- [ ] **Passo 1: escrever testes falhando de lista e leitura direta.** Criar evento A publicado, evento B publicado e evento B em rascunho por F02; autenticar A e B por F01. A lista de A deve conter somente seus eventos; lista de B somente os dois eventos de B. URL direta do evento de A retorna a página própria para A. Os eventos B, quando autenticados como A, respondem 404 genérico sem nome, valores, estado, ingressos ou métricas no status, cabeçalhos, corpo e HTML.
- [ ] **Passo 2: executar os testes novos e confirmar falha pela ausência de rotas/filtragem.** Executar `npm exec vitest -- run tests/integration/organizer/access.test.ts`; resultado esperado antes de implementar: falha por rota ou comportamento de autorização ausente, não por erro de ambiente.
- [ ] **Passo 3: escrever testes falhando para visitante e participante.** Visitante ao abrir `/organizer/events` ou URL de gestão deve ser enviado ao login sem dado de evento; participante autenticado recebe acesso negado genérico. Repetir inspeção do corpo para provar ausência de vazamento.
- [ ] **Passo 4: executar novamente e confirmar falha dos casos de papel.** Usar o mesmo comando Vitest; localizar asserções que faltaram, sem remover os casos.
- [ ] **Passo 5: implementar rotas e consultas server-side filtradas.** Extrair identidade da sessão, exigir papel organizador, buscar recurso com proprietário na mesma consulta e só então carregar dados da página. Renderizar a lista de eventos próprios e a página com o evento próprio.
- [ ] **Passo 6: executar a suíte de acesso.** Rodar `npm exec vitest -- run tests/integration/organizer/access.test.ts`; resultado esperado: todos os casos de leitura passam e conteúdo alheio não aparece.

### Tarefa 2 — Provar autorização em cada ação de gestão (F06-AC01, CF10)

**Arquivos:**
- Atualizar `tests/integration/organizer/access.test.ts`
- Atualizar `src/modules/organizer/organizer.routes.ts`
- Atualizar `src/modules/organizer/organizer.service.ts`
- Atualizar `src/views/organizer/event-management.ejs`

- [ ] **Passo 1: escrever casos falhando para cada ação com evento alheio.** Para A, enviar POST de editar, cancelar e check-in contra o evento publicado de B, POST de publicar contra o rascunho de B e consultar painel. Verificar que nenhum estado muda e nenhuma resposta inclui dados dos eventos. Repetir como visitante e participante. Usar código válido de ticket do evento publicado de B para a tentativa de check-in, garantindo que código/estado não sejam revelados.
- [ ] **Passo 2: confirmar falha antes da proteção.** Executar `npm exec vitest -- run tests/integration/organizer/access.test.ts`; confirmar cada ação tem caso executado e que a suíte detecta a ausência de autorização no servidor.
- [ ] **Passo 3: implementar autorização comum antes do despacho da ação.** Revalidar sessão, papel e propriedade em toda requisição, proteger POSTs contra CSRF usando o mecanismo de F01, não confiar em botões ocultos, e devolver respostas genéricas sem mutação para recurso não próprio.
- [ ] **Passo 4: executar os casos de todas as ações.** Rodar `npm exec vitest -- run tests/integration/organizer/access.test.ts`; resultado esperado: lista, página, painel e cada POST negados sem side effect ou dado de B.

### Tarefa 3 — Edição, lotação ocupada e preço congelado (F06-AC02, CF11, CF12)

**Arquivos:**
- Criar `tests/integration/organizer/editing.test.ts`
- Atualizar `src/modules/organizer/organizer.routes.ts`
- Atualizar `src/modules/organizer/organizer.service.ts`
- Criar `src/modules/organizer/organizer.validation.ts`
- Atualizar `src/views/organizer/event-management.ejs`

- [ ] **Passo 1: escrever casos falhando de validação.** Em evento próprio não cancelado, rejeitar início passado, lotação não inteira/menor que 1 e preço zero/negativo; comparar o evento antes/depois para garantir ausência de persistência parcial.
- [ ] **Passo 2: confirmar a falha.** Executar `npm exec vitest -- run tests/integration/organizer/editing.test.ts`; resultado esperado antes da implementação: validações/rota de edição ausentes.
- [ ] **Passo 3: escrever casos falhando de ocupação e preço histórico.** Criar por F03 um ticket interno confirmado e um ticket de parceiro pendente. Rejeitar lotação abaixo de 2; aceitar aumento. Registrar preço anterior, atualizar preço de R$ 100,00 para R$ 150,00, comprar pela vitrine e API após a edição e confirmar preço histórico por ticket. As vendas anteriores, inclusive pendente, mantêm R$ 100,00.
- [ ] **Passo 4: executar novamente e confirmar falha específica dos casos transacionais.** Rodar o mesmo comando Vitest e verificar que o teste passa pelos provedores reais, não por mocks locais.
- [ ] **Passo 5: implementar formulário e orquestração sem copiar regra de capacidade.** Validar campos para erro legível, delegar gravação ao serviço transacional de F03 e exibir erro de conflito sem alterações parciais. O preço fica no evento apenas para novas compras; não atualizar tickets já criados.
- [ ] **Passo 6: executar toda a suíte de edição.** Rodar `npm exec vitest -- run tests/integration/organizer/editing.test.ts`; resultado esperado: casos de data, lotação, pendentes, aumento e preço histórico aprovados.

### Tarefa 4 — Check-in e precedência exata de R10 (F06-AC03, CF12)

**Arquivos:**
- Criar `tests/integration/organizer/check-in.test.ts`
- Atualizar `src/modules/organizer/organizer.routes.ts`
- Atualizar `src/modules/organizer/organizer.service.ts`
- Atualizar `src/views/organizer/event-management.ejs`

- [ ] **Passo 1: escrever a tabela de casos falhando de R10.** Cobrir, em evento ativo, código inexistente, código de outro evento, pendente, confirmado não usado, confirmado usado e recusado, com as mensagens literais de R10.
- [ ] **Passo 2: confirmar falha e preservar os cinco resultados literais.** Executar `npm exec vitest -- run tests/integration/organizer/check-in.test.ts`; resultado esperado antes da implementação: endpoint/serviço ou mensagem não existe.
- [ ] **Passo 3: adicionar testes combinados de precedência.** Com evento cancelado, código inexistente/de outro evento deve retornar `Ingresso inválido para este evento`; código do evento cancelado retorna `Evento cancelado`, mesmo se ingresso está `refunded` ou tinha `checkedIn = true`. Para demonstrar a ordem entre status e uso, testar a decisão pura com `status != confirmed` e `checkedIn = true`, esperando `Ingresso não confirmado`; esse par sintético prova precedência, não representa uma transição permitida de produção. Para dados persistidos válidos, ingresso confirmado já usado retorna `Ingresso já utilizado`.
- [ ] **Passo 4: adicionar matriz completa e concorrência.** Verificar na decisão de política cada condição isoladamente e combinações das condições 1→2, 2→3, 3→4 e 4→5, mantendo como cenário de integração os estados válidos. Submeter simultaneamente duas vezes um código confirmado ainda não usado: exatamente uma resposta `Entrada liberada`, outra `Ingresso já utilizado`; flag histórica fica verdadeira uma única vez.
- [ ] **Passo 5: implementar delegação a F03 e apresentação literal.** Não reordenar condições na view; F03 valida e faz a transição sob lock do evento/ingresso. Manter o campo na página cancelada para tornar a resposta observável, sem permitir mutação quando cancelado.
- [ ] **Passo 6: executar a suíte completa de check-in.** Rodar `npm exec vitest -- run tests/integration/organizer/check-in.test.ts`; resultado esperado: mensagens e ordem exatas, inclusive concorrência.

### Tarefa 5 — Cancelamento irreversível e gateway tardio (F06-AC04, F06-AC06, CF12)

**Arquivos:**
- Criar `tests/integration/organizer/cancellation.test.ts`
- Atualizar `src/modules/organizer/organizer.routes.ts`
- Atualizar `src/modules/organizer/organizer.service.ts`
- Atualizar `src/views/organizer/event-management.ejs`

- [ ] **Passo 1: escrever teste falhando para estados antes/depois.** Com evento publicado, criar via F03 um ticket pendente cujo worker aguarda liberação controlada e um ticket confirmado com check-in feito. Cancelar pela ação de gestão e verificar evento `cancelled`, ticket pendente `cancelled`, confirmado `refunded`, marca de check-in histórica preservada e transação concluída em menos de 10 segundos.
- [ ] **Passo 2: executar e confirmar falha antes da operação de gestão.** Rodar `npm exec vitest -- run tests/integration/organizer/cancellation.test.ts`; resultado esperado antes da implementação: ação de cancelamento ou transições observadas estão ausentes.
- [ ] **Passo 3: escrever testes falhando de irreversibilidade e canais.** Após cancelar, verificar ausência na vitrine e `GET /api/partner/events`, compra da API com resposta `404 event_not_available`, e rejeição de edição/publicação; verificar que tentativa do participante não compra.
- [ ] **Passo 4: liberar resultado do gateway após cancelamento.** Deixar o worker/resultado externo retido até depois da transação de cancelamento, liberar aprovação e recusa tardias em casos separados e confirmar que os ingressos continuam `cancelled`/`refunded`, sem reabrir vaga nem alterar evento. Usar o worker e persistência reais com relógio/resposta controlados, não substituir `cancelEvent` por mock.
- [ ] **Passo 5: implementar confirmação da ação e delegação atômica.** Expor cancelamento somente para evento publicado próprio e delegar a F03; não implementar transições de tickets na camada web. Respostas posteriores continuam sob a proteção/idempotência de F03.
- [ ] **Passo 6: executar todos os cenários de cancelamento.** Rodar `npm exec vitest -- run tests/integration/organizer/cancellation.test.ts`; resultado esperado: estados, saídas dos canais, limite temporal, irreversibilidade e gateway tardio aprovados.

### Tarefa 6 — Painel consistente de ambos os canais (F06-AC05/06, CF12)

**Arquivos:**
- Criar `tests/integration/organizer/dashboard.test.ts`
- Atualizar `src/modules/organizer/organizer.routes.ts`
- Atualizar `src/modules/organizer/organizer.service.ts`
- Atualizar `src/views/organizer/event-management.ejs`

- [ ] **Passo 1: escrever teste falhando com fixture calculável.** Para evento ativo, preparar por F03: ticket de vitrine confirmado a R$ 100,00 com check-in, ticket da API confirmado após preço passar a R$ 150,00, ticket pendente de um dos canais e ticket recusado. Não criar ingresso estornado nesse evento ativo: estorno de ingresso é efeito do cancelamento do próprio evento. Comparar cada métrica com estados consultados por ticket.
- [ ] **Passo 2: executar e confirmar ausência do painel correto.** Rodar `npm exec vitest -- run tests/integration/organizer/dashboard.test.ts`; resultado esperado antes da implementação: métrica/consulta ausente ou divergente.
- [ ] **Passo 3: fixar esperados e testar um snapshot ativo.** Com capacidade 6, 2 confirmados, 1 pendente e 1 recusado, confirmar `Confirmados 2`, `Pendentes 1`, `Check-ins 1`, `Vagas disponíveis 3`, `Receita R$ 250,00`, `Estornados 0`. Alterações concorrentes não podem misturar valores de snapshots diferentes; F06 chama uma vez `getOwnedEventSalesSnapshot(organizerId, eventId)` para trazer evento e métricas no mesmo statement owner-scoped.
- [ ] **Passo 4: testar contagem de estornos, evento cancelado e história.** Em outro evento, cancelar um ticket confirmado já utilizado e um pendente. Painel do cancelado deve mostrar confirmados, pendentes, check-ins, vagas e receita zerados e `Estornados 1`; o ticket consultável conserva `checkedIn = true` embora esteja `refunded` e o pendente fica `cancelled`.
- [ ] **Passo 5: implementar carregamento de snapshot e apresentação.** Chamar `getOwnedEventSalesSnapshot(organizerId, eventId)` uma vez para obter evento e agregação consistente de F03, filtrando propriedade no mesmo statement; incluir tickets de ambos os canais; usar centavos e formatação em reais; no cancelado forçar a projeção operacional de zeros sem apagar dados históricos.
- [ ] **Passo 6: executar a suíte do painel.** Rodar `npm exec vitest -- run tests/integration/organizer/dashboard.test.ts`; resultado esperado: seis métricas exatas, preço por compra, ambos os canais, estorno e histórico.

### Tarefa 7 — Fluxos de interface e aceitação cross-feature (F06-AC01–06, CF10–12)

**Arquivos:**
- Criar `tests/e2e/organizer/operations.spec.ts`
- Atualizar os arquivos `src/views/organizer/events.ejs` e `src/views/organizer/event-management.ejs` se os testes identificarem defeitos visuais/semânticos funcionais

- [ ] **Passo 1: escrever E2E de A e B.** Com provedores e banco reais, A abre gestão do evento próprio; B não vê evento na lista e URL copiada de A não apresenta dados; repetir URL como participante e visitante. Verificar edição, publicação, cancelamento, check-in e painel por ações visíveis e tentativas HTTP diretas.
- [ ] **Passo 2: confirmar falha na interface.** Executar `npm exec playwright -- test tests/e2e/organizer/operations.spec.ts`; resultado esperado antes da UI completa: localizar rota, conteúdo ou proteção ausente sem mascarar falha de inicialização.
- [ ] **Passo 3: adicionar fluxo de canais e operações.** Criar evento próprio via F02, publicar, gerar vendas pela vitrine e API por F03, editar preço/capacidade, check-in, cancelar e validar dados da página contra tickets e API de parceiro.
- [ ] **Passo 4: adicionar verificações de cancelado.** Na mesma execução, confirmar campos de check-in retornam mensagens R10, painel zerado conforme R12 com estornos contados e histórico `checkedIn` preservado na consulta do ticket.
- [ ] **Passo 5: executar E2E e gates.** Rodar `npm exec playwright -- test tests/e2e/organizer/operations.spec.ts` e `npm run gates`; resultado esperado: E2E e gates passam no ambiente integrado de F01/F02/F03. O teste de dashboard verifica que F06 chama uma vez o método owner-scoped e que capacidade corresponde à ocupação e vagas do mesmo retorno.

## 4. Mapeamento de cobertura

| Requisito | Tarefas | Testes/observações verificáveis |
| --- | --- | --- |
| F06-AC01 | 1, 2, 7 | Listas, URLs diretas e painel/mutações para A, B, participante e visitante; inspeção sem vazamento |
| F06-AC02 | 3, 7 | Data/preço/capacidade inválidos, ocupação pendente, aumento e preço congelado |
| F06-AC03 | 4, 7 | Cinco mensagens R10, todos os pares de precedência e submissão concorrente |
| F06-AC04 | 5, 7 | Estados, prazo, saída dos canais, ações posteriores e respostas tardias |
| F06-AC05 | 6, 7 | Agregação em snapshot; vendas internas/externas; preço histórico; check-in incluso em confirmados |
| F06-AC06 | 5, 6, 7 | Zeros do painel cancelado, estornados reais e marca de check-in mantida |
| CF10 | 1, 2, 7 | F01 real + F06: lista, URL, painel, edição, publicação, cancelamento e check-in sem acesso cruzado |
| CF11 | 1, 3, 7 | F02 real + F06: dados do evento próprio, validação R01 e estado rascunho/publicado |
| CF12 | 3, 4, 5, 6, 7 | F03 real + canais vitrine/API: ocupação, preço, estados, check-in, cancelamento e métricas |

## 5. Critérios de conclusão da feature

- Todos os itens do `contract.md` aprovados por avaliador com contexto separado do implementador; qualquer reprovação gera correção e um relatório novo, não edição do relatório anterior.
- CF10, CF11 e CF12 exercitados com F01/F02/F03 reais; stubs unitários não contam como aprovação cross-feature.
- `npm run gates` passa na branch integrada; relatórios citam SHA efetivamente avaliado, ferramenta/modelo reais e evidência observável.
- Este plano descreve trabalho futuro e comandos a executar; não declara que a implementação, os arquivos de teste ou os comandos já passaram.
