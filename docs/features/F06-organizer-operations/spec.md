# F06 — Operação do organizador: especificação

**Estado:** especificação normativa da candidata F06; implementação e testes automatizados parciais existem, mas a avaliação independente integral e a conclusão continuam pendentes.
**Fontes normativas:** `DESAFIO.md` (R01–R13) e `docs/PRD.md` (F06-AC01–06, CF10–12).
**Dependências:** F01 — Fundação e acesso; F02 — Criação e publicação de eventos; F03 — Núcleo transacional.

## 1. Objetivo e limites

Entregar a área autenticada em que cada organizador lista e opera somente eventos próprios. A área oferece acesso à página de gestão por URL direta, edição, publicação, cancelamento, check-in e painel. F06 consome os serviços reais de identidade/autorização de F01, eventos de F02 e ingressos/transações de F03; não duplica regras de domínio desses provedores.

Incluído: lista de eventos próprios; página de gestão identificada por URL própria; operações protegidas no servidor; edição sem violar capacidade nem preço histórico; mensagens e precedência de check-in de R10; cancelamento irreversível com estados e efeitos de R11; painel consistente com ambos os canais e definições de R12.

Excluído: cadastro de organizadores, venda ou cadastro de ingresso, alteração do gateway, novos estados de evento/ingresso, reembolso financeiro real, autorização por esconder controles na interface e atualização em tempo real.

## 2. Componentes e responsabilidades

| Componente | Responsabilidade em F06 | Fonte de verdade |
| --- | --- | --- |
| Lista do organizador | Consultar somente eventos de `organizerId` da sessão e apontar para cada URL de gestão | F02, filtrado por F01 |
| Página de gestão | Carregar evento e apresentar edição, publicação quando aplicável, check-in e painel | F02/F03 após autorização de F01 |
| Autorização da gestão | Exigir sessão com papel organizador e verificar propriedade em toda leitura e ação | F01 |
| Edição/publicação/cancelamento | Validar e delegar a transação de domínio; impedir ações incompatíveis com estado cancelado | F02/F03 |
| Check-in | Enviar código ao serviço de F03 e apresentar a mensagem exata retornada | F03 |
| Painel | Ler métricas agregadas com um único snapshot lógico | F03 |

A interface planejada é renderizada no servidor com Express e EJS, conforme a stack do PRD. O servidor valida sessão, papel, propriedade, CSRF e estado em toda requisição; a renderização condicional de botões não é controle de acesso.

## 3. Acesso, lista e URL direta — F06-AC01 / CF10 / CF11

- A lista de gestão contém apenas eventos pertencentes ao organizador autenticado. Não retornar nomes, IDs de ingresso, métricas ou outros atributos de eventos alheios.
- Toda leitura de URL direta e toda ação obtém a identidade da sessão e exige o papel organizador; em seguida, carrega o evento filtrando por proprietário. A verificação ocorre antes de renderizar ou carregar ingressos/métricas.
- Sessão ausente é direcionada ao login sem conteúdo específico do evento. Usuário autenticado sem papel organizador recebe resposta genérica de acesso negado. Organizador de outro evento recebe `404` genérico. Respostas, HTML, mensagens de erro e redirecionamentos não incluem nome, preço, estado, tickets ou métricas do recurso alheio; o ID presente na URL não conta como vazamento.
- Repetir a autorização em cada mutação: editar, publicar, cancelar e submeter check-in. GET do painel e da página também é protegido. Requisições forjadas não ganham acesso por conhecer a URL.
- A página própria identifica o evento correto e seus dados atuais. Publicar por F02 muda o estado visível após recarga, sem depender de cache específico do organizador.

## 4. Edição e publicação — F06-AC02 / CF11 / CF12

- Início deve ser futuro no momento da criação e de cada edição; lotação deve ser inteiro mínimo 1; preço deve ser maior que zero e persistido em centavos. Local e nome permanecem os campos do evento definidos em R01.
- Evento não cancelado pode ser editado, inclusive enquanto houver compras pendentes ou confirmadas, desde que a nova lotação seja pelo menos a ocupação atual: `pending + confirmed`. A verificação e gravação são serializadas pelo mecanismo transacional de F03 para impedir que compra concorrente torne a capacidade inválida.
- Rejeitar redução abaixo da ocupação sem alterar nenhum campo. Aumentar a lotação é permitido. Recusados, cancelados e estornados não ocupam vaga; pendentes ocupam até a resposta/cancelamento, mesmo que o gateway ainda não tenha respondido.
- Nova edição de preço só altera compras criadas depois dela. Cada ingresso conserva `pricePaidCents` capturado na compra; edição nunca reescreve valores históricos nem o resultado de uma venda pendente já criada.
- Início passado, lotação inválida e preço zero/negativo são rejeitados sem persistência parcial. O formulário informa validação sem expor dados de outro organizador.
- Publicação delega a F02. Evento recém-criado permanece rascunho até essa ação. Evento cancelado não pode ser publicado novamente; a UI não oferece ação e o servidor rejeita chamada direta.

## 5. Check-in: ordem normativa — F06-AC03 / CF12

Para cada submissão, aplicar a primeira condição verdadeira, nesta ordem exata, e exibir a mensagem literal indicada:

| Ordem | Condição | Mensagem exibida |
| --- | --- | --- |
| 1 | Código inexistente ou ingresso associado a outro evento | `Ingresso inválido para este evento` |
| 2 | O código existe para este evento, mas o evento está cancelado | `Evento cancelado` |
| 3 | Ingresso do evento não está `confirmed` | `Ingresso não confirmado` |
| 4 | Ingresso confirmado já tem `checkedIn = true` | `Ingresso já utilizado` |
| 5 | Nenhuma condição anterior é verdadeira | `Entrada liberada` |

A consulta inicial de código e evento determina a precedência: um código inválido/de outro evento continua resultando em situação 1 mesmo quando o evento de gestão está cancelado. Para evento cancelado, manter o campo disponível é a decisão desta especificação, para tornar observável a ordem de R10; código válido daquele evento resulta em `Evento cancelado` antes de status `refunded` ou uso prévio. Apenas a situação 5 altera `checkedIn`, uma única vez. A transição usa o lock e a ordem de locks de F03; duas submissões concorrentes não podem liberar duas entradas. Check-in não é status do ingresso.

## 6. Cancelamento e respostas tardias — F06-AC04 / F06-AC06 / CF12

- A ação de cancelamento fica disponível somente para evento publicado e não cancelado. Confirmada pelo organizador, delega a `cancelEvent` de F03 e não pode ser desfeita.
- Em transação atômica, F03 marca evento `cancelled`, muda todos os ingressos `pending` para `cancelled`, todos os `confirmed` para `refunded` e cancela/torna obsoletos os jobs relacionados. Ingressos `declined` permanecem `declined`. O estado persistido deve refletir o cancelamento imediatamente e, portanto, dentro do limite de 10 segundos de R11.
- A corrida entre cancelamento e worker é serializada pelo evento. Uma resposta do gateway que chegue após o cancelamento não altera ingresso terminal, não libera vaga indevidamente e não restaura venda. O worker revalida evento, ingresso e job antes de transicionar.
- Após cancelar, evento sai da vitrine e da API, não aceita compras, não pode ser editado ou republicado. F06 não simula nem duplica esses efeitos de F02/F03; a avaliação usa os provedores reais.
- Preservar `checkedIn` como histórico quando um ingresso confirmado e usado passa a `refunded`. Não apagar registro ou timestamp de check-in por cancelar o evento.

## 7. Painel de snapshot único — F06-AC05 / F06-AC06 / CF12

O painel consulta ingressos de todos os canais, sem filtrar por comprador ou canal. Usar `getOwnedEventSalesSnapshot(organizerId, eventId)` de F03 para obter os campos do evento e todas as contagens, receita, ocupação e estado de cancelamento em uma única instrução SQL agregada executada em `READ COMMITTED`; assim, todos os valores da resposta usam o mesmo snapshot de statement e a propriedade é filtrada na mesma leitura. Não é necessário bloquear a linha do evento para uma leitura: o lock é requerido nas mutações, e o painel jamais combina consultas com snapshots diferentes. A leitura retorna `null` para evento alheio ou inexistente.

| Métrica apresentada | Cálculo para evento ativo |
| --- | --- |
| Confirmados | Ingressos `confirmed`, incluindo os que têm check-in |
| Pendentes | Ingressos `pending` |
| Check-ins | Ingressos `confirmed` com `checkedIn = true` |
| Vagas disponíveis | Lotação menos quantidade `pending + confirmed` |
| Receita | Soma de `pricePaidCents` de ingressos `confirmed` |
| Estornados | Quantidade de ingressos `refunded` |

A receita usa o preço congelado em cada ingresso, não o preço atual do evento. Ingressos recusados não compõem receita nem ocupação; pendentes não compõem receita; estornados não compõem receita. Ingressos de vitrine e API entram igualmente em toda métrica aplicável.

Para evento cancelado, apresentar `Confirmados 0`, `Pendentes 0`, `Check-ins 0`, `Vagas disponíveis 0` e `Receita R$ 0,00`; `Estornados` permanece a contagem real de ingressos estornados. O histórico de check-in continua preservado no ingresso, ainda que o contador operacional do evento cancelado seja zero.

## 8. Interfaces de integração

| Operação | Interface lógica | Regras de propriedade/estado |
| --- | --- | --- |
| Listar | Consulta de eventos do organizador autenticado | Sempre filtrada pelo ID do proprietário |
| Abrir gestão | URL própria formada pelo identificador do evento | Autorização antes de buscar dados sensíveis |
| Editar | Submissão dos campos R01 | Somente proprietário; transação F03; falha não altera dados |
| Publicar | Ação sobre rascunho próprio | F02; cancelado nunca é republicado |
| Cancelar | Ação sobre publicado próprio | F03; irreversível e atômica |
| Fazer check-in | Código + evento da página autorizada | Serviço F03, precedência R10 |
| Consultar painel | Evento próprio | Snapshot F03; métricas de ambos os canais |

Os nomes de rotas e contratos internos seguem o padrão de composição definido na implementação. Nenhuma rota ou assinatura nova substitui os contratos públicos fixos de R09/R10/R11/R12.

## 9. Rastreabilidade

| Critério | Regras/consumidores | Evidência definida em `contract.md` |
| --- | --- | --- |
| F06-AC01 | R04, R13; CF10 | Acesso por lista e URL direta com A, B, participante e visitante; tentativas em cada operação e inspeção de conteúdo |
| F06-AC02 | R01, R03; CF11, CF12 | Validações, ocupação incluindo pendente, aumento/redução e preço imutável de ingressos anteriores |
| F06-AC03 | R10; CF12 | Cinco mensagens literais, precedência combinada, ticket do outro evento e repetição/concor­rência |
| F06-AC04 | R11; CF12 | Estados antes/depois, irreversibilidade, saída dos canais, gateway atrasado e bloqueio de edição/publicação |
| F06-AC05 | R03, R05, R12; CF12 | Snapshot, dois canais, receita com preço histórico, confirmação com check-in e contagem de estorno |
| F06-AC06 | R05, R11, R12; CF12 | Métricas do cancelado, vagas/receita/check-ins zerados, estornos reais e histórico de check-in preservado |

## 10. Decisões de aceitação

- Provedor real significa integração com F01/F02/F03 em execução, não stubs isolados. Testes unitários podem complementar, mas não substituir CF10, CF11 ou CF12.
- A lista e a página direta devem ser avaliadas separadamente; ocultar evento da lista não prova autorização da URL.
- Métricas devem ser verificadas contra os ingressos de fixture e contra os estados efetivamente consultáveis pela API de tickets, sem confiar apenas em valores de tela.
- Nenhuma seção desta especificação afirma que código, ambiente ou testes de F06 já existem. Os itens verificáveis planejados estão em `contract.md`.
