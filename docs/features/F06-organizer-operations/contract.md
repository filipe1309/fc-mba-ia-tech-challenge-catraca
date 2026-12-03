# F06 — Operação do organizador: contrato de avaliação

**Escopo avaliado:** F06-AC01–06 e dependências cross-feature CF10–12.
**Estado:** contrato normativo de avaliação da candidata F06; há implementação e testes automatizados parciais, mas este documento não afirma aprovação independente nem conclusão dos itens descritos.
**Fontes:** `DESAFIO.md` (R01–R13), `docs/PRD.md` (F06 e CF10–12), `spec.md` e `plan.md` desta pasta.

## 1. Acordo entre implementador e avaliador

O avaliador verifica comportamento observável contra este contrato, sem presumir que código ou relatório de implementação está correto. Para CF10, CF11 e CF12, executar F06 integrado aos provedores reais F01, F02 e F03. Stubs podem ser usados em testes unitários, mas não provam critérios cross-feature. O avaliador não modifica código nem relatórios anteriores; reprovação exige correção e novo relatório imutável.

Cada evidência deve identificar comando/ação, ambiente, resposta ou estado observado e resultado esperado. Relatório posterior registra data UTC, commit avaliado, ferramenta/modelo efetivamente usados e veredito por item. Não preencher metadados com valores inventados.

## 2. Pré-condições e ambiente

1. Checkout limpo de uma branch integrada que contém F01/F02/F03 e F06; a avaliação final ocorre no commit exato indicado pelo relatório.
2. Docker, Git e Node.js LTS disponíveis conforme harness. `npm run up` inicia ambiente, migrações e seed; `npm run down` encerra serviços. `npm run gates` é o comando final de gates. Esses comandos pertencem ao harness do projeto; este documento não afirma que já existem ou foram executados.
3. Banco PostgreSQL real e gateway simulado padrão disponíveis. Para testes temporizados, resposta rápida segue 2–5 segundos e lenta 30–40 segundos. Nos testes de concorrência de check-in e resposta tardia, usar controle de relógio/resposta suportado pelo ambiente de testes, mantendo os mesmos serviços e transições de F03.
4. Executar os casos de integração com fixtures identificáveis e banco isolado. O avaliador registra a saída integral relevante de Vitest/Playwright, HTTP/HTML e consultas de estado. Limpar a fixture ao final sem alterar registros usados por outras features.
5. A seed deve fornecer organizador A, organizador B e participante. Visitante é sessão anônima. Usar uma sessão por papel e não reutilizar cookies entre identidades.
6. Criar os eventos e ingressos abaixo por operações reais de F02/F03 e canais reais de venda. Os estados são controlados aguardando/resolvendo o gateway simulado ou pelo mecanismo de teste de F03; não atualizar diretamente status no banco para provar uma transição de negócio.

## 3. Fixture funcional requerida

Usar identificadores exclusivos por execução; valores e relações abaixo são determinísticos. A fixture inclui explicitamente todos os papéis, canais e estados solicitados.

| Identificador lógico | Dono/participante | Dados e canal | Estado inicial relevante |
| --- | --- | --- | --- |
| Evento A | Organizador A | Evento `F06-Acesso-A`, data futura, lotação 8, R$ 100,00 | Publicado |
| Evento B | Organizador B | Evento `F06-Acesso-B`, data futura, lotação 4, R$ 20,00 | Publicado |
| Rascunho B | Organizador B | Evento `F06-Rascunho-B`, data futura, lotação 3, R$ 30,00 | `draft`, para tentativa cruzada de publicação |
| Evento de edição | Organizador A | Evento `F06-Edicao`, data futura, lotação 6, R$ 100,00 | Publicado |
| Evento de R10 | Organizador A | Evento `F06-Checkin`, data futura, lotação 8, R$ 100,00 | Publicado |
| Evento de cancelamento | Organizador A | Evento `F06-Cancelamento`, data futura, lotação 6, R$ 100,00 | Publicado |
| Participante P | Conta criada por F01 | Compra autenticada na vitrine | Sem ingresso prévio, salvo venda interna registrada abaixo |
| Ticket interno confirmado | Participante P | Ingresso comprado na vitrine do Evento de R10 por R$ 100,00 | `confirmed`, `checkedIn=false` inicialmente; depois usado em casos dedicados |
| Ticket interno usado | Participante P | Ingresso comprado na vitrine do Evento de cancelamento por R$ 100,00 | `confirmed`, `checkedIn=true` antes do cancelamento |
| Ticket externo pendente | Comprador `f06-pending@example.com` | Ingresso comprado em `POST /api/partner/events/{eventId}/purchases` | `pending`, gateway ainda retido |
| Ticket externo confirmado | Comprador `f06-confirmed@example.com` | Ingresso comprado via API de parceiro a R$ 150,00 após edição de preço | `confirmed`, `checkedIn=false` |
| Ticket de outro evento | Comprador `f06-other-event@example.com` | Ingresso confirmado para Evento B, código conhecido pelo avaliador | `confirmed` |
| Ticket recusado | Comprador `f06-declined@example.com` | Ingresso de teste para Evento de R10; final de cartão recusado | `declined` |
| Ticket estornado | Comprador `f06-refunded@example.com` | Ingresso confirmado via API, depois cancelamento do evento de fixture | `refunded`; conservar `checkedIn` original |

Para verificar as métricas, usar um evento de painel ativo separado, organizado por A, capacidade 6 e preço inicialmente R$ 100,00. Criar compra interna confirmada por R$ 100,00 com check-in, mudar preço para R$ 150,00 pelo fluxo de edição, criar compra externa confirmada por R$ 150,00, uma pendente e uma recusada. Não criar ingresso estornado nesse evento ativo: estorno é produzido pelo cancelamento do próprio evento. Em outro evento, cancelar ingressos confirmados e pendentes por F03 para verificar estornos e o painel cancelado. A ocupação ativa de referência é dois confirmados + um pendente; a receita ativa é R$ 250,00. Consultar cada ticket pela projeção real da API de tickets do F05 ou serviço público de leitura de F03, sem deduzir estado somente do painel.

Os ingressos de estados diferentes podem estar em eventos de fixtures distintos para preservar as regras normais do domínio; produzir os estados esperados sem mutação direta de banco. O relatório deve registrar os IDs/ticketIds/códigos efetivamente criados, canal, evento, preço congelado e status observado.

## 4. Itens verificáveis

### CT-F06-01 — Propriedade e ausência de vazamento (F06-AC01, CF10, CF11)

1. Autenticar como A e abrir a lista de eventos. Esperado: Evento A aparece; Evento B não aparece e não há nome, preço, estado, contagem, ticket ou métrica de B em HTML, JSON embutido, cabeçalho ou mensagem.
2. Abrir URL própria de A. Esperado: dados corretos de A são apresentados.
3. Copiar URL de gestão de A; abrir como B. Esperado: resposta genérica 404 sem quaisquer dados de A; tentativa não altera estado.
4. Repetir URL como participante P e como visitante. Esperado: login/acesso negado genérico sem dados de A. Confirmar também que lista de organizador não revela evento para esses papéis.
5. Como B, tentar acessar diretamente e operar seu próprio evento. Esperado: B recebe dados apenas de B, provando que a autorização não é um bloqueio geral.
6. Como A, tentar cada ação abaixo contra URL/ID de B; usar o rascunho de B especificamente para publicação. Comparar registro antes/depois e inspecionar cada resposta. Esperado em todas: negação genérica sem alteração nem dado de B:
   - carregar página/painel;
   - editar nome, data, local, lotação e preço;
   - publicar o Rascunho B;
   - cancelar;
   - submeter check-in com código válido do Evento B.
7. Como participante e visitante, repetir POST de edição, publicação, cancelamento e check-in de Evento A. Esperado: sem mutação e sem conteúdo de evento/ticket.

**Evidência:** resultado de integração/e2e para lista e cada GET/POST, conteúdo filtrado das respostas e comparação dos estados anterior/posterior. A URL conter o ID não é, isoladamente, falha.

### CT-F06-02 — URL própria, estado de publicação e dados R01 (F06-AC01/02, CF11)

1. Criar Evento A por F02 com início futuro, lotação inteira positiva e preço positivo. Como A, abrir sua URL de gestão. Esperado: nome, data, local, lotação, preço e estado correspondem ao provedor.
2. Como A, tentar editar para início passado, lotação 0, lotação fracionária e preço zero/negativo. Esperado: rejeição de cada entrada, erro observável e nenhum campo parcialmente gravado.
3. Criar evento em rascunho por F02. Esperado: página própria exibe rascunho e ação de publicação. Publicar pela gestão de F06; recarregar e verificar estado publicado no F02, vitrine e listagem de API. CF11 exercita a mudança pelo provedor real.
4. Como outro organizador, confirmar que URL do rascunho/publicado de A não expõe o estado ou os atributos.

**Evidência:** formulário/HTTP, recarga e estado consultado no serviço real de F02 e canais públicos.

### CT-F06-03 — Edição, ocupação pendente e preço histórico (F06-AC02, CF12)

1. No Evento de edição, criar pela vitrine um ingresso `confirmed` a R$ 100,00 e por API um ingresso `pending` a R$ 100,00, ambos usando F03 real. Consultar status antes da tentativa.
2. Tentar reduzir lotação para 1. Esperado: rejeição porque duas vagas estão ocupadas; capacidade, preço e campos restantes permanecem iguais. O ingresso pendente conta mesmo antes da resposta do gateway.
3. Aumentar lotação para 8 e preço para R$ 150,00. Esperado: edição aceita.
4. Consultar os dois tickets antigos. Esperado: cada `pricePaidCents` segue em 10000. Comprar um ingresso novo por cada canal após a alteração e aguardar confirmação. Esperado: cada novo ticket guarda 15000. A Receita subsequente deve somar o preço de cada ticket confirmado, não multiplicar quantidade pelo preço atual.
5. Tentar editar evento cancelado (CT-F06-05). Esperado: rejeição sem mudança.

**Evidência:** dados de evento antes/depois, ocupação real pendente+confirmada e preço histórico consultado em cada ticket.

### CT-F06-04 — Todas as mensagens e precedência R10 (F06-AC03, CF12)

Executar no Evento de R10, registrando exatamente o texto visível e o resultado de `checkedIn`:

| Caso | Preparação | Esperado |
| --- | --- | --- |
| Código inexistente | Submeter `ZZZZZZZZ` | `Ingresso inválido para este evento` |
| Ticket de outro evento | Submeter código conhecido de Evento B | `Ingresso inválido para este evento` |
| Evento cancelado + código inexistente | Cancelar evento e submeter `ZZZZZZZZ` | `Ingresso inválido para este evento` (precedência da regra 1) |
| Evento cancelado + código válido do evento | Submeter código associado ao evento já cancelado | `Evento cancelado` |
| Pendente | Com evento ativo, submeter código de ticket externo pendente | `Ingresso não confirmado` |
| Recusado | Com evento ativo, submeter código de ticket recusado | `Ingresso não confirmado` |
| Precedência de não confirmado sobre usado | Na função pura de decisão, avaliar `status != confirmed` junto com `checkedIn = true`; esse par sintético serve apenas para testar ordem e não é persistido como estado de produção | `Ingresso não confirmado`, pois precede a verificação de usado |
| Confirmado ainda não usado | Submeter código do ticket interno confirmado | `Entrada liberada`; `checkedIn` passa a verdadeiro |
| Confirmado já usado | Submeter novamente o mesmo código | `Ingresso já utilizado`; não cria segundo check-in |
| Evento cancelado + ticket reembolsado/usado | Submeter código válido do Evento de cancelamento | `Evento cancelado`, antes de status/refund ou flag histórica |

Além dos casos individuais, executar tabela determinística das condições combinadas na ordem 1→2, 2→3, 3→4 e 4→5. Na combinação 1→2, evento cancelado e código inválido devem produzir situação 1. Na combinação 2→3, evento cancelado e ingresso não confirmado válido do evento devem produzir situação 2. Na combinação 3→4, o par sintético acima deve produzir situação 3. Na combinação 4→5, ingresso confirmado já usado deve produzir situação 4, e ingresso confirmado ainda não usado deve produzir situação 5. Estados persistidos de integração permanecem válidos; a entrada sintética é restrita ao teste da política de precedência.

Executar duas submissões concorrentes do mesmo ticket confirmado ainda não usado. Esperado: exatamente uma `Entrada liberada`, a outra `Ingresso já utilizado`, um único `checkedIn=true`.

**Evidência:** tabela de mensagens observadas, tickets/estados usados, resultados concorrentes e flag/timestamp de check-in.

### CT-F06-05 — Cancelamento irreversível, canais e gateway tardio (F06-AC04/06, CF12)

1. Antes de cancelar, consultar tickets do Evento de cancelamento: ao menos um `confirmed` com check-in prévio e um `pending` cujo resultado do gateway está retido; anotar estados e canal.
2. Como A, cancelar o evento publicado. Esperado em no máximo 10 segundos: evento `cancelled`, pendente `cancelled`, confirmado `refunded`; transação completa sem estado intermediário apresentado como conclusão. Check-in prévio continua registrado no ticket estornado.
3. Confirmar que evento não aparece mais na vitrine nem em `GET /api/partner/events`; compra nova via API responde `404` e `{"error":"event_not_available"}`. Vitrine não aceita compra.
4. Tentar editar e republicar usando interface e requisição direta. Esperado: ambos rejeitados, sem alteração. Repetir cancelamento não restaura evento nem ingresso.
5. Depois da transação, liberar resultado tardio de aprovação para o ticket pendente em um caso e resposta tardia de recusa em outro. Esperado: ticket original continua `cancelled` e `refunded`, respectivamente; evento continua cancelado, nenhuma vaga é reaberta e nenhuma nova venda ocorre.
6. Submeter código válido do evento cancelado no campo mantido pela UI. Esperado: `Evento cancelado`. A contagem operacional de check-ins fica zero, mas ticket que foi usado antes conserva `checkedIn=true`.

**Evidência:** timestamps de cancelamento/resposta, leitura de status após resposta tardia, respostas de vitrine/API, tentativa de edição/publicação e ticket histórico.

### CT-F06-06 — Snapshot e métricas de ambos os canais (F06-AC05/06, CF12)

1. No evento de painel ativo, criar um ticket de vitrine confirmado a 10000, executar check-in e criar ticket de API confirmado a 15000 após alteração de preço. Adicionar um ticket pendente e um recusado. Contabilizar estados pelo ticket, não por estimativa de resposta HTTP.
2. Com capacidade 6 e somente dois confirmados e um pendente ocupando vagas, painel deve mostrar exatamente: `Confirmados 2`, `Pendentes 1`, `Check-ins 1`, `Vagas disponíveis 3`, `Receita R$ 250,00`, `Estornados 0`.
3. Verificar que pendente e recusado não somam receita e que recusado não ocupa vaga. Ingressos de API e vitrine entram nas mesmas métricas.
4. Ler painel sob alteração concorrente controlada e garantir que os números representam um snapshot coerente, nunca combinação de snapshots divergentes. A leitura da página deve usar `getOwnedEventSalesSnapshot(organizerId, eventId)` de F03, que filtra propriedade e retorna evento + métricas na mesma instrução SQL; organizador alheio ou evento inexistente deve resultar em 404 genérico sem dados.
5. Em outro evento, cancelar o evento ativo com um ticket confirmado que já passou por check-in, um confirmado sem check-in e um pendente. Esperado: painel `Confirmados 0`, `Pendentes 0`, `Check-ins 0`, `Vagas disponíveis 0`, `Receita R$ 0,00`, `Estornados 2`; o pendente fica `cancelled` e não aumenta os estornos.
6. Consultar o ticket usado que foi estornado. Esperado: status `refunded` e histórico `checkedIn=true` continuam disponíveis; o painel não converte esse histórico em check-in operacional no evento cancelado.

**Evidência:** saída do painel, tickets por canal com `pricePaidCents`/status/`checkedIn`, e prova de que a leitura é um único snapshot lógico.

### CT-F06-07 — Gates e cobertura integral dos AC/CF

1. Rodar em ambiente integrado: `npm run gates`. Esperado: código de saída zero e execução dos testes automatizados, inclusive os itens implementados do contrato.
2. Rodar os testes de integração e E2E listados no plano com saídas capturadas; associar cada cenário ao commit avaliado.
3. Confirmar a matriz de rastreabilidade abaixo. Nenhum AC ou CF pode ser marcado aprovado somente por inferência ou por teste unitário isolado.

## 5. Matriz de rastreabilidade obrigatória

| Critério do PRD | Item(ns) verificável(is) | Prova mínima exigida |
| --- | --- | --- |
| F06-AC01 | CT-F06-01, CT-F06-02 | Lista e URL direta; quatro papéis; painel e cada ação; respostas sem dados e sem side effect |
| F06-AC02 | CT-F06-02, CT-F06-03 | R01/R03; data inválida; ocupação pendente+confirmada; preço antigo congelado |
| F06-AC03 | CT-F06-04 | Mensagens exatas e tabela de precedência, inclusive inválido antes de evento cancelado |
| F06-AC04 | CT-F06-05 | Cancelamento irreversível, estados em até 10 s, bloqueios e resposta tardia sem alteração |
| F06-AC05 | CT-F06-06 | Snapshot, seis métricas, ambos canais, check-in incluído em confirmados e preço histórico |
| F06-AC06 | CT-F06-05, CT-F06-06 | Zeros no painel cancelado, estornos contados e histórico de check-in preservado |
| CF10 — F01 → F06 | CT-F06-01 | F01 real; identidade/role e propriedade; lista, URL e todas as operações negadas sem dado cruzado |
| CF11 — F02 → F06 | CT-F06-01, CT-F06-02 | F02 real; URL e atributos do evento próprio; publicação muda estado consumido pela gestão e canais |
| CF12 — F03 → F06 | CT-F06-03, CT-F06-04, CT-F06-05, CT-F06-06 | F03 real; tickets dos dois canais, pendente/confirmado/recusado/estornado, preço, check-in, cancelamento, job tardio e painel |

## 6. Regras de reprovação e relatório

Reprovar o item quando mensagem divergir em texto ou precedência; evento alheio vazar qualquer dado além do ID da URL; ação não autorizada alterar estado; lotação considerar apenas confirmados e ignorar pendentes; preço histórico mudar; cancelamento deixar estado não terminal suscetível a gateway tardio; painel misturar canais, usar preço atual, contar recusado/estornado em receita ou ocupação; painel cancelado divergir dos zeros exigidos; ou histórico de check-in ser apagado.

Relatório de avaliação futuro deve citar cada CT-F06-01 a CT-F06-07 com `aprovado` ou `reprovado`, evidência concreta e SHA avaliado. Esta especificação não é um relatório e não atribui veredito nem afirma que qualquer caso foi executado.
