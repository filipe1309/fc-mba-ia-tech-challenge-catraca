# Evidência sanitizada — reavaliação independente final F05

## Identidade e escopo

- UTC: 2026-12-04; GitHub Copilot / modelo declarado GPT-6.1 Sol, configuração explícita da sessão.
- Candidato: `c7992d93fd85c962c2da4ca3ea280e3a175b0f94`.
- Branch: `evaluation/f05-final-20261204`; worktree exclusiva `.worktrees/delivery-f05-reeval`.
- [Relatório completo dos 42 itens](../../features/F05-partner-api/evaluations/2026-12-04-final-c7992d9.md).
- Abaixo há **excertos reais sanitizados e resumos identificados**, não transcrição integral. ANSI/build progress omitidos; nenhuma chave, senha, cookie, email de comprador, código de ingresso ou número de cartão é publicado.

## Preparação e origem das evidências anteriores

Todos os comandos Git/execução exportaram `GIT_PAGER=cat PAGER=cat GH_PAGER=cat`; consultas Git usaram `git --no-pager`. O terminal inicial abriu alternate-buffer, por isso execução/leitura prosseguiu por tarefas VS Code com logs locais, sem depender de texto invisível de terminal.

```text
SETUP_UTC=2026-12-04T14:49:45Z
root branch: main
root HEAD: 6e632341d4dee684e480f01701c282b9fe553938
root pre-existing untracked entries preserved: .playwright-mcp/ .vscode/ pipefail
git --no-pager worktree add .worktrees/delivery-f05-reeval \
  -b evaluation/f05-final-20261204 c7992d93fd85c962c2da4ca3ea280e3a175b0f94
HEAD is now at c7992d9 test(f05): verify listing across shared clock advance
```

Leituras anteriores feitas nesta sessão, não execuções herdadas apresentadas como próprias:

```text
git --no-pager show 3a41e343a8b6d3d972d3a51619ff59e6f154c585:docs/features/F05-partner-api/evaluations/2026-12-04-integrated-d60a1f9.md
git --no-pager show 3a41e343a8b6d3d972d3a51619ff59e6f154c585:docs/evidence/2026-12-04-independent/execution.log
git --no-pager diff d60a1f9 c7992d93fd85c962c2da4ca3ea280e3a175b0f94 --stat
 tests/contract/partner/events-list.contract.test.ts | 25 +++++++++++++++++++++-
 1 file changed, 24 insertions(+), 1 deletion(-)
```

O relatório anterior registra 41 PASS/1 BLOCKED (C-14). Suas seções de execução **P/H** já comprovam os complementos HTTP de C-02/C-05 (POST válido sem auth, sem escritas), C-27 (compra na vitrine com sessão e consulta API exata), C-29 (email coincidente não associa ingresso) e gestão/painel dos dois canais. Elas são usadas como evidência **herdada**, autorizada pelo escopo, sobre comportamento inalterado; todos os testes de G foram lidos e reexecutados aqui.

```text
AUDIT_UTC=2026-12-04T14:55:39Z
git --no-pager diff --exit-code \
  d60a1f9dd9776d1bff37c8c9c39ff4f95808877c \
  c7992d93fd85c962c2da4ca3ea280e3a175b0f94 \
  -- src scripts compose.test.yaml Dockerfile package.json package-lock.json
PRODUCTION_HARNESS_DIFF_EXIT=0
```

## G — gates novos no candidato

Comando: `npm run gates`, cwd da worktree de avaliação. Log local de execução: `/tmp/catraca-f05-final.log` (não depende deste arquivo temporário para interpretar os excertos preservados abaixo).

```text
START_UTC=2026-12-04T14:50:21Z
c7992d93fd85c962c2da4ca3ea280e3a175b0f94
Darwin arm64
Host Node v25.4.0 / npm 11.12.1
Docker version 20.10.23, build 7155243
Docker Compose version v2.15.1
Project: catraca-f01-gates-58336-0bfa2390
> npm run lint && npm run typecheck && npm run test:container
> eslint "src/**/*.ts" "tests/**/*.ts" "scripts/**/*.mjs" eslint.config.mjs --max-warnings=0
> tsc --noEmit
> npm run build && vitest run tests --exclude '**/dist/**' --no-file-parallelism
> tsc
RUN v5.1.2 /app
PASS tests/acceptance/full-flow.test.ts (1 test) 97621ms
  proves evaluator steps 2–16 through PostgreSQL, production HTTP routes, sessions, and the default worker 97300ms
PASS tests/integration/ticketing/payment-worker.test.ts (10 tests) 36621ms
  honors default quick and slow payment windows without settling a slow job early 35039ms
PASS tests/integration/partner/real-ticketing.test.ts (6 tests) 6046ms
PASS tests/integration/partner/auth-before-body.test.ts (6 tests) 272ms
PASS tests/integration/partner/cancellation.test.ts (2 tests) 38270ms
  keeps a cancelled pending ticket terminal when a previously selected slow payment job resumes 35301ms
  exposes F03 payment approval and decline transitions in ticket status and availability 2799ms
PASS tests/contract/partner/purchase.contract.test.ts (1 test) 216ms
PASS tests/contract/partner/events-list.contract.test.ts (3 tests) 229ms
PASS tests/contract/partner/ticket-lookup.contract.test.ts (2 tests) 223ms
PASS tests/concurrency/partner-purchases.test.ts (1 test) 348ms
Test Files 40 passed (40)
Tests 154 passed (154)
Start at 14:50:40
Duration 228.90s
Own database container stopped and removed.
Own network removed.
Own test image untagged/deleted.
GATES_EXIT_CODE=0
END_UTC=2026-12-04T14:54:32Z
```

### C-14 — resumo das assertions lidas e aprovadas em G

Testemunha: [novo teste temporal](../../../tests/contract/partner/events-list.contract.test.ts#L28-L49), nome exato `keeps an event listed after the shared application clock advances past its start (C-14)`.

1. Obtém t0 e início t0+86.400.000 ms. Virtualiza **apenas Date**, mantendo timers de rede/HTTP/PostgreSQL reais.
2. `vi.setSystemTime(t0)`; cria evento F02 com capacidade 2 usando `EventsService` e `EventsRepository` reais; publica via F02 real, ambos usando o mesmo Date compartilhado.
3. GET autenticado sem query params retorna 200; evento presente com o ID criado, início esperado e duas vagas.
4. `vi.setSystemTime(t0+172.800.000)`; novo GET na mesma aplicação e banco retorna 200 e **o mesmo objeto inteiro** do evento, sem edição/UPDATE do registro.
5. `finally` restaura o relógio real. O teste seguinte verifica cinco chaves exatas e UTC em cada elemento da lista, incluindo o evento temporal que só é limpo em `afterAll`.
6. Leitura própria da consulta real F02 confirma `WHERE status = 'published' ORDER BY starts_at ASC, id ASC`, sem filtro temporal SQL escondido no relógio do PostgreSQL. Não foi necessário virtualizar o relógio do servidor de banco, que não participa de filtro temporal nessa operação.

## R — reprodução própria em outro processo e PostgreSQL

Comando: `npm run test:concurrency -- --run tests/concurrency/partner-purchases.test.ts`; log local `/tmp/catraca-f05-final-repeat.log`.

```text
START_UTC=2026-12-04T14:54:56Z
Project: catraca-concurrency-tests-58837-84b9b28e
> npm run build && ./node_modules/.bin/vitest run tests/concurrency/partner-purchases.test.ts --exclude '**/dist/**'
RUN v5.1.2 /app
PASS tests/concurrency/partner-purchases.test.ts (1 test) 451ms
Test Files 1 passed (1)
Tests 1 passed (1)
Start at 14:55:08
Duration 1.59s
Own database container stopped and removed.
Own network removed.
Own test image untagged/deleted.
REPEAT_EXIT_CODE=0
END_UTC=2026-12-04T14:55:11Z
```

**Resumo dos asserts efetivamente executados**, não impressão literal de respostas individuais: cada execução LOAD cria **dois eventos distintos F02, capacidade 5**; cada rodada envia 30 POSTs simultâneos reais e exige **exatamente 5×202, 25×409, nenhum 500/outro**. Após todas as respostas, SQL por evento exige `tickets=5,pending=5,occupied=5,jobs=5,slowJobs=5`. Não há mock de auth/eventos/compra/PG. O perfil é suíte de teste sem worker iniciado, com prazo lento padrão mantido; G executa separadamente worker/aceitação com esperas padrão reais. G e R totalizam quatro rodadas LOAD novas, além das rodadas da aceitação de G.

## Ambiente e limpeza verificados

Imagem de testes observada no build e na verificação independente: Playwright `v1.65.1-noble`, digest `sha256:1507cbfc550a63a6b7396791ca4f00df17beb56342d2447b3f106c306f525579`. A execução efêmera `docker run --rm --entrypoint node` dessa imagem retornou **v26.13.1**. O runtime de produto declarado é Node 24, não se atribui essa versão ao container de testes.

Consultas `docker ps -a`, `docker network ls` e `docker volume ls`, filtradas pelo label Compose **de cada um dos dois projetos acima**, retornaram listas vazias após a execução. Não houve remoção de recursos de outros avaliadores, porta publicada de produto, `up`, push ou merge.

Uma tentativa de criar tarefa diretamente na pasta não registrada como raiz retornou `Task not found`; a tarefa foi então criada na raiz e executada com `cd` para a worktree correta. Isso não alterou a candidata. A configuração local não rastreada `.vscode/` gerada pelas tarefas não integra o commit de avaliação. Somente o novo relatório e esta evidência são entregues; produto, testes e relatórios anteriores permanecem intactos.

## Limites e handoff

Este registro aprova F05 no candidato e fornece nova comprovação de C-14 e gates; não afirma nova execução das sondas P/H herdadas, nem ciclo de clone limpo/portas do produto nesta sessão. README, estado, histórico, integração de relatórios, merge e gates finais em `main` ficam com a coordenação e não são convertidos em falhas funcionais de F05.