# Auditoria de entrega — DESAFIO.md

## Escopo e veredito

Auditoria coordenadora em 2026-12-04, GitHub Copilot / GPT-6.1 Sol (identidade declarada da sessão). Base pública inicial: `6e632341d4dee684e480f01701c282b9fe553938`. O produto F01–F06 já estava integrado, mas README/estado ainda negavam a implementação, faltavam avaliações finais e o comando de aceitação não estava publicado.

Foram incorporados o runner de aceitação existente, correções nas assertions e relatórios de avaliadores novos em contexto separado. Não houve alteração de DESAFIO.md ou de comportamento do produto. Avaliações antigas e a reprovação/bloqueio de F05 foram preservados. Os relatórios atestam os SHAs indicados, não todos os commits futuros.

**Veredito de entrega:** requisitos funcionais, documentais e de integração verificados, com as ressalvas de ferramenta/proveniência abaixo. Contratos funcionais aprovados nas seis features; 154 testes em 40 arquivos; lifecycle em clone de rede limpo aprovado; seis comparações históricas de paralelismo aprovadas. **Integração/gates na main:** aprovados em `18b0c6ea339f5bd4306f220d1163e4c73ef8ac2d`, após merge do [PR #12](https://github.com/filipe1309/fc-mba-ia-tech-challenge-catraca/pull/12). Este registro final altera somente documentação, não o código avaliado.

## Matriz dos requisitos

| Grupo | Evidência verificada |
| --- | --- |
| PRD | Seis features, provides/consumes, waves F01→F02→F03→F04/F05/F06, 12 arestas/CF01–CF12, critérios R01–R13 e fora de escopo em [PRD](PRD.md). |
| Spec/plano/contrato | Seis conjuntos em [features](features); cada contrato mapeia AC e CF. Os comandos planejados continuam identificados como tais, não são resultados. Avaliadores localizaram e executaram os testes reais equivalentes e sondas complementares, sem substituir provedores por mocks. |
| Produto/API | Fluxo 2–16 em [full-flow.test.ts](../tests/acceptance/full-flow.test.ts), PostgreSQL real, sessões/CSRF, worker padrão, compras dos dois canais, R01–R13 e erros exatos da API. |
| Harness | Clone novo sem node_modules no host; up, seed duas vezes, down, up e down novamente. Porta fechada e zero containers do projeto ao final; dados/credenciais persistidos também observados pelo avaliador independente. |
| Avaliação | Novos avaliadores sem implementação da candidata. [Método e limitações](evidence/2026-12-04-independent/method.md), seis relatórios e [reavaliação F05](features/F05-partner-api/evaluations/2026-12-04-final-c7992d9.md). |
| Estado/README | Estado reconciliado com commits reais, PRs mergeados e relatório integral mais recente de cada feature. README com comandos, endereços, credenciais, artefatos, decisões e PRs. |
| Paralelismo | PRs #7/#8/#9 mergeados, commits substantivos distintos; tabela de seis pares abaixo. |
| Ferramenta | GitHub Copilot foi aceita pelo responsável para esta execução conforme registro prévio em AGENTS.md; isto é uma exceção autorizada à lista literal de ferramentas do desafio, não uma afirmação de que Copilot esteja listado nela. |

## Execuções observadas

- Regressão RED determinística de privacidade: um UUID contendo os quatro dígitos finais disparava o detector antigo; 1 falha / 2 aprovações. Após correção: o UUID independente não acusa cartão, mas PAN completo e last4 em campo próprio continuam detectados.
- Gates do candidato `d60a1f9dd9776d1bff37c8c9c39ff4f95808877c`: lint/tipos/build aprovados, 40 arquivos / 153 testes. Gates independentes repetidos pelo avaliador, inclusive browser, concorrência PostgreSQL e aceitação com gateway padrão.
- O avaliador registrou C-14/F05 BLOCKED por faltar o avanço do mesmo relógio entre criação/publicação e listagem. A correção adicionou esse procedimento exato; não alterou contrato nem produto.
- Gates em `c7992d93fd85c962c2da4ca3ea280e3a175b0f94`: 40 arquivos / 154 testes. Outro avaliador repetiu gates e concorrência isolada; relatório F05 mais recente com **42/42 PASS**, CF07/08/09 aprovados.
- Clone HTTPS novo da branch publicada `fix/challenge-delivery`, SHA `05eac8587430adf8724bae0910f079da2deb9b78`, em pasta vazia, 2026-12-04T14:59:29Z–15:00:33Z. `CATRACA_HTTP_PORT=3197 npm run up`, GET `/health` com `{"status":"ok"}`, `npm run seed` duas vezes, `npm run down`, conexão recusada; repetir up/health/down. Resultado zero; `docker ps -aq --filter label=com.docker.compose.project=catraca-f01-6b836fd3b9` vazio. Sem instalação de dependências no host; cache de imagens Docker reutilizado, banco/volume próprios novos. Log bruto local não versionado: `/tmp/catraca-clean-lifecycle.log`; este parágrafo é resumo, não transcrição integral.
- Repetição do clone com o **Node LTS 24.11.1 / npm 11.6.2** já instalado no host, 2026-12-04T15:10:29Z–15:15:34Z: gates com 40 arquivos / 154 testes, duração 230,30 s, e ciclo up/health/seed/down/up/health/down aprovado; porta fechada e zero containers do projeto. Log local `/tmp/catraca-clean-lts.log`. Nenhuma instalação de runtime ou dependência foi necessária.
- Relatórios antigos: `git log --format='%H %aI' -- <relatorio>` mostrou exatamente um commit para cada um dos quatro relatórios existentes na base. Relatórios novos são adicionados em commits próprios, nunca sobrescritos; conferir novamente após merge.

## Verificação final na main

- SHA: `18b0c6ea339f5bd4306f220d1163e4c73ef8ac2d`, PR #12 mergeado em 2026-12-04T15:10:20Z. [CI da main](https://github.com/filipe1309/fc-mba-ia-tech-challenge-catraca/actions/runs/47361846809): success.
- `npm run gates`, host Node LTS 24.11.1, 2026-12-04T15:15:36Z–15:19:46Z: lint/tipos/build aprovados, **40 arquivos / 154 testes**, duração Vitest 228,89 s, saída zero, Compose de teste removido. Log local `/tmp/catraca-main-final-gates.log`.
- Clone HTTPS previamente criado foi atualizado/destacado exatamente no SHA da main, sem alterações locais. Com Node LTS 24.11.1, 2026-12-04T15:18:48Z–15:21:30Z: up + health, `npm run verify:acceptance` (**1 fluxo completo aprovado**, 98,32 s, worker/gateway padrão), down, up + health, down. Porta 3197 indisponível e zero containers do projeto ao final; saída zero. Log local `/tmp/catraca-clone-main.log`. Esta repetição complementa o bootstrap desde pasta vazia e a seed idempotente já observados antes.
- Após merge, todos os **11 relatórios** (históricos e novos, incluindo bloqueio F05 preservado) apareceram em exatamente um commit cada em `git log --format=%H -- <arquivo>`. Os seis pares de `implementationCommit`/`evaluatedCommit` do estado existem e são ancestrais da main; todos os caminhos de contrato/spec/plano/relatório mais recente existem.
- O repositório continua público e não havia PR de implementação pendente. Arquivos locais não rastreados do usuário foram preservados; somente containers/projetos próprios de verificação foram derrubados.

## Paralelismo da Wave 4

Fonte: `gh api repos/filipe1309/fc-mba-ia-tech-challenge-catraca/pulls/{7,8,9}/commits`, `gh pr view` e `git show --format=fuller --stat`. Não foram usados commits vazios, ancestrais compartilhados F03 nem commits de merge como limites. As listas de commits do GitHub continuam preservadas após integração; absorver branches anteriores na reconciliação não muda os commits próprios usados abaixo.

| Feature / PR | Primeiro commit próprio | UTC | Último commit substantivo próprio, sem merge | UTC |
| --- | --- | --- | --- | --- |
| F04 / [#7](https://github.com/filipe1309/fc-mba-ia-tech-challenge-catraca/pull/7) | `05f37cffb211d08cd7e0206fc6bb5e6de810e381` | 2026-11-30T18:08:41Z | `4f00d8cf3b98b21beeebdb7366c24df7fbbe94c5` | 2026-12-04T00:03:41Z |
| F05 / [#8](https://github.com/filipe1309/fc-mba-ia-tech-challenge-catraca/pull/8) | `4eb36f0c127007b8f0f675efe21f7af777549a73` | 2026-11-30T18:27:11Z | `773000eb48e4d8c71cff7e2f108f4ed59ecef564` | 2026-12-03T22:19:16Z |
| F06 / [#9](https://github.com/filipe1309/fc-mba-ia-tech-challenge-catraca/pull/9) | `c3b7142d2f8457898d223042a38834fa4a22ffb0` | 2026-11-30T18:30:12Z | `fd7058c3a340713345ef8335b09e7816dfe4a69f` | 2026-12-03T22:19:21Z |

| Comparação exigida | Resultado |
| --- | --- |
| first F04 (11-30 18:08:41Z) < last F05 (12-03 22:19:16Z) | PASS |
| first F04 (11-30 18:08:41Z) < last F06 (12-03 22:19:21Z) | PASS |
| first F05 (11-30 18:27:11Z) < last F04 (12-04 00:03:41Z) | PASS |
| first F05 (11-30 18:27:11Z) < last F06 (12-03 22:19:21Z) | PASS |
| first F06 (11-30 18:30:12Z) < last F04 (12-04 00:03:41Z) | PASS |
| first F06 (11-30 18:30:12Z) < last F05 (12-03 22:19:16Z) | PASS |

Os seis commits extremos têm diff real: validação cartão/vitrine, router parceiro, operações organizador e suas correções/testes. Merge dates: #7 2026-12-04T00:06:34Z; #8 00:18:33Z; #9 00:28:57Z. As três implementações foram integradas por PRs separados.

## Limites e ressalvas

- As primeiras execuções usaram Node 25.4.0 no host; a verificação posterior repetiu gates e lifecycle com **Node LTS 24.11.1**, fechando esse desvio de ambiente. Aplicação/testes usam containers Node 24/Playwright/PostgreSQL 17. Não se certifica toda versão de host existente.
- Os relatórios declaram ferramenta/modelo disponíveis na configuração da sessão e registram a ausência de telemetria independente do backend. Não há atribuição inventada a outro produto ou modelo histórico.
- O healthcheck do worker observa existência do processo, não um heartbeat de progresso. O processamento efetivo foi comprovado pelos testes e sondas, não somente pelo healthcheck.
- O fluxo 2–16 automatizado usa HTTP real, PostgreSQL e worker, e é complementado por testes Chromium; não se apresenta como gravação manual integral de todos os passos no navegador.
- Esta auditoria de coordenação não substitui os relatórios independentes. Alterações futuras exigem novos gates e, se mudarem comportamento, nova avaliação imutável.