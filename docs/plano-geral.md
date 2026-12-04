# Plano de entrega do MVP Catraca

**Data:** 2026-11-29.  
**Estado no baseline de 2026-11-29:** planejamento aprovado para documentação; naquele momento, implementação ainda não iniciada. Os registros de checkpoint deste documento são históricos; consulte `docs/project-state.json` e a implementação/relatórios existentes para o estado verificável atual.
**Fonte de requisitos:** [DESAFIO.md](../DESAFIO.md).  
**Objetivo:** entregar o produto, os artefatos SDD, o harness, os PRs de uma wave realmente paralela e avaliações independentes, com o fluxo completo do avaliador aprovado na `main`.

> Para os agentes executores: implementar por feature, seguindo os respectivos contratos e planos. Usar desenvolvimento orientado a testes, subagents para trabalhos independentes e um avaliador novo para cada avaliação. Este plano geral não substitui o PRD nem os planos detalhados por feature.

## 1. Premissas e restrições

- Preservar o repositório e a branch preparados pelo usuário. Não recriar o Git, trocar de branch arbitrariamente ou descartar alterações existentes.
- Antes de executar, verificar branch, estado do Git, remote, acesso ao GitHub e visibilidade pública. Esses dados não foram verificados durante a elaboração inicial.
- Stack escolhida: TypeScript, Express, EJS e PostgreSQL.
- Ferramenta escolhida: GitHub Copilot, **condicionada à confirmação de aceitação pelo responsável pelo desafio**. O brief permite Claude Code, Codex, Gemini CLI ou Cursor; não presumir equivalência. Se não houver confirmação, usar uma ferramenta permitida na implementação e avaliação.
- A máquina do avaliador exige apenas Docker, Git e Node.js LTS. Dependências e ferramentas de teste devem ser instaladas nas imagens, não manualmente no host.
- Manter o gateway simulado no modo padrão, sem chave real de pagamento.
- Não modificar a fonte do desafio para acomodar decisões técnicas.
- Neste pedido, criar somente este documento. PRD, specs, planos, contratos e código serão produzidos nas etapas seguintes, mediante autorização para execução.

## 2. Arquitetura e decisões

### 2.1 Stack e topologia

| Componente | Decisão | Justificativa |
| --- | --- | --- |
| Aplicação | Monólito modular TypeScript | Menos integração e configuração para o MVP |
| Interface | Express e EJS, renderização no servidor | Evita frontend separado e permite recarregar para atualizar estados |
| Persistência | PostgreSQL e `pg` | SQL e transações explícitas para as invariantes |
| Validação | Zod | Validação compartilhada com erros normalizados |
| Autenticação | Sessões no PostgreSQL e hash de senha com `scrypt` | Logout efetivo e persistência de sessão |
| Gateway | Componente simulado executado por worker separado | Compra responde antes da liquidação |
| Jobs | Persistidos no PostgreSQL | Reinício não perde pagamentos pendentes |
| Ambiente | Docker Compose: banco, init, web e worker | Subida reproduzível com um comando |
| Testes | Vitest, Supertest, Playwright e PostgreSQL real | Cobertura de domínio, HTTP, interface e concorrência |

Fixar versões compatíveis, lockfile e imagens de Node LTS/PostgreSQL 17 no bootstrap. Somente o serviço web publica porta no host. Produto e API ficam em `http://localhost:3000`. Banco e worker permanecem na rede interna.

### 2.2 Alternativas consideradas

- **Interface:** SSR recomendado; React/API oferece mais flexibilidade, mas aumenta build, contratos e integração; framework full-stack acrescenta convenções desnecessárias para o escopo.
- **Concorrência:** lock da linha do evento recomendado; `SERIALIZABLE` também é viável, mas requer retries de serialização; contador atômico de vagas duplica estado e exige manutenção em todas as transições.
- **Pagamento:** jobs no PostgreSQL recomendados; timers somente em memória perdem pendências no reinício; Redis/fila externa acrescenta infraestrutura sem necessidade neste MVP.

As decisões se complementam: um banco e serviços compartilhados simplificam reserva, edição, cancelamento, liquidação e painel.

### 2.3 Modelo de dados

| Entidade | Dados relevantes |
| --- | --- |
| Usuário | ID, nome, e-mail normalizado único, hash da senha e papel participante/organizador |
| Sessão | Identificador, usuário e expiração |
| Evento | ID, organizador, nome, início, local, lotação, preço em centavos e estado |
| Ingresso | ID, evento, participante opcional, e-mail do comprador, canal, código único, status, `checkedIn` e preço pago |
| Job de pagamento | Ingresso único, resultado do simulador, vencimento e conclusão |

- IDs são strings UUID; códigos são aleatórios, com unicidade no banco e tratamento limitado de colisão.
- Valores monetários são inteiros em centavos.
- Estados do evento: `draft`, `published`, `cancelled`.
- Estados do ingresso: `pending`, `confirmed`, `declined`, `cancelled`, `refunded`.
- `checkedIn` é informação separada, nunca um status.
- Não persistir nem registrar em logs o número completo do cartão. Persistir somente o resultado e o prazo necessários ao simulador.
- “Meus ingressos” filtra pelo participante autenticado. Não associar compras externas apenas por coincidência de e-mail.
- A API de parceiros pode consultar ingressos de qualquer canal.

## 3. Invariantes compartilhadas

### 3.1 Reserva e concorrência — R03, R05, R06 e R07

Toda compra, independentemente do canal, usa `purchaseTicket()`:

1. Validar a entrada antes de criar dados.
2. Iniciar transação em `READ COMMITTED` e bloquear a linha do evento com `SELECT FOR UPDATE`.
3. Depois de adquirir o lock, executar **outra instrução SQL** para contar `pending` e `confirmed`, usando snapshot atualizado.
4. Validar estado publicado e capacidade disponível.
5. Congelar o preço vigente no ingresso.
6. Criar ingresso `pending` e job na mesma transação.
7. Efetivar a transação e responder sem esperar o gateway.

Não combinar a contagem com a instrução que espera pelo lock, nem usar mutex de processo como proteção principal. Um `CHECK` simples não valida sozinho a ocupação agregada de outras linhas.

Compra, edição, cancelamento, liquidação e check-in seguem o mesmo protocolo de bloqueio. Ordem: **evento → ingresso → job**. Não manter transação aberta durante atraso do gateway. O worker não deve bloquear primeiro um job e depois o evento.

A edição valida início no futuro, lotação inteira mínima de um, preço positivo e lotação maior ou igual à ocupação. Mudança de preço não altera ingressos anteriores.

Registrar a fundamentação e testes no ADR de concorrência. Fontes consultadas:

- [PostgreSQL: explicit locking](https://www.postgresql.org/docs/current/explicit-locking.html).
- [PostgreSQL: transaction isolation](https://www.postgresql.org/docs/current/transaction-iso.html).

### 3.2 Gateway — R06 e R08

- Finais `0001` e `0003` aprovam; `0002`, `0004` e demais finais recusam.
- Atraso padrão: 2,5 segundos para respostas rápidas e 35 segundos para lentas, dentro das faixas do brief.
- Validar exatamente 16 dígitos antes da criação do ingresso.
- Na reserva, derivar e persistir no job somente o resultado aprovado/recusado e o vencimento calculado; nunca persistir o número completo nem seus dígitos. O job tem estado `pending`, `completed` ou `cancelled`, uma linha única por ingresso e `completedAt` para auditoria.
- Gravar vencimento usando relógio do banco; worker consulta candidatos vencidos a cada 100 ms.
- Ler candidatos sem bloquear jobs; na transação de liquidação, bloquear evento → ingresso → job e revalidar `dueAt <= clock_timestamp()`, job `pending`, ingresso `pending` e evento não cancelado. Se qualquer predicado falhar, não alterar o ingresso; finalizar como obsoleto quando ainda couber ao worker.
- Apenas ingresso ainda `pending` em evento não cancelado pode receber aprovação/recusa.
- Concluir o job na mesma transação. Reexecuções não causam novas transições.
- Reiniciar o worker retoma jobs persistidos. Não prometer prazo durante indisponibilidade do ambiente.
- Perfil explícito de testes pode acelerar atrasos; modo padrão e avaliação final usam tempos reais.
- Medir confirmação rápida em até cinco segundos, inclusive sob a carga exigida.

### 3.3 Cancelamento — R11

`cancelEvent()` cancela um evento publicado em uma transação:

- evento passa a `cancelled`;
- ingressos `pending` passam a `cancelled`;
- ingressos `confirmed` passam a `refunded`;
- ingressos `declined` permanecem assim;
- jobs dos ingressos pendentes são marcados `cancelled` na mesma transação, evitando pendências duráveis sem trabalho e tornando candidatos já lidos pelo worker inofensivos após revalidação;
- histórico de `checkedIn` pode permanecer, sem contar no painel de confirmados.

A transação termina antes da resposta ao organizador. Verificar duração inferior a dez segundos no cenário do desafio. Depois do cancelamento não editar, republicar nem vender. Respostas posteriores do gateway e processamento duplicado são operações sem efeito sobre os estados terminais.

Testar cancelamento versus liquidação nas duas ordens possíveis.

### 3.4 Painel — R12

Usar uma consulta agregada com snapshot consistente:

| Métrica | Definição |
| --- | --- |
| Confirmados | Quantidade de `confirmed`, inclusive utilizados |
| Pendentes | Quantidade de `pending` |
| Check-ins | `confirmed` com `checkedIn = true` |
| Vagas disponíveis | Lotação menos pendentes e confirmados; zero se cancelado |
| Receita | Soma de `pricePaidCents` somente dos confirmados |
| Estornados | Quantidade de `refunded` |

Após cancelamento, check-ins exibidos são zero, mesmo que o histórico de uso esteja preservado.

### 3.5 Acesso, check-in e API

- Autorizar no servidor antes de carregar/renderizar nomes, métricas ou ingressos, inclusive nas mutações.
- Filtrar consultas de organizador por `organizerId`. Não confiar na ocultação de botões.
- Cadastro público sempre cria participante; ignorar/rejeitar tentativa de atribuir outro papel.
- Sessões com `HttpOnly` e `SameSite`, regeneração no login, invalidação no logout e proteção CSRF nos formulários.
- Check-in segue exatamente a ordem e as cinco mensagens de R10. Lock torna dois usos simultâneos um sucesso e um “Ingresso já utilizado”.
- Na API, autenticar `X-Api-Key` antes de parsing/validação, inclusive com JSON malformado.
- Ordem dos erros de compra após autenticação: `422 invalid_request`, `404 event_not_available`, `409 sold_out`.
- Sucesso de compra: `202`, com ingresso `pending` e campos exatos do brief.
- Consulta inexistente: `404 ticket_not_found`. Nas três rotas, chave ausente/inválida: `401 unauthorized`.
- Listagem inclui publicados esgotados com `availableSeats = 0`; não adicionar restrição de venda por data não prevista no brief.

## 4. Features e critérios iniciais

Os identificadores abaixo serão preservados no PRD e desdobrados nos contratos verificáveis.

| Feature | Provê | Consome | Critérios iniciais |
| --- | --- | --- | --- |
| F01 — Fundação e acesso | Compose, migrations, seed, harness, sessões, papéis, autenticação de parceiro e contratos comuns | — | F01-AC01 subida/descida/seed; AC02 cadastro/login/logout; AC03 proteção e ausência de elevação de papel, R13; AC04 autenticação do parceiro |
| F02 — Criação e publicação | Criação, publicação, consultas próprias e dados-base | F01 | F02-AC01 campos/data futura, R01; AC02 nasce rascunho e publicação, R02; AC03 propriedade e URL-base, R04/R13 |
| F03 — Núcleo transacional | Reserva, ingressos, gateway, edição segura, cancelamento e interfaces compartilhadas | F01, F02 | F03-AC01 reserva, R05/R06; AC02 concorrência, R07; AC03 liquidação/liberação, R08; AC04 preço/lotação/data, R01/R03; AC05 código/projeção, R09; AC06 cancelamento, R11; AC07 recuperação/idempotência/rollback |
| F04 — Vitrine e participante | Vitrine, compra autenticada e Meus ingressos | F01, F02, F03 | F04-AC01 publicação, R02; AC02 pendência/confirmação, R06/R08; AC03 esgotado, R07; AC04 evento/status/código e isolamento, R09; AC05 cartão inválido não cria ingresso |
| F05 — API de parceiros | Três rotas do contrato fixo | F01, F02, F03 | F05-AC01 campos/status/autenticação; AC02 ordem dos erros e 202; AC03 consulta de ambos canais; AC04 disponibilidade/carga, R02/R05/R07; AC05 ciclo externo, R06/R08/R09/R11 |
| F06 — Operação do organizador | Gestão por URL, edição, cancelamento, check-in e painel | F01, F02, F03 | F06-AC01 gestão protegida, R04/R13; AC02 edição, R01/R03; AC03 check-in, R10; AC04 cancelamento, R11; AC05 painel/preço/dois canais, R12; AC06 painel cancelado, R05/R11/R12 |

F02 não implementa uma edição ou um cancelamento provisórios que ignorem ingressos. Esses serviços pertencem a F03, e sua interface de gestão a F06.

### 4.1 Grafo de dependências

O grafo abaixo mostra as 12 dependências entre provedores e consumidores. F04, F05 e F06 não dependem entre si para implementação.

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

### 4.2 Critérios cross-feature

Cada aresta deve ter pelo menos um item no contrato da feature consumidora, exercitando o provedor real.

| ID | Aresta | Comportamento verificável |
| --- | --- | --- |
| CF01 | F01 → F02 | A cria/lista/publica; B, participante e visitante não recebem dados nem operam eventos de A, R13 |
| CF02 | F01 → F03 | Compra interna associa o participante autenticado; entrada inválida não cria ingresso |
| CF03 | F02 → F03 | Rascunho não vende; publicação habilita; preço congela e lotação respeita ocupação, R01/R02/R03/R05 |
| CF04 | F01 → F04 | Cadastro/login/logout controlam compra e ingressos pessoais, R09 |
| CF05 | F02 → F04 | Rascunho não aparece; publicação altera a vitrine, R02 |
| CF06 | F03 → F04 | Pendência, confirmação, liberação na recusa, código e esgotamento aparecem na interface, R05–R09 |
| CF07 | F01 → F05 | Chave ausente/inválida prevalece nas três rotas, mesmo com corpo inválido |
| CF08 | F02 → F05 | Publicação altera listagem; rascunho/inexistente não aceitam compra, R02 |
| CF09 | F03 → F05 | Reserva real, estados, disponibilidade, cancelamento e carga obedecem ao núcleo, R03/R05–R09/R11 |
| CF10 | F01 → F06 | Lista, URL direta e todas as ações negam acesso cruzado sem dados, R13 |
| CF11 | F02 → F06 | URL própria apresenta evento, publicação e dados-base corretos, R01/R02/R04 |
| CF12 | F03 → F06 | Ingressos dos dois canais alimentam check-in, painel, preço histórico e cancelamento, R03/R05/R10–R12 |

Cenários completos que usam as três interfaces serão executados após integração da wave paralela. Isso não cria dependência circular entre suas implementações.

## 5. Política obrigatória de subagents e paralelismo

**Toda tarefa independente e isolável será delegada a subagents em paralelo.** O agente principal coordena contratos, dependências, integração e verificação; não serializa trabalhos independentes apenas por conveniência.

### 5.1 Matriz de delegação

| Momento | Subagents | Execução e isolamento |
| --- | --- | --- |
| Pesquisa inicial | Arquitetura/concorrência; pagamentos/cancelamento; rastreabilidade/processo | Paralela, somente leitura; o coordenador consolida decisões |
| Documentação, após baseline do PRD e contratos comuns | Um autor por conjunto spec/plano/contrato de feature | Paralela, cada um escreve somente sua pasta; consumidores usam baseline acordada |
| Revisão documental | Revisor de arquitetura; auditor de critérios/contratos | Paralela, somente leitura; coordenador aplica ajustes compartilhados |
| F01, F02 e F03 | Um implementador por feature | Waves sequenciais entre si; delegar subtarefas independentes quando não disputarem arquivos ou banco |
| Dentro de F01, após interfaces estabilizadas | Harness/Compose; identidade/sessões | Podem trabalhar em paralelo em worktrees próprias, com composição e dependências comuns pelo integrador |
| Dentro de F03, após protocolo transacional estabilizado | Compra/edição/cancelamento; adaptador simulador/worker | Podem trabalhar em paralelo com interfaces congeladas e ownership distinto; integrar e testar invariantes antes de aprovar F03 |
| Wave 4 | Implementador F04; implementador F05; implementador F06 | **Obrigatoriamente simultânea via subagents**, uma worktree e um PR por feature |
| Avaliação de features prontas e independentes | Um avaliador novo por feature | Paralela com ambiente, banco e evidências isolados; nunca avaliar a própria implementação |
| Correções de falhas independentes | Um subagent por causa/feature | Paralela após diagnóstico; falhas da mesma invariante ficam com um responsável |
| Fechamento | Auditor de documentos/estado/histórico; auditor de PRs/paralelismo; avaliador do produto | Auditorias paralelas em modo leitura e ambientes separados; fluxo completo do produto mantém sua ordem |

Não dividir testes e implementação que precisam evoluir juntos só para aparentar paralelismo. Cada implementador segue o ciclo teste falhando → implementação → testes passando → commit.

### 5.2 Contrato de despacho de cada subagent

O coordenador fornece um prompt autocontido com:

1. Feature/tarefa, objetivo e entregáveis.
2. Caminhos exatos do PRD, spec, plano, contrato e baseline de dependências.
3. SHA-base, branch e caminho absoluto da worktree.
4. Lista de arquivos permitidos e proibidos; ownership de testes e evidências.
5. Interfaces consumidas/providas e invariantes que não pode alterar.
6. Comandos de verificação, resultados esperados e ambiente exclusivo.
7. Restrições: não editar arquivos de outra feature, não mudar contrato comum silenciosamente, não avaliar o próprio trabalho e não fazer merge por conta própria.
8. Resposta final: resumo, arquivos, commits, verificações com evidência, pendências e necessidade de mudança de contrato.

Usar agentes especializados disponíveis para arquitetura e revisão. Implementadores devem ter capacidade de escrita; avaliadores precisam contexto novo e não herdar justificativas da sessão implementadora.

### 5.3 Isolamento e sincronização

- Trabalho de escrita simultâneo exige worktrees/branches separadas, inclusive se os arquivos parecerem distintos.
- Cada executor confirma diretório e branch antes de escrever; não reutilizar o checkout ou shell de outro agente.
- Cada suíte concorrente tem nome de projeto Compose, banco, volumes, fixtures e saída de evidências exclusivos. Evitar portas host fixas em avaliações paralelas.
- Schema, migrations compartilhadas, lockfile, scripts-base e composição da aplicação têm responsável único.
- Mudança de interface comum exige proposta ao coordenador, atualização da baseline e revalidação dos consumidores; não propagar alterações silenciosamente.
- Integração, migrations compartilhadas, resolução de conflitos e gates pós-merge permanecem sequenciais.
- O fluxo final 1–18 é uma sequência integrada; não dividir seus passos dependentes entre agentes que mutem o mesmo ambiente.

### 5.4 Paralelismo real, não apenas nomes de agentes

O coordenador deve despachar o lote de tarefas independentes de uma só vez usando suporte real a chamadas concorrentes. **Invocar um subagent, esperar sua conclusão e só então invocar outro não satisfaz a wave paralela.**

Se a ferramenta disponível bloquear chamadas ou não permitir trabalho simultâneo com isolamento, usar sessões de agentes concorrentes em worktrees separadas, via recurso equivalente da ferramenta. Se isso também não for possível, registrar o bloqueio e resolver a capacidade antes da wave; nunca declarar paralelismo que não aconteceu.

Para a Wave 4:

- iniciar trabalho real e commit exclusivo nas três branches antes de qualquer uma encerrar;
- garantir que o primeiro commit exclusivo de cada PR seja anterior ao último commit dos outros;
- conferir as seis comparações entre pares das três features;
- não usar ancestral comum, commits vazios de encenação nem timestamps alterados como prova;
- evitar rebase que descaracterize a evidência e conferir novamente após merge;
- manter os três PRs visíveis no GitHub e listar links e timeline no README.

## 6. Etapas e checkpoints

### Preparação — documentação antes de implementação

- [ ] Verificar Git, remote, acesso público e ferramenta aceita, preservando a branch atual.
- [x] Salvar este plano com política explícita de subagents.
- [ ] Consolidar PRD, decisões, interfaces, grafo e waves.
- [ ] Delegar em paralelo os seis conjuntos de spec/plano/contrato após a baseline comum.
- [ ] Revisar arquitetura e rastreabilidade em paralelo com revisores independentes.
- [ ] Garantir matriz regra → AC/CF → item do contrato → teste/evidência, cobrindo R01–R13 e as 12 arestas.
- [ ] Aprovar documentos antes de executar código.

Cada plano de feature detalhará arquivos, passos pequenos, comandos e resultados esperados. Cada contrato define ambiente, fixtures, itens observáveis e mapeamento de todos os critérios. Mocks não substituem provedores reais no aceite cross-feature.

### Wave 1 — F01

- [ ] Implementar harness, migrations, seed, sessões, papéis e contratos comuns.
- [ ] Paralelizar harness e identidade apenas após definição de interfaces e ownership.
- [ ] Rodar gates adequados ao estágio; não exigir features ausentes.
- [ ] Avaliar F01 com subagent novo, corrigir e gerar relatórios novos até aprovação.
- [ ] Integrar por PR e confirmar gates na `main`.

### Wave 2 — F02, após F01 aprovada e integrada

- [ ] Implementar criação, publicação, consultas próprias e URL-base.
- [ ] Exercitar F01 real e CF01.
- [ ] Avaliar, corrigir, aprovar e integrar por PR.

### Wave 3 — F03, após F02 aprovada e integrada

- [ ] Registrar ADRs de concorrência e jobs duráveis.
- [ ] Implementar reserva/preço/edição/cancelamento e gateway, paralelizando somente componentes isoláveis com contratos estáveis.
- [ ] Integrar e executar testes PostgreSQL reais, concorrência e disputas entre operações.
- [ ] Avaliar F03 como provedora: exigir AC01–07 e CF02/CF03 com F01/F02 reais; registrar CF06/CF09/CF12 como `BLOCKED` enquanto os consumidores ainda não existem.
- [ ] Corrigir, aprovar o checkpoint de prontidão de consumo e integrar F03 por PR; essa aprovação não equivale à aceitação cross-feature nem à conclusão global.
- [ ] Congelar os serviços comuns consumidos pela Wave 4.

### Wave 4 — F04, F05 e F06, após F03 aprovada e integrada

- [ ] Preparar três branches/worktrees e ambientes independentes.
- [ ] Despachar simultaneamente os três subagents implementadores.
- [ ] F04 altera módulo/telas de vitrine e participante; F05 altera API e testes de contrato; F06 altera gestão, check-in e painel.
- [ ] Coordenador acompanha bloqueios sem invadir ownership ou serializar desnecessariamente.
- [ ] Avaliar contratos prontos em paralelo, usando provedores reais e ambientes isolados.
- [ ] Integrar PRs sequencialmente com gates após cada merge.
- [ ] Depois da integração, avaliar CF06/CF09/CF12 com consumidores F04/F05/F06 e provedores reais; gerar relatórios independentes novos, sem sobrescrever o checkpoint ou relatórios anteriores.
- [ ] Executar itens combinados, inclusive CF12 e os dois canais, com avaliadores novos após integração quando necessário.
- [ ] Se um item obrigatório depender da integração, não marcar a feature como concluída antes dessa avaliação.
- [ ] Conferir links dos PRs e sobreposição dos commits exclusivos.

### Fechamento — integrado na `main`

- [ ] Executar gates e fluxo completo 1–18 em clone limpo e gateway padrão.
- [ ] Executar auditorias documentais e de PRs em paralelo ao avaliador do produto, sem compartilhar ambiente mutável.
- [ ] Corrigir regressões e reavaliar features afetadas, sem editar relatórios antigos.
- [ ] Conferir estado, SHA, relatórios, cobertura e todos os artefatos.
- [ ] Finalizar README, credenciais demonstrativas, endereços e decisões.
- [ ] Confirmar que tudo está na `main` e o repositório é público.

## 7. Harness e seed

| Comando previsto | Responsabilidade |
| --- | --- |
| `npm run up` | Build, banco saudável, migrations, seed e serviços saudáveis |
| `npm run down` | Encerrar serviços, redes e órfãos iniciados pelo projeto |
| `npm run gates` | Lint, tipos, testes automatizados e validação documental |
| `npm run seed` | Reexecutar seed idempotente |
| `npm run verify:acceptance` | Fluxo completo do avaliador com tempos padrão |

- Comandos-raiz usam Node e Docker Compose; não exigem `npm install` no host ou cópia manual de configuração.
- `up` falha com diagnóstico e código não zero se Docker, porta ou serviço não estiver disponível.
- `down` preserva dados; eventual reset destrutivo é outro comando.
- Gates usam projeto/banco isolados, sem portas host ou alteração dos dados do produto. Instalar Playwright e navegadores na imagem de testes.
- Cleanup em sucesso, erro e sinal; nenhum container de teste deve ficar pendurado.
- CI roda os mesmos gates. A validação estrita de conclusão documental só entra no fechamento; gates iniciais não exigem relatórios de features ainda não implementadas.

Seed proposta, somente para demonstração local:

| Papel | E-mail | Senha |
| --- | --- | --- |
| Organizador A | `organizador-a@catraca.local` | CatracaOrgA!2026 |
| Organizador B | `organizador-b@catraca.local` | CatracaOrgB!2026 |
| Participante | `participante@catraca.local` | CatracaParticipante!2026 |

Chave de parceiro demonstrativa: `catraca-local-partner-key`. Não são segredos reais.

Seed idempotente por chaves únicas, sem duplicar usuários, resetar eventos ou recriar ingressos. A seed-base pode criar somente os usuários; fixtures de eventos calculam datas futuras.

## 8. Avaliação independente e estado

1. Implementador entrega commit identificável, sem emitir aprovação.
2. Avaliador novo recebe contrato, SHA, harness, dependências e fixtures; não recebe narrativa de sucesso do implementador.
3. Avaliador exercita cada item por comando, HTTP ou efeito observável e registra esperado versus observado.
4. Reprovação volta ao implementador; correção gera commit e nova avaliação por contexto independente.

Cada relatório contém data UTC, commit avaliado, ferramenta/modelo reais, item, critério, veredito e evidência. Obter metadados reais; não inventar modelo desconhecido.

Relatórios numerados e respectivas evidências são imutáveis depois do commit de criação. SHA avaliado é o commit de código anterior ao commit que adiciona o relatório, evitando referência circular. Nunca sobrescrever relatório reprovado.

Estado planejado: feature, wave, status, commit de implementação, commit avaliado, relatório mais recente, branch e PR. Estados: `planned`, `implementing`, `awaiting_evaluation`, `changes_requested`, `approved`, `completed`.

`completed` exige aprovação integral e merge. Na entrega, todas as features devem estar concluídas, com caminhos existentes e relatório mais recente aprovado. Feature posterior que altera comportamento exige reavaliação afetada; o fluxo final continua obrigatório.

## 9. Arquivos e responsabilidades planejados

Exceto a fonte do desafio e este plano, os artefatos abaixo ainda serão criados. Caminhos são relativos à raiz do repositório.

| Caminho proposto | Responsabilidade |
| --- | --- |
| docs/PRD.md | Features, dependências, waves, AC/CF, R01–R13 e fora de escopo |
| docs/features/F01-foundation/ | Spec, plano, contrato e avaliações de F01 |
| docs/features/F02-events/ | Spec, plano, contrato e avaliações de F02 |
| docs/features/F03-ticketing/ | Spec, plano, contrato e avaliações de F03 |
| docs/features/F04-storefront/ | Spec, plano, contrato e avaliações de F04 |
| docs/features/F05-partner-api/ | Spec, plano, contrato e avaliações de F05 |
| docs/features/F06-organizer-operations/ | Spec, plano, contrato e avaliações de F06 |
| docs/project-state.json | Memória de estado e relatórios |
| docs/adr/001-concurrency.md | Invariante, estratégia SQL e evidências de concorrência |
| docs/adr/002-payment-jobs.md | Assincronismo, recuperação e cancelamento |
| AGENTS.md | Entrada, comandos, mapa, ownership e protocolo de agentes |
| .github/copilot-instructions.md | Ponte para a entrada principal dos agentes |
| README.md | Como rodar, endereços, credenciais, artefatos, PRs e decisões |
| package.json e package-lock.json | Scripts e dependências fixadas |
| tsconfig.json, Dockerfile, compose.yaml e compose.test.yaml | Build e ambientes |
| .github/workflows/gates.yml | Gates em CI |
| scripts/up.mjs, down.mjs, gates.mjs e seed.mjs | Comandos portáveis |
| scripts/verify-acceptance.mjs e validate-artifacts.mjs | Aceite integrado e auditoria |
| src/app.ts, src/server.ts e src/worker.ts | Composição e runtimes |
| src/contracts/ e src/db/ | Interfaces, migrations e seed |
| src/modules/identity/, events/ e ticketing/ | Núcleo das primeiras waves |
| src/modules/storefront/, partner/ e organizer/ | Ownership separado da wave paralela |
| src/views/ | Templates separados por área e composição comum controlada |
| tests/unit/, integration/, contract/, e2e/ e concurrency/ | Testes mapeados a critérios e fixtures isoladas |

Cada pasta de feature terá spec.md, plan.md, contract.md e evaluations/ com relatórios e evidências. Os planos detalhados devem substituir agrupamentos por caminhos exatos ao definir cada tarefa.

## 10. Verificação concreta

### Ambiente e HTTP

- Clone limpo sem dependências ou configuração local: subir, autenticar três contas, consultar API, derrubar e subir novamente.
- Porta 3000 não responde após descida; nenhum container do projeto permanece ativo. Gates também limpam seus recursos.
- Tabela completa de payloads/status das três rotas, incluindo chave ausente/inválida com corpo ruim, e-mail/campo/cartão inválido, JSON malformado, evento rascunho/cancelado/inexistente, esgotamento e ingresso inexistente.

### Concorrência e gateway

- Pelo menos dez rodadas em eventos novos com lotação cinco e trinta compras simultâneas: cinco `202`, vinte e cinco `409`, nenhum `500` inesperado.
- Verificar a ocupação nos pontos de commit instrumentados e o estado final; provar a invariante também pelo protocolo transacional, não apenas por amostragem.
- Repetir com múltiplos clientes/processos e confirmar os cinco ingressos no prazo esperado.
- Nos testes acelerados de reserva, controlar o gateway para não liberar vagas durante a rajada, evitando resultados de recusa interferirem na prova.
- Testar rollback da criação conjunta de ticket/job, redução concorrente de lotação, preço versus compra e compra versus cancelamento.
- Testar todos os finais de cartão, resposta inicial pendente, rápido em até cinco segundos, lento entre trinta e quarenta segundos, restart e processamento duplicado.
- Testar liquidação versus cancelamento nas duas ordens, deterministicamente e com atrasos reais no aceite.

### Interface, painel e acesso

- Reproduzir E1: três confirmados, nenhum pendente/check-in/vaga, receita R$ 350,00, nenhum estornado; depois check-in igual a um.
- Reproduzir E3 cancelado: zero confirmados/pendentes/check-ins/vagas/receita e um estornado, inclusive após resposta tardia.
- Cobrir confirmado já utilizado que se torna estornado.
- Reproduzir todas as mensagens de R10, ingresso de outro evento e código inválido em evento cancelado; check-in concorrente tem somente uma entrada liberada.
- Testar A, B, participante e visitante em lista, URL direta e todas as mutações, sem dados indevidos no HTML/HTTP.

### Documentos e entrega

- PRD com seis IDs, 12 arestas e CF correspondentes; R01–R13 cobertas.
- Todos os critérios mapeados a itens verificáveis, seis conjuntos completos e relatórios mais recentes aprovados.
- Estado, caminhos e commits consistentes; histórico confirma relatório/evidências sem alterações após introdução.
- PRs da wave paralela mergeados, links disponíveis e sobreposição temporal comprovada por commits exclusivos.
- Gates e fluxo completo 1–18 aprovados na `main`, em clone limpo e com gateway padrão.

## 11. Fora de escopo e estimativa

Excluir deploy, gateway real, e-mail/notificações, mobile, refinamento visual, cadastro de organizador, mais de um ingresso por compra, mapa de assentos, transferência/cancelamento pelo participante e atualização em tempo real. Não adicionar microservices, Redis ou infraestrutura externa.

| Frente | Esforço agregado estimado |
| --- | --- |
| Planejamento e contratos | 1 hora |
| F01 e F02 | 1,5–2 horas |
| F03 | 2–2,5 horas |
| F04, F05 e F06 | 2–3 horas, com execução sobreposta |
| Avaliações, correções e fechamento | 2–3 horas |

A referência de 8–12 horas não é garantia; refinar após o primeiro gate. Paralelismo reduz tempo decorrido, não elimina o esforço agregado. Se houver atraso, reduzir conveniências, nunca R07, R11, contratos ou avaliação independente.

## 12. Próximo checkpoint no baseline de 2026-11-29

Este era o checkpoint registrado no baseline: o documento estava salvo; não havia implementação, branches, commits, PRs ou testes do produto. O próximo passo previsto então era autorizar o PRD e os conjuntos de spec/plano/contrato com os subagents. Não use esse registro histórico como descrição do estado atual.
