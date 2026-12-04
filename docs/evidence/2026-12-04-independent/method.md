# Avaliação independente integrada — método e limites

## Identidade e isolamento

- Código avaliado: **d60a1f9dd9776d1bff37c8c9c39ff4f95808877c**; todos os provedores F01–F06 vêm desse mesmo commit.
- Branch exclusiva: `evaluation/delivery-20261204`; worktree exclusiva de avaliação, criada do SHA solicitado, sem dependências npm no host.
- Ferramenta: **GitHub Copilot**. Identidade de modelo declarada nas instruções da sessão: **GPT-6.1 Sol**. Não foi disponibilizada telemetria verificável do backend: **o modelo real de execução não pôde ser certificado independentemente**. Não foi copiada a identidade de relatórios antigos nem inferida a partir do código.
- Esta sessão foi iniciada para avaliar a candidata, não implementou a candidata e não usou aprovações anteriores como resultado próprio. Os testes foram lidos e executados novamente. Somente relatórios novos e evidências novas foram escritos; não foram alterados produto, testes, contratos, avaliações antigas, estado ou documentação de uso.
- Leitura prévia: [AGENTS.md](../../../AGENTS.md), [DESAFIO.md](../../../DESAFIO.md), [PRD](../../PRD.md), [plano geral](../../plano-geral.md), ADRs e os seis conjuntos spec/plano/contrato. A referência documental inicial não foi confundida com ausência de implementação.
- Execução de produto: 2026-12-04T13:21:14Z a 2026-12-04T13:34:20Z. Preparação começou às 13:20:13Z. Os horários de cada execução estão em [execution.log](execution.log).
- Host observado: macOS/Darwin arm64, Node 25.4.0, npm 11.12.1, Docker 20.10.23, Compose 2.15.1. **Desvio de ambiente:** o Node do host não é LTS; a aplicação executou na imagem Node 24 e os testes na imagem Playwright 1.65.1, com PostgreSQL 17-alpine. Isto não certifica o harness em um host Node LTS diferente. Nenhum pacote, navegador ou banco foi instalado no host.
- Compose produto: `catraca-f01-88f3977151`, porta publicada 3198, banco sem porta publicada. Volume próprio preservado: `catraca-f01-88f3977151_catraca-data`.
- Compose gates: `catraca-f01-gates-48224-5072468d`; repetição: `catraca-concurrency-tests-50310-84f448ad`. Cada execução teve banco próprio; ambos foram removidos pelos scripts. Não houve limpeza global de Docker nem operação em worktrees de terceiros.

## Execuções reproduzíveis

Todos os comandos de shell começaram com `export GIT_PAGER=cat PAGER=cat GH_PAGER=cat`; comandos Git usaram `git --no-pager`. O diretório corrente dos comandos abaixo é a worktree exclusiva.

1. Criar isolamento no checkout coordenador: `git --no-pager worktree add .worktrees/delivery-evaluation -b evaluation/delivery-20261204 d60a1f9dd9776d1bff37c8c9c39ff4f95808877c`.
2. Gates próprios: `npm run gates`. Resultado G: 40 arquivos / 153 testes, lint e tipos aprovados, saída zero. A aceitação padrão levou 97,090 s; não foi substituída por perfil acelerado. O runner dos testes browser é Vitest, que lança Chromium via Playwright: não se alega execução de um comando separado do runner Playwright.
3. Ambiente: `CATRACA_HTTP_PORT=3198 npm run up`. Não se executou instalação npm prévia no host.
4. As sondas [probe.mjs](probe.mjs) são artefato do avaliador, não suíte de produto. Para cada modo M: `docker compose --project-name catraca-f01-88f3977151 --file compose.yaml exec -T web node --input-type=module - M < docs/evidence/2026-12-04-independent/probe.mjs`. Substituir M pelo modo indicado abaixo; o hífen executa o conteúdo via stdin.
   - P: `prepare`; `npm run seed`; `npm run seed`; modos `verify`, `secure`; `docker compose --project-name catraca-f01-88f3977151 --file compose.yaml restart web`; modo `restart-login`.
   - C: `slow-prepare`; `docker compose --project-name catraca-f01-88f3977151 --file compose.yaml stop worker`; modos `controlled`, `slow-due`; `docker compose --project-name catraca-f01-88f3977151 --file compose.yaml start worker`; modo `slow-verify`.
   - H: `http-matrix`; `session-prepare`; mesmo comando `restart web`; `session-verify`.
   - S: ambiente novamente saudável; modo `sql-rollback`; `npm run down` e verificações de porta/containers.
5. Repetição independente R: `npm run test:concurrency -- --run tests/concurrency/partner-purchases.test.ts`, em projeto e processo novos. O único teste contém **duas rodadas de 30** contra eventos diferentes; os asserts exigem, em cada uma, exatamente 5 respostas 202 e 25 respostas 409 e cinco tickets/jobs pending persistidos. Não se confundiu uma linha de saída do runner com uma única compra.
6. D: `CATRACA_HTTP_PORT=3198 npm run down`; verificar conexão TCP a 127.0.0.1:3198 recusada; exigir vazio em `docker ps -aq --filter label=com.docker.compose.project=catraca-f01-88f3977151`; listar volume via filtro de projeto; subir novamente, modo `preserved-after-up`; derrubar e repetir os dois checks. A sonda S terminou com a mesma limpeza verificada.

As credenciais e a chave vêm da seed/config da candidata e nunca são impressas. Uma fixture privada temporária no container guarda os identificadores/cookie necessários para replay; ela não foi versionada e foi eliminada ao remover o container. Os logs publicados são **trechos relevantes transcritos/sanitizados**, com supressão explícita de progresso de build/ANSI e condensação identificada de repetições; não são apresentados como transcrições brutas integrais. Nenhuma distribuição de respostas não impressa foi inventada: ela é comprovada pelos asserts reais lidos e pelo resultado do arquivo que os executou.

## Revisão manual das assertions

Cada relatório registra teste real por nome e efeito verificado, não somente nome de arquivo ou mapeamento automático. Foram lidos todos os testes de integração, contratos, concorrência, browser e aceitação, além dos unitários. O índice de nomes auxiliou a navegação; não decidiu vereditos.

Distinções importantes:

- O teste browser de restart recria o servidor/app; a sonda H complementa com **restart real do container web e replay do mesmo cookie**. A sonda `secure` usa a opção pública `createApp({ config: { cookieSecure: true, trustProxy: true, ... } })` e `X-Forwarded-Proto: https`; não se alega certificado TLS real.
- A suíte de vitrine cria parte das fixtures externas pelo serviço F03. P/H complementam com **POST na API real**, mesmo e-mail da conta, consulta do ticket interno pela API, lista própria e check-in dos dois canais.
- A suíte de edição/painel usa compras pelo core em alguns casos. P/H complementam ambos os canais HTTP antes/depois da mudança, preços históricos e painel ativo exato (2/1/1/3, receita 250, estornos 0) e cancelado (zeros, estornos 2).
- A suíte de rollback injeta exceção de repositório e falha SQL diferida no COMMIT. S complementa com **trigger SQL real BEFORE INSERT no job**, após o INSERT do ticket, limitado ao evento próprio; o trigger/função são removidos em `finally` e uma nova reserva comprova vaga livre.
- A suíte de corridas prova ordens aos pares com sessões PG diferentes e barreiras após lock; C complementa **edição + compra + check-in** juntos. A primeira tentativa C0 falhou por uma hipótese errada da sonda sobre a fila: o segundo waiter pode bloquear atrás do primeiro. A correção foi somente na sonda: CTE recursiva em `pg_blocking_pids`. C0 está preservado e não é contado como aprovação.
- C pausa a entrega de um SELECT agregado já executado, commita edição concorrente e só então permite renderizar. A resposta é um único snapshot antigo coerente; a leitura seguinte vê o novo. Nenhum retorno agregado é fabricado, e nenhum lock SQL é substituído.
- O teste de recuperação acelerada não prova sozinho recuperação de job lento padrão; C para o processo worker antes do vencimento de um job lento, observa pending após `due_at` sem worker, reinicia o processo e verifica um único resultado terminal.
- O teste de métrica de violação **corrompe deliberadamente uma fixture** para exigir incremento. Isso não é uma violação espontânea de capacidade do produto e não foi escondido. C verifica ausência de incremento na execução normal e presença de série stale; os testes de recovery/privacidade verificam outras séries. Não se afirma que toda combinação de carga/infraestrutura possível foi provada.

## Inspeção transacional de código

Em [ticketing-repository.ts](../../../src/modules/ticketing/infrastructure/ticketing-repository.ts): `BEGIN ISOLATION LEVEL READ COMMITTED`; evento `FOR UPDATE`; count posterior em instrução separada, somente pending/confirmed; locks múltiplos ordenados por ID; seleção de candidatos sem lock do job; owner + aggregate em uma instrução. Em [ticketing-service.ts](../../../src/modules/ticketing/application/ticketing-service.ts) e [payment-worker.ts](../../../src/modules/ticketing/application/payment-worker.ts): ordem evento → ingresso → job, revalidações, rollback/commit, cancelamento e transições; nenhuma espera de gateway dentro da transação. As barreiras dos testes cercam o SQL verdadeiro. Isto é revisão manual apoiada em execução, não uma alegação de prova formal.

## Vereditos e limites de entrega

- Os seis relatórios novos avaliam **comportamento funcional da candidata** e mapeiam os 12 CF com provedores reais. `PASS` significa que as assertions e observações citadas satisfazem o item; gate verde sozinho não decide isso.
- **F05 C-14: BLOCKED**: o teste LIST usa F02 com clock passado e API no instante corrente; comprova inclusão de evento passado, mas não executa criação/publicação e avanço do mesmo relógio compartilhado conforme o procedimento obrigatório. A equivalência comportamental não dispensa o contrato. Logo **F05-AC04 e CF08 ficam BLOCKED para aprovação integral**, assim como F05; os demais 41 itens F05 estão aprovados. Total dos seis contratos: **104 PASS / 1 BLOCKED**, 11 CF integralmente aprovados e CF08 bloqueado. Nenhuma alteração de produto/teste/contrato foi feita para fechar essa lacuna.
- **Gates na main / integração final: BLOCKED nesta avaliação.** Os gates aqui são do SHA candidato, não da main; não houve push/merge nem execução do fluxo após o futuro merge. A worktree limpa não é um clone de rede novo, e houve reutilização de cache de imagens Docker, não de banco de outra execução.
- **Passo 18 — estado final: FAIL documental no SHA avaliado.** [project-state.json](../../project-state.json) ainda lista as seis features como `planned`, campos de implementação/relatório nulos e `productImplementationStarted=false`. Isso não foi usado para inferir ausência de implementação; foi observado como pendência de reconciliação documental, fora da autorização de edição desta avaliação.
- **Passo 18 — prova de paralelismo e imutabilidade histórica: BLOCKED.** Não foram auditados aqui os seis pares first/last commit dos PRs nem toda a história de todos os relatórios anteriores. Links de PR não são prova. [README.md](../../../README.md) reconhece essas pendências e não aponta estes relatórios novos; não foi alterado.
- **Modelo de backend verificável: BLOCKED como metadado de proveniência**, não como falha funcional. A identidade declarada e a limitação estão registradas explicitamente.
- Não se declara o desafio global concluído nem feature `completed` no estado. A conclusão funcional não substitui reconciliação pelo coordenador, merge, gates na main e auditoria documental/processual. Não houve defeito funcional observado nos itens contratuais aprovados.
