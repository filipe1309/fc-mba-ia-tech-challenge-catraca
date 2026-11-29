# PRD — MVP Catraca

**Data:** 2026-11-29  
**Estado:** baseline documental para revisão; implementação não iniciada.  
**Fonte normativa:** [DESAFIO.md](../DESAFIO.md).  
**Plano de entrega:** [plano-geral.md](plano-geral.md).

## 1. Objetivo e resultado

Entregar um produto local de venda e operação de ingressos para eventos pequenos, com venda pela vitrine e por API de parceiros, processamento simulado e assíncrono de pagamentos, isolamento entre organizadores e um painel operacional coerente. A entrega também inclui harness reproduzível, artefatos SDD por feature, avaliações independentes e evidência verificável de uma wave implementada em paralelo por PRs.

O aceite do produto é o fluxo público de 18 passos em [DESAFIO.md](../DESAFIO.md#L226-L333), complementado pelos critérios deste documento. Em conflito, o brief de [DESAFIO.md](../DESAFIO.md) prevalece sobre decisões de implementação.

## 2. Usuários e fronteiras

- **Visitante:** consulta a vitrine pública, sem acesso à área de organizador ou a compras autenticadas.
- **Participante:** cria conta própria, autentica, compra um ingresso por operação e consulta somente ingressos comprados pela própria conta na vitrine.
- **Organizador:** conta criada pela seed; administra somente os próprios eventos e ingressos.
- **Parceiro:** cliente externo autenticado por `X-Api-Key`; lista eventos publicados e compra/consulta ingressos via contrato fixo.

A API de parceiros opera uma chave única demonstrativa com acesso aos eventos publicados de todos os organizadores. Não existe isolamento por parceiro no MVP. A compra externa não é associada à conta de participante por coincidência de e-mail.

## 3. Requisitos de produto e invariantes

### 3.1 Eventos e acesso

Eventos têm nome, início futuro, local, lotação inteira mínima de 1, preço positivo em centavos e estado `draft`, `published` ou `cancelled`. Nascem como rascunho. Apenas os publicados e não cancelados aparecem na vitrine/listagem de parceiros e aceitam compras. Organizador só consulta e opera eventos próprios. Cancelar é irreversível.

### 3.2 Ingressos, reserva e pagamento

Estados do ingresso: `pending`, `confirmed`, `declined`, `cancelled`, `refunded`; `checkedIn` é independente. Vagas ocupadas = pendentes + confirmados. Preço pago é congelado na compra. Compra válida cria ingresso pendente e job durável numa transação, ocupa vaga antes da resposta e retorna sem aguardar liquidação. Cartão deve conter exatamente 16 dígitos e não é persistido nem registrado integralmente.

Toda mudança de ocupação ou capacidade adquire lock da linha do evento; a contagem de pendentes/confirmados ocorre numa instrução SQL separada após o lock, em `READ COMMITTED`. A ordem dos locks é evento → ingresso → job. Nenhum caminho pode exceder lotação. O worker persiste resultado uma única vez, revalida o estado do evento e do ingresso ao liquidar, e ignora/encerra jobs obsoletos sem transicionar ingressos terminais. Cancelamento e liquidação são serializados pelo lock do evento.

Gateway padrão: final `0001` aprova em 2–5 s; `0002` recusa em 2–5 s; `0003` aprova em 30–40 s; `0004` recusa em 30–40 s; outros finais recusam em 2–5 s. Perfil acelerado só é permitido em testes explicitamente identificados.

### 3.3 Cancelamento, check-in e painel

Cancelar evento publicado marca o evento cancelado e, na mesma transação, converte `pending` em `cancelled` e `confirmed` em `refunded`. Respostas tardias não alteram estados terminais. Check-in valida na ordem de R10 e só marca um ingresso confirmado, não utilizado, do evento ativo. O lock evita dois usos simultâneos.

O painel agrega em snapshot consistente ingressos de ambos os canais: confirmados (inclui usados), pendentes, check-ins de confirmados usados, vagas, receita apenas de confirmados somando preço histórico e estornados. Evento cancelado exibe zero check-ins e zero vagas.

### 3.4 API fixa

Rotas: `GET /api/partner/events`, `POST /api/partner/events/{eventId}/purchases`, `GET /api/partner/tickets/{ticketId}`. As três autenticam `X-Api-Key` antes de parsing ou validação; chave ausente/inválida retorna `401 {"error":"unauthorized"}`. Compra verifica, após autenticação: payload (`422 invalid_request`), disponibilidade do evento (`404 event_not_available`), capacidade (`409 sold_out`); sucesso retorna `202` e `{ticketId, code, status:"pending"}`. Consulta de ticket inexistente ou ID inválido retorna `404 ticket_not_found`. Listagem inclui evento publicado esgotado com `availableSeats: 0`. Contrato não introduz filtros por data ou disponibilidade não previstos no brief.

## 4. Arquitetura e stack aprovadas para documentação

Monólito modular em TypeScript, Express, EJS, PostgreSQL (`pg`), Zod, sessões persistidas no PostgreSQL e senha com `scrypt`. Serviço web SSR e API compartilham domínio; worker separado consome jobs persistidos. Docker Compose inicia banco, inicialização/migrations, web e worker; somente web publica porta 3000. Vitest, Supertest, Playwright e PostgreSQL real cobrem unidade, integração, contrato, UI e concorrência. Versões e lockfile são fixados no bootstrap.

Gateway permanece simulado no modo padrão, sem chave de pagamento real. O harness exige Docker, Git e Node.js LTS no host; dependências de teste e browser ficam em containers.

## 5. Features, provedores e consumidores

| ID | Feature | Provê | Consome | Wave |
| --- | --- | --- | --- | --- |
| F01 | Fundação e acesso | Compose, migrations, seed, sessões, papéis, autenticação de parceiro e serviços comuns | — | 1 |
| F02 | Criação e publicação de eventos | Criação, publicação, consultas próprias e dados-base de eventos | F01 | 2 |
| F03 | Núcleo transacional | Reserva, ingressos, preço histórico, gateway/worker, edição segura, cancelamento e contratos compartilhados | F01, F02 | 3 |
| F04 | Vitrine e participante | Vitrine, compra autenticada, estados visíveis e Meus ingressos | F01, F02, F03 | 4 (paralela) |
| F05 | API de parceiros | Três rotas, erros, estados e disponibilidade conforme contrato fixo | F01, F02, F03 | 4 (paralela) |
| F06 | Operação do organizador | Gestão por URL, edição, publicação, cancelamento, check-in e painel | F01, F02, F03 | 4 (paralela) |

### 5.1 Critérios de aceite por feature

#### F01 — Fundação e acesso

- **F01-AC01:** `npm run up` em clone limpo inicia ambiente saudável e seed idempotente; `down` limpa recursos; `gates` executa verificações sem depender de instalação no host.
- **F01-AC02:** cadastro de participante, login, regeneração de sessão, logout e proteção das rotas autenticadas funcionam.
- **F01-AC03 (R13):** cadastro não eleva papel; participante/visitante não obtêm acesso à área de organizador; sessão encerrada não autoriza acesso.
- **F01-AC04:** chave de parceiro válida autentica; inválida/ausente falha com `401` antes de parse/validação nas três rotas.

#### F02 — Criação e publicação de eventos

- **F02-AC01 (R01):** criação rejeita dados inválidos, lotação não inteira/menor que 1, preço não positivo e início não futuro.
- **F02-AC02 (R02):** evento nasce `draft`, fica fora da vitrine/API e só aparece/aceita venda depois de publicado.
- **F02-AC03 (R04, R13):** cada evento tem URL de gestão própria; consultas e publicação são limitadas ao organizador proprietário e não expõem dados a outros papéis.

#### F03 — Núcleo transacional

- **F03-AC01 (R05, R06):** canais internos e externo compartilham reserva; validação antecede criação; compra persiste `pending` + job atomicamente e retorna antes do gateway.
- **F03-AC02 (R07):** lotação nunca é excedida sob rajadas concorrentes; cada rodada com lotação 5 e 30 compras dá exatamente cinco aceitações e 25 recusas.
- **F03-AC03 (R08):** aprovações/recusas obedecem finais e janelas padrão; recusa libera vaga; reinício recupera job; duplicação não altera resultado.
- **F03-AC04 (R01, R03):** edição rejeita início passado, lotação abaixo da ocupação e preço inválido; preço novo só afeta compras posteriores, inclusive se a compra anterior ainda estiver pendente.
- **F03-AC05 (R09):** códigos são únicos; projeção de ingresso inclui evento, status e check-in sem associar venda externa a participante por e-mail.
- **F03-AC06 (R11):** cancelamento atômico, irreversível e em até 10 s; ingressos pendentes/confirmados mudam conforme brief; resposta tardia não altera terminais.
- **F03-AC07:** falha entre ingresso/job faz rollback; workers concorrentes e reiniciados são idempotentes; disputas compra/edição/cancelamento/liquidação não quebram invariantes.

#### F04 — Vitrine e participante

- **F04-AC01 (R02):** somente publicados e não cancelados aparecem; publicação do provedor F02 é visível após recarga.
- **F04-AC02 (R06, R08):** participante autenticado compra; resposta e tela mostram pendência sem esperar gateway; final rápido confirma em até 5 s e final de recusa libera vaga.
- **F04-AC03 (R05, R07):** pendente e confirmado ocupam vaga; sem vaga a vitrine mostra exatamente `Ingressos esgotados` e impede nova compra.
- **F04-AC04 (R09):** Meus ingressos exibe somente compras internas da conta, com evento, rótulo de status e código; ingresso externo não entra por e-mail coincidente.
- **F04-AC05:** cartão com tamanho inválido não cria ingresso/job nem consome vaga; a resposta apresenta erro compreensível.

#### F05 — API de parceiros

- **F05-AC01:** três rotas implementam campos/status do contrato e autenticação comum; ausência/chave inválida retorna `401 unauthorized` mesmo com corpo inválido.
- **F05-AC02:** compra aplica ordem exata `422 invalid_request` → `404 event_not_available` → `409 sold_out`; sucesso `202` retorna somente o contrato previsto e ingresso pendente.
- **F05-AC03 (R09):** consulta retorna ingresso de qualquer canal; ID inexistente ou malformado resulta em `404 ticket_not_found`.
- **F05-AC04 (R02, R05, R07):** listagem inclui apenas publicados não cancelados, esgotados com zero vagas; disponibilidade reflete pendentes e confirmados.
- **F05-AC05 (R06, R08, R11):** compra externa usa núcleo real e acompanha pendência, liquidação, recusa, liberação e cancelamento.
- **F05-AC06:** carga de concorrência em PostgreSQL real não excede a lotação nem produz `500` inesperado.

#### F06 — Operação do organizador

- **F06-AC01 (R04, R13):** lista, URL direta e todas as mutações exigem organizador proprietário; participante, visitante e outro organizador não recebem dados de evento.
- **F06-AC02 (R01, R03):** edição aplica validação de data/lotação/preço; preço histórico e capacidade são mantidos conforme ocupação e reservas pendentes.
- **F06-AC03 (R10):** check-in mostra exatamente as cinco mensagens e respeita a ordem definida, inclusive código de outro evento em evento cancelado.
- **F06-AC04 (R11):** cancelar evento publicado bloqueia venda/edição/publicação posterior e reflete transições em até 10 s, mesmo com resposta tardia.
- **F06-AC05 (R12):** painel mostra métricas corretas, incluindo preço histórico, ambos canais e ingressos usados entre confirmados.
- **F06-AC06 (R05, R11, R12):** cancelado mostra zero vagas, zero receita e zero check-ins; histórico de `checkedIn` pode permanecer, e estornados são contados.

## 6. Waves e dependências

Wave 1 implementa/aprova F01; Wave 2 depende de F01 aprovada e integrada e implementa F02; Wave 3 depende de F02 aprovada e integrada e implementa F03; Wave 4 só inicia após F03 aprovada/integrada e despacha F04, F05 e F06 simultaneamente, em branches/worktrees isoladas, cada uma com seu PR. Merge é sequencial e protegido por gates. Depois de todos os merges, roda-se o fluxo completo 1–18 na `main` em clone limpo.

### Grafo das dependências

```mermaid
graph LR
    Foundation["F01 · Fundação e acesso"]
    Events["F02 · Eventos"]
    Ticketing["F03 · Núcleo transacional"]
    Storefront["F04 · Vitrine"]
    Partner["F05 · API de parceiros"]
    Operations["F06 · Operação"]
    Foundation -- "provê acesso" --> Events
    Foundation -- "provê identidade" --> Ticketing
    Events -- "provê eventos" --> Ticketing
    Foundation -- "provê sessões" --> Storefront
    Events -- "provê publicação" --> Storefront
    Ticketing -- "provê compras" --> Storefront
    Foundation -- "autentica parceiro" --> Partner
    Events -- "provê publicação" --> Partner
    Ticketing -- "provê vendas" --> Partner
    Foundation -- "autoriza organizador" --> Operations
    Events -- "provê gestão" --> Operations
    Ticketing -- "provê ingressos" --> Operations
```

### 6.1 Critérios cross-feature

| ID | Aresta | Critério verificável |
| --- | --- | --- |
| CF01 | F01 → F02 | A cria/lista/publica; B, participante e visitante não leem nem operam eventos de A (R13). |
| CF02 | F01 → F03 | Compra interna associa participante autenticado; entrada inválida não cria ingresso/job. |
| CF03 | F02 → F03 | Rascunho não vende; publicação habilita compra; preço congela e lotação não cai abaixo da ocupação (R01/R02/R03/R05). |
| CF04 | F01 → F04 | Cadastro/login/logout controlam compra e Meus ingressos; sessão de outra conta não vaza ingresso (R09). |
| CF05 | F02 → F04 | Rascunho não aparece; publicação real passa a aparecer na vitrine (R02). |
| CF06 | F03 → F04 | Pending ocupa vaga, estado/código aparece, recusa libera e esgotamento é refletido (R05–R09). |
| CF07 | F01 → F05 | Sem chave/chave inválida retorna 401 nas três rotas antes de parsing, inclusive JSON inválido. |
| CF08 | F02 → F05 | Publicação altera listagem; rascunho/inexistente não aceita compra (R02). |
| CF09 | F03 → F05 | Reserva real, estados, disponibilidade, cancelamento e carga seguem o núcleo (R03/R05–R09/R11). |
| CF10 | F01 → F06 | Lista, URL e ações negam acesso cruzado sem expor dados (R13). |
| CF11 | F02 → F06 | URL própria mostra evento e dados corretos; publicação real muda seu estado (R01/R02/R04). |
| CF12 | F03 → F06 | Ingressos dos dois canais alimentam check-in, painel, preço histórico e cancelamento (R03/R05/R10–R12). |

Cada contrato de consumidor cobrirá os CF correspondentes usando o provedor real. Testes mockados não substituem esse aceite. Avaliação pode ser paralela após contratos disponíveis e ambientes isolados; fluxo integrado mantém sua ordem.

## 7. Rastreabilidade de regras

| Regra | Cobertura primária no PRD |
| --- | --- |
| R01 | F02-AC01, F03-AC04, F06-AC02, CF03/CF11 |
| R02 | F02-AC02, F04-AC01, F05-AC04, CF03/CF05/CF08/CF11 |
| R03 | F03-AC04, F06-AC02/F06-AC05, CF03/CF09/CF12 |
| R04 | F02-AC03, F06-AC01, CF11 |
| R05 | F03-AC01/02, F04-AC03, F05-AC04, F06-AC06, CF03/CF06/CF09/CF12 |
| R06 | F03-AC01, F04-AC02, F05-AC05, CF02/CF06/CF09 |
| R07 | F03-AC02, F04-AC03, F05-AC04/06, CF06/CF09 |
| R08 | F03-AC03, F04-AC02, F05-AC05, CF06/CF09 |
| R09 | F03-AC05, F04-AC04, F05-AC03, CF04/CF06/CF09 |
| R10 | F06-AC03, CF12 |
| R11 | F03-AC06, F05-AC05, F06-AC04/06, CF09/CF12 |
| R12 | F06-AC05/06, CF12 |
| R13 | F01-AC03, F02-AC03, F06-AC01, CF01/CF10/CF11 |

## 8. Fora de escopo

Deploy e ambientes remotos; gateway real, e-mail/notificações; mobile e refinamento visual; cadastro de organizador; compras com múltiplos ingressos; mapa de assentos; cancelamento/transferência pelo participante; atualização em tempo real; Redis/fila externa/microservices; isolamento de API key por parceiro; fuso horário complexo.

## 9. Documentos e gates de aceite

Cada feature terá `spec.md`, `plan.md`, `contract.md` e avaliações imutáveis em `docs/features/<feature>/`. `docs/project-state.json` rastreará status, commits, branch/PR e relatório mais recente. ADRs de concorrência e jobs documentarão decisões e provas.

Aceite global exige todos os itens de [DESAFIO.md](../DESAFIO.md#L145-L225): clone limpo, comandos up/down/gates, seed idempotente, fluxo 1–18, testes de concorrência repetidos em eventos novos, contratos completos, relatórios independentes aprovados e inalterados após criação, PRs paralelos visíveis e merges na `main`. O README final listará comandos, URL, credenciais demonstrativas, mapa de artefatos e PRs.

**Gate de ferramenta:** o desafio nomeia Claude Code, Codex, Gemini CLI ou Cursor. O uso de GitHub Copilot para execução/avaliação depende de confirmação explícita do responsável pelo desafio; sem confirmação, a ferramenta da implementação e das avaliações deverá estar entre as permitidas.

**Checkpoint:** a implementação do produto só começa após revisão e aprovação dos artefatos SDD e resolução do gate de ferramenta.
