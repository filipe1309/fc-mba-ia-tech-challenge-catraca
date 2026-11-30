# Avaliação independente — F01 Fundação e acesso

- **Veredito geral:** NÃO APROVADA — avaliação parcial; não foi observado item com `FAIL`, mas há requisito não avaliado e critérios cross-feature pendentes.
- **SHA avaliado (código, imutável):** `ce7a88b16998e18d9901a89c284b130003d12ae5`
- **Data/hora UTC do fechamento do relatório:** `2026-11-30T00:07:39Z`
- **Ferramenta/modelo reais:** GitHub Copilot / GPT-6 Luna
- **Branch de avaliação:** `evaluation/f01-foundation-2026-11-29`
- **Worktree isolada:** `.worktrees/f01-evaluation-2026-11-29`
- **Contrato:** `docs/features/F01-foundation/contract.md`
- **Escopo de escrita:** somente este novo relatório; nenhum arquivo de produto, estado do projeto ou branch do implementador foi alterado.

## Ambiente e isolamento

- macOS; Docker Engine `20.10.23`; Docker Compose `v2.15.1`; Node.js host `v25.9.0`; npm `11.12.1`.
- Os containers de aplicação foram construídos a partir de `node:24-bookworm-slim`; o serviço de banco usa `postgres:17-alpine`.
- Porta `3000` já estava ocupada antes da execução. `npm run up` foi executado em `CATRACA_HTTP_PORT=3101`, livre na verificação prévia.
- Projeto Compose isolado da worktree: `catraca-f01-25a3648cc5`; volume exclusivo observado: `catraca-f01-25a3648cc5_catraca-data`.
- A worktree foi criada a partir do SHA solicitado. Estado inicial limpo, branch de avaliação independente e `HEAD` confirmado igual ao SHA completo.
- **Desvio da pré-condição:** o Node.js do host era `v25.9.0`, não LTS. O harness e os gates foram executados com sucesso nesse ambiente, mas compatibilidade específica com host Node LTS não foi verificada.
- Senhas, cabeçalhos, chaves, cookies, IDs de sessão, tokens CSRF, hashes e corpos de credenciais foram omitidos. Os resultados abaixo contêm somente status, atributos booleanos e contagens não sensíveis.

## Matriz de vereditos

| Item | Critério(s) | Veredito | Evidência observada / limite |
|---|---|---|---|
| F01-T01 — Bootstrap, seed, gates e down | F01-AC01 | **PASS (com desvio de ambiente)** | `npm run gates` terminou com código zero: lint, typecheck, build e 7 arquivos/10 testes passaram. `CATRACA_HTTP_PORT=3101 npm run up` terminou com código zero; `/health` respondeu HTTP 200 `{"status":"ok"}` e DB/web/worker ficaram healthy. Duas execuções de `npm run seed` terminaram com código zero; PostgreSQL mostrou exatamente 2 `organizer`, 1 `participant`, total 3 usuários seed. `npm run down` terminou com código zero; nenhum container do projeto permaneceu, a porta 3101 ficou sem listener e health retornou `000`/indisponível. O volume de dados permaneceu presente. Node host não LTS, conforme desvio acima. Não havia tabela de eventos/ingressos no schema F01 para provar preservação de dados desses domínios; o teste de seed nos gates preservou uma identidade preexistente não-seed. |
| F01-T02 — Signup sem elevação | F01-AC02, F01-AC03/R13 | **PASS** | Signup real com token CSRF retornou 303 e estabeleceu sessão. Requisição incluiu `role=organizer` e `organizerId` arbitrário; consulta PostgreSQL confirmou papel persistido `participant` e e-mail normalizado. `npm run gates` também passou os testes de signup que verificam hash não em claro, verificação de senha e duplicidade normalizada. Submissão sem CSRF retornou 403. Valores enviados foram omitidos. |
| F01-T03 — Sessão, CSRF e logout | F01-AC02, F01-AC03/R13 | **NOT EVALUATED (parcial)** | No HTTP local, login retornou 303, ID de sessão mudou, cookie tinha `HttpOnly` e `SameSite=Lax`; sem CSRF, mutação foi 403. Sessão PostgreSQL permaneceu após `docker compose stop web`/`start web`; serviço recuperou health e logout com CSRF após restart retornou 303, expiou cookie e removeu registro da sessão. O teste de integração dos gates confirmou replay do cookie em rota protegida como 401 e `GET /logout` como 404. **O atributo `Secure` sob HTTPS não foi exercitado** porque a avaliação foi HTTP local; portanto o item composto não pode receber PASS integral. |
| F01-T04 — Guard de organizador / R13 | F01-AC03 | **PASS para o guard de papel** | Teste de integração em `npm run gates` usou PostgreSQL e seed reais: visitante recebeu 401, participante 403, organizador autenticado 200; o marcador do handler permaneceu zero para as negações e só incrementou para organizador. Corpos de negação não revelaram identidade protegida. A autorização de propriedade de evento pertence aos consumidores e não foi aprovada por este item isolado. |
| F01-T05 — Ordem da chave de parceiro | F01-AC04 | **PASS** | No servidor ativo, POST com JSON malformado e chave ausente/inválida retornou exatamente HTTP 401 e `{"error":"unauthorized"}`; com a chave configurada, avançou ao parser e retornou HTTP 400 `{"error":"invalid_json"}`. Contagem de ocorrências da chave nos logs do web: 0. O teste de contrato também passou nos gates. A chave não está reproduzida neste relatório. |
| CF01 — F01 → F02 | — | **NOT EVALUATED** | Dependência F02 e alvo `tests/contract/events/f01-access.contract.test.ts` ausentes no SHA avaliado. |
| CF02 — F01 → F03 | — | **NOT EVALUATED** | Dependência F03 e alvo `tests/contract/ticketing/f01-participant.contract.test.ts` ausentes no SHA avaliado. |
| CF04 — F01 → F04 | — | **NOT EVALUATED** | Dependência F04 e alvo `tests/contract/storefront/f01-session.contract.test.ts` ausentes no SHA avaliado. |
| CF07 — F01 → F05 | — | **NOT EVALUATED** | Dependência F05 e alvo `tests/contract/partner/f01-api-key.contract.test.ts` ausentes no SHA avaliado. O teste isolado de middleware F01 em T05 não substitui CF07 nas três rotas reais do consumidor. |
| CF10 — F01 → F06 | — | **NOT EVALUATED** | Dependência F06 e alvo `tests/contract/organizer/f01-access.contract.test.ts` ausentes no SHA avaliado. |
| F01-T06 | — | **NOT APLICÁVEL / não definido** | O procedimento §3 do contrato lista F01-T01 a F01-T05; não há procedimento F01-T06 descrito para executar. |

## Registros de execução por item

Os horários individuais não foram capturados junto a cada invocação. Para não inventá-los, cada registro informa a data UTC da sessão; o horário UTC de fechamento do relatório consta no cabeçalho. As evidências observadas estão resumidas nas referências internas indicadas.

### F01-T01 — Bootstrap, seed, gates e down

- `item_id`: F01-T01; `criterion_ids`: F01-AC01.
- `evaluated_sha`: `ce7a88b16998e18d9901a89c284b130003d12ae5`; `timestamp_utc`: 2026-11-30 (horário individual não capturado); `tool_model`: GitHub Copilot / GPT-6 Luna.
- `environment`: macOS host, Docker 20.10.23, Compose 2.15.1, Node host 25.9.0, app Node 24, PostgreSQL 17-alpine; projeto Compose isolado `catraca-f01-25a3648cc5`.
- `fixture`: volume/banco Compose recém-criados para esta worktree; sem senha ou credenciais exibidas.
- `command_or_action`: `npm run gates`; `CATRACA_HTTP_PORT=3101 npm run up`; health e `docker compose ps`; `npm run seed` duas vezes; consultas SQL agregadas; `npm run down`; verificação de containers, porta e volume.
- `expected`: gates/up/seed/down com código zero; DB/web/worker saudáveis; três identidades seed sem duplicação; down deixa serviços indisponíveis e não remove volume.
- `observed`: todos os comandos retornaram zero; 7 arquivos/10 testes passaram; health 200; DB/web/worker healthy; seed 2 organizers + 1 participant; zero containers após down; volume presente; porta encerrada.
- `verdict`: PASS com desvio de pré-condição Node host não LTS.
- `evidence_ref`: [evidências sanitizadas](#evidencias-sanitizadas).
- `notes`: não havia dados de eventos/ingressos no schema F01 para testar preservação desses domínios.

### F01-T02 — Signup sem elevação

- `item_id`: F01-T02; `criterion_ids`: F01-AC02, F01-AC03/R13.
- `evaluated_sha`: `ce7a88b16998e18d9901a89c284b130003d12ae5`; `timestamp_utc`: 2026-11-30 (horário individual não capturado); `tool_model`: GitHub Copilot / GPT-6 Luna.
- `environment`: web e PostgreSQL Compose reais, endpoint local HTTP na porta 3101.
- `fixture`: conta de avaliação inédita; requisição continha campos de papel/proprietário forjados; valores de e-mail/senha omitidos.
- `command_or_action`: GET `/signup`, POST formulário com CSRF e campos extras; consulta somente papel e e-mail normalizado; POST de controle sem CSRF.
- `expected`: signup válido cria participant independentemente de campos extras, normaliza e-mail, cria sessão; mutação sem CSRF é negada.
- `observed`: válido HTTP 303, papel `participant`, sessão estabelecida; submissão sem CSRF HTTP 403; testes de gates confirmam hash não em claro/verificável e unicidade normalizada.
- `verdict`: PASS.
- `evidence_ref`: [evidências sanitizadas](#evidencias-sanitizadas).
- `notes`: nenhuma credencial ou valor de formulário foi incluído.

### F01-T03 — Sessão, CSRF e logout

- `item_id`: F01-T03; `criterion_ids`: F01-AC02, F01-AC03/R13.
- `evaluated_sha`: `ce7a88b16998e18d9901a89c284b130003d12ae5`; `timestamp_utc`: 2026-11-30 (horário individual não capturado); `tool_model`: GitHub Copilot / GPT-6 Luna.
- `environment`: web e PostgreSQL Compose reais; HTTP local; processo web reiniciado no mesmo projeto isolado.
- `fixture`: sessão de participante seed; cookie, ID e CSRF omitidos.
- `command_or_action`: login; comparação booleana do ID pré/pós; consulta de presença da sessão no PostgreSQL; stop/start web; health; logout pós-restart; teste de replay e `GET /logout` na suíte integrada.
- `expected`: rotação no login, cookie protegido, sessão persistida no restart, CSRF obrigatório, logout revoga sessão/cookie e GET não encerra sessão.
- `observed`: ID rotacionado; HttpOnly/SameSite=Lax presentes; sessão preservada no PostgreSQL após restart; logout pós-restart HTTP 303, cookie expirado e linha removida; suíte confirma replay protegido 401 e GET 404; POST sem CSRF 403.
- `verdict`: NOT EVALUATED integralmente; ramo Secure sobre HTTPS não testado.
- `evidence_ref`: [evidências sanitizadas](#evidencias-sanitizadas).
- `notes`: Secure em HTTPS exige ambiente TLS, não configurado nesta avaliação local.

### F01-T04 — Guard de organizador / R13

- `item_id`: F01-T04; `criterion_ids`: F01-AC03/R13.
- `evaluated_sha`: `ce7a88b16998e18d9901a89c284b130003d12ae5`; `timestamp_utc`: 2026-11-30 (horário individual não capturado); `tool_model`: GitHub Copilot / GPT-6 Luna.
- `environment`: teste de integração nos containers de `npm run gates`, usando PostgreSQL e seed reais.
- `fixture`: visitante, participant seed e organizer seed; credenciais omitidas.
- `command_or_action`: execução do teste `tests/integration/identity/organizer-guard.test.ts` dentro de `npm run gates`; observação do status e contador do handler.
- `expected`: visitante/participante negados antes do handler sem dados; organizer autenticado atravessa o gate de papel.
- `observed`: 401/403 com contador zero para visitante/participant; organizer recebeu 200 e contador incrementou uma vez.
- `verdict`: PASS para autenticação/papel de F01.
- `evidence_ref`: [saída dos gates](#gates).
- `notes`: autorização de propriedade de evento permanece não avaliada nos consumidores.

### F01-T05 — Ordem da chave de parceiro

- `item_id`: F01-T05; `criterion_ids`: F01-AC04.
- `evaluated_sha`: `ce7a88b16998e18d9901a89c284b130003d12ae5`; `timestamp_utc`: 2026-11-30 (horário individual não capturado); `tool_model`: GitHub Copilot / GPT-6 Luna.
- `environment`: servidor web Compose real e teste de contrato nos gates.
- `fixture`: endpoint de prova sob `/api/partner`; JSON malformado; chave ausente, inválida e configurada; valores omitidos.
- `command_or_action`: três POSTs com corpo `{`; conferência agregada de logs para a chave configurada.
- `expected`: chave ausente/inválida retorna exatamente 401 e JSON fixo antes do parser; chave válida avança ao parser; nenhum segredo vai a logs.
- `observed`: ausente/inválida HTTP 401 `{"error":"unauthorized"}`; configurada HTTP 400 `{"error":"invalid_json"}`; zero ocorrências da chave em logs.
- `verdict`: PASS.
- `evidence_ref`: [evidências sanitizadas](#evidencias-sanitizadas).
- `notes`: isto não substitui CF07 nas três rotas reais do consumidor F05.

### Cross-feature CF01, CF02, CF04, CF07 e CF10

- `evaluated_sha`: `ce7a88b16998e18d9901a89c284b130003d12ae5`; `timestamp_utc`: 2026-11-30 (horário individual não capturado); `tool_model`: GitHub Copilot / GPT-6 Luna.
- `expected`: executar cada contrato consumidor com provedores reais integrados, conforme o contrato F01.
- `observed`: os cinco paths contratuais especificados estão ausentes neste SHA; não foi executado teste cross-feature nem inferido resultado.
- `verdict`: NOT EVALUATED para cada CF.
- `evidence_ref`: [matriz de vereditos](#matriz-de-vereditos).
- `notes`: dependências F02/F03/F04/F05/F06 ainda não integradas no SHA avaliado.

## Comandos e ações executados

Comandos executados na worktree independente e SHA indicado:

1. `git status --short --branch`; `git rev-parse HEAD`; `git worktree add -b evaluation/f01-foundation-2026-11-29 .worktrees/f01-evaluation-2026-11-29 ce7a88b16998e18d9901a89c284b130003d12ae5`.
2. `npm run gates`.
3. `CATRACA_HTTP_PORT=3101 npm run up`.
4. `curl` em `http://127.0.0.1:3101/health`; `docker compose --project-name catraca-f01-25a3648cc5 -f compose.yaml ps`.
5. `npm run seed` duas vezes; consultas SQL somente para papéis/contagens de seed, totais de usuários/sessões e inventário de tabelas.
6. Ações HTTP contra o web e PostgreSQL Compose: GET de formulário; POST de signup/login/logout; CSRF ausente/válido; papel forjado; inspeção booleana dos atributos do cookie; rotação de ID; existência/remoção da linha de sessão. Os valores sigilosos não foram impressos nem copiados para as evidências.
7. `docker compose --project-name catraca-f01-25a3648cc5 -f compose.yaml stop web` e `start web`; health verificado após a retomada; sessão e token CSRF da sessão anterior usados para validar logout depois do restart.
8. POST com corpo JSON malformado para a rota de prova `/api/partner/probe`, variando chave ausente, inválida e configurada; conferência agregada de logs para ocorrência do valor de chave (resultado zero, valor omitido).
9. `npm run down`; `docker ps -a` filtrado pelo projeto; `docker volume ls` filtrado pelo volume exclusivo; `curl` de health e `lsof` da porta 3101.
10. Verificação de ausência dos cinco alvos contratuais cross-feature e de `git status` no SHA de avaliação.

## Evidências sanitizadas

### Gates

```text
npm run gates: exit 0
lint: exit 0
 typecheck: exit 0
 build: exit 0
Test Files  7 passed (7)
Tests       10 passed (10)
```

### Compose, seed e encerramento

```text
up: exit 0
DB: healthy
web: healthy, host port 3101
worker: healthy
GET /health: HTTP 200; {"status":"ok"}
seed #1: exit 0
seed #2: exit 0
seed PostgreSQL counts: organizer=2, participant=1, total users=3
partner-key occurrences in web logs: 0
down: exit 0
project containers remaining: 0
volume retained: yes
GET /health after down: HTTP 000 / unavailable
listener on port 3101 after down: none
```

### Fluxos observados

```text
signup with CSRF and forged role fields: HTTP 303; persisted role=participant
signup without CSRF: HTTP 403
login: HTTP 303; session ID rotated; HttpOnly=true; SameSite=Lax=true
session row before web restart: present
web health after stop/start: healthy
session row after web restart: present
logout with prior session CSRF after restart: HTTP 303; cookie expired=true
session row after logout: absent
missing partner key + malformed JSON: HTTP 401; {"error":"unauthorized"}
wrong partner key + malformed JSON: HTTP 401; {"error":"unauthorized"}
configured partner key + malformed JSON: HTTP 400; {"error":"invalid_json"}
```

## Conclusão

A evidência executada sustenta F01-T01, T02, T04 (guard de papel) e T05. Não houve falha observada nesses itens. F01-T03 permanece parcialmente **não avaliado** pelo ramo HTTPS/`Secure`; o ambiente host também divergiu da pré-condição Node LTS. Os cinco CF continuam **não avaliados** por ausência dos consumidores e alvos no SHA. Portanto, este relatório **não aprova F01 integralmente** nem autoriza marcar a feature como concluída. A worktree de avaliação manteve o volume Compose de dados por desenho; o `down` foi observado sem apagar esse volume.
