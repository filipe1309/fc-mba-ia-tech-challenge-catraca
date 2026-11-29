# Plano de Implementação — F01: Fundação e acesso

> **Para agentes executores:** usar `superpowers:subagent-driven-development` (recomendado) ou `superpowers:executing-plans` para executar tarefa por tarefa. As etapas usam caixas de seleção (`- [ ]`) para acompanhamento.

**Objetivo:** fornecer ambiente local reproduzível, seed idempotente, autenticação por sessão persistente, autorização por papel e middleware da chave de parceiro antes do parsing.

**Arquitetura:** monólito TypeScript com Express/EJS e PostgreSQL. Web e worker rodam em containers; dados de identidade e sessões persistem em PostgreSQL. Middleware de F01 é a fonte de principal/papel para as features consumidoras, sem assumir propriedade dos recursos delas.

**Stack:** Node.js LTS, TypeScript, Express, EJS, PostgreSQL 17, `pg`, `scrypt`, Vitest, Supertest, Playwright e Docker Compose; dependências de execução e teste são instaladas/usadas em containers.

---

## Mapa de arquivos planejados

Todos os caminhos abaixo são relativos à raiz do repositório e são alvos futuros; a presença deles não é afirmada por este plano.

| Responsabilidade | Caminhos exatos previstos |
| --- | --- |
| Scripts e comandos de harness | `package.json`, `package-lock.json`, `tsconfig.json`, `scripts/up.mjs`, `scripts/down.mjs`, `scripts/gates.mjs`, `scripts/seed.mjs` |
| Compose e imagens | `Dockerfile`, `compose.yaml`, `compose.test.yaml`, `.github/workflows/gates.yml` |
| Migrações e DB | `src/db/migrations/001_identity.sql`, `src/db/pool.ts`, `src/db/seed.ts` |
| Identidade e segurança | `src/modules/identity/password.ts`, `src/modules/identity/session-store.ts`, `src/modules/identity/auth-middleware.ts`, `src/modules/identity/csrf.ts`, `src/modules/identity/routes.ts` |
| Aplicação e ordem dos middlewares | `src/app.ts`, `src/server.ts`, `src/config.ts` |
| Testes | `tests/unit/identity/signup.test.ts`, `tests/unit/security/csrf.test.ts`, `tests/integration/identity/session.test.ts`, `tests/integration/identity/organizer-guard.test.ts`, `tests/integration/db/seed.test.ts`, `tests/contract/partner/auth-order.test.ts`, `tests/e2e/harness/restart.spec.ts` |

Arquivos comuns de bootstrap, schema e composição têm um único responsável durante integração. Feature consumidora não altera silenciosamente os contratos de `AuthPrincipal`, `requireAuthenticated`, `requireOrganizer` ou `partnerApiKeyAuth`.

### Task 0: Preparar o executor Docker para os testes

**Arquivos:**

- Criar/configurar: `package.json`, `package-lock.json`, `tsconfig.json`, `Dockerfile`, `compose.test.yaml`
- Alvo dos comandos: serviço `test` de `compose.test.yaml`

- [ ] **Etapa 1: Criar a base de configuração se ainda não existir**: `package.json`, `package-lock.json`, `tsconfig.json`, `Dockerfile` e `compose.test.yaml`, com Node.js LTS, dependências fixadas, serviço `test` e comando Vitest. Como o baseline deste repositório não contém esses arquivos, esta tarefa deve criá-los antes das tarefas de comportamento; não adicionar ainda regras de signup, sessão ou autorização.
- [ ] **Etapa 2: Validar configuração e execução do runner**

  Executar: `docker compose -f compose.test.yaml config -q && docker compose -f compose.test.yaml run --rm test npm exec vitest -- --version`

  Esperado: configuração válida e versão de Vitest impressa; este passo valida somente infraestrutura de teste, não aprovação de comportamento F01.

Os testes de comportamento das tarefas seguintes seguem o ciclo red-green: escrever teste primeiro, executá-lo e observar falha, implementar o mínimo e repetir até passar.

### Task 1: Criar testes de cadastro e impedir elevação de papel

**Arquivos:**

- Criar teste: `tests/unit/identity/signup.test.ts`
- Alvo de implementação: `src/modules/identity/routes.ts`, `src/modules/identity/password.ts`
- Alvo de suporte: `src/db/migrations/001_identity.sql`

- [ ] **Etapa 1: Escrever primeiro os testes de signup** cobrindo nome/e-mail/senha válidos, normalização e e-mail duplicado, além do campo malicioso `role: "organizer"`; o resultado de todo signup deve ser `participant`.
- [ ] **Etapa 2: Executar o alvo para confirmar falha inicial**

  Executar: `docker compose -f compose.test.yaml run --rm test npm exec vitest run tests/unit/identity/signup.test.ts`

  Esperado: falha porque rota/serviço de signup e tabela de identidade ainda não foram implementados.
- [ ] **Etapa 3: Implementar o mínimo**: schema com papel restrito a `participant | organizer`, e-mail normalizado/único, hash `scrypt` com salt individual e cadastro que não deriva papel de input público.
- [ ] **Etapa 4: Reexecutar o alvo**

  Executar: `docker compose -f compose.test.yaml run --rm test npm exec vitest run tests/unit/identity/signup.test.ts`

  Esperado: todos os casos de `tests/unit/identity/signup.test.ts` passam; hash armazenado não é a senha em claro.

### Task 2: Construir sessão persistente, rotação no login e logout invalidante

**Arquivos:**

- Criar teste: `tests/integration/identity/session.test.ts`
- Alvos de implementação: `src/modules/identity/session-store.ts`, `src/modules/identity/routes.ts`, `src/modules/identity/auth-middleware.ts`, `src/app.ts`
- Alvo de schema: `src/db/migrations/001_identity.sql`

- [ ] **Etapa 1: Escrever os testes de sessão** para login com credencial válida/inválida, rotação do cookie no login, acesso autenticado após reinício do processo mantendo o banco, logout e replay do cookie invalidado.
- [ ] **Etapa 2: Executar o teste para confirmar falha inicial**

  Executar: `docker compose -f compose.test.yaml run --rm test npm exec vitest run tests/integration/identity/session.test.ts`

  Esperado: falha nos casos de persistência, rotação e invalidação porque store/rotas ainda não existem.
- [ ] **Etapa 3: Implementar sessões PostgreSQL** com expiração, cookie `HttpOnly`/`SameSite=Lax`, `Secure` sob HTTPS, `saveUninitialized: false` (ou equivalente), rotação após login e destruição do registro no logout.
- [ ] **Etapa 4: Reexecutar o teste de sessão**

  Executar: `docker compose -f compose.test.yaml run --rm test npm exec vitest run tests/integration/identity/session.test.ts`

  Esperado: sessão válida continua depois do restart do processo; cookie anterior não autoriza após logout; um cookie anônimo não autentica.

### Task 3: Proteger operações mutáveis por CSRF e papel

**Arquivos:**

- Criar testes: `tests/unit/security/csrf.test.ts`, `tests/integration/identity/organizer-guard.test.ts`
- Alvos de implementação: `src/modules/identity/csrf.ts`, `src/modules/identity/auth-middleware.ts`, `src/app.ts`

- [ ] **Etapa 1: Escrever testes CSRF e de autorização**: POST sem token falha; token vinculado à sessão passa; `GET` não altera estado; visitante e participante não executam handler protegido por `requireOrganizer`; organizador autenticado passa pelo gate de papel.
- [ ] **Etapa 2: Confirmar falha inicial**

  Executar: `docker compose -f compose.test.yaml run --rm test npm exec vitest run tests/unit/security/csrf.test.ts tests/integration/identity/organizer-guard.test.ts`

  Esperado: falha porque token CSRF e middlewares ainda não estão montados.
- [ ] **Etapa 3: Implementar CSRF e guards** com negação antes do handler, respostas genéricas sem dados e sem rota de logout por `GET`. `requireOrganizer` valida somente papel; os consumidores ainda devem aplicar filtro de proprietário.
- [ ] **Etapa 4: Reexecutar os dois alvos**

  Executar: `docker compose -f compose.test.yaml run --rm test npm exec vitest run tests/unit/security/csrf.test.ts tests/integration/identity/organizer-guard.test.ts`

  Esperado: todos passam; testes confirmam que o handler de área organizadora não roda para visitante/participante.

### Task 4: Implementar seed de identidade repetível

**Arquivos:**

- Criar teste: `tests/integration/db/seed.test.ts`
- Alvos de implementação: `src/db/seed.ts`, `scripts/seed.mjs`, `src/db/migrations/001_identity.sql`

- [ ] **Etapa 1: Escrever teste de duas execuções** da seed e conferir exatamente dois organizadores e um participante com e-mails estáveis; incluir que dados não relacionados existentes não são apagados nem recriados.
- [ ] **Etapa 2: Confirmar falha inicial**

  Executar: `docker compose -f compose.test.yaml run --rm test npm exec vitest run tests/integration/db/seed.test.ts`

  Esperado: falha enquanto seed/schema ainda não existem.
- [ ] **Etapa 3: Implementar inserção idempotente** com conflito por e-mail normalizado sem duplicar ou resetar usuários existentes; criar somente identidade-seed, sem eventos nem ingressos. As credenciais de demonstração seguem `docs/plano-geral.md` e o README final.
- [ ] **Etapa 4: Reexecutar o teste**

  Executar: `docker compose -f compose.test.yaml run --rm test npm exec vitest run tests/integration/db/seed.test.ts`

  Esperado: duas execuções terminam sem erro, sem contas duplicadas e sem apagar outros registros.

### Task 5: Autenticar chave parceira antes do parser de corpo

**Arquivos:**

- Criar teste: `tests/contract/partner/auth-order.test.ts`
- Alvos de implementação: `src/modules/identity/auth-middleware.ts`, `src/app.ts`, `src/config.ts`

- [ ] **Etapa 1: Escrever o teste de ordem** montando o middleware de F01 com parser JSON e router de teste; enviar corpo malformado sem chave, com chave errada e com chave válida. Sem/inválida deve retornar `401 {"error":"unauthorized"}` antes do parser; chave correta deve avançar ao parser e falhar como JSON inválido.
- [ ] **Etapa 2: Confirmar falha inicial**

  Executar: `docker compose -f compose.test.yaml run --rm test npm exec vitest run tests/contract/partner/auth-order.test.ts`

  Esperado: falha porque `partnerApiKeyAuth` ainda não existe ou ainda está depois do parser.
- [ ] **Etapa 3: Implementar middleware e montagem ordenada**: carregar segredo de configuração, comparar sem revelar valores, responder erro fixo e montar middleware antes de parser no prefixo `/api/partner`. Não registrar cabeçalho, segredo nem corpo.
- [ ] **Etapa 4: Reexecutar o teste de ordem**

  Executar: `docker compose -f compose.test.yaml run --rm test npm exec vitest run tests/contract/partner/auth-order.test.ts`

  Esperado: as três situações têm respostas distintas conforme o contrato e a chave ausente/inválida nunca é substituída por erro de parsing.

### Task 6: Fechar bootstrap, reinício, descida e gates

**Arquivos:**

- Criar testes: `tests/e2e/harness/restart.spec.ts`
- Alvos de implementação: `package.json`, `package-lock.json`, `tsconfig.json`, `Dockerfile`, `compose.yaml`, `compose.test.yaml`, `.github/workflows/gates.yml`, `scripts/up.mjs`, `scripts/down.mjs`, `scripts/gates.mjs`, `scripts/seed.mjs`, `src/server.ts`, `src/config.ts`

- [ ] **Etapa 1: Escrever teste de harness**: subir do estado sem containers, aguardar healthcheck, validar login-seed, reiniciar preservando sessão persistente e seed sem duplicação, derrubar e confirmar que a porta web e containers do projeto não respondem/permanecem ativos.
- [ ] **Etapa 2: Confirmar falha inicial**

  Executar: `docker compose -f compose.test.yaml run --rm test npm exec vitest run tests/e2e/harness/restart.spec.ts`

  Esperado: falha porque scripts e composição ainda não existem.
- [ ] **Etapa 3: Implementar harness Docker-only**: `up` constrói, aguarda banco, aplica migrations e seed, inicia web/worker; `down` remove containers e rede sem apagar volumes; `gates` roda lint, tipos e testes em ambiente containerizado, limpando recursos no sucesso e na falha. Não exigir `npm install` no host.
- [ ] **Etapa 4: Rodar alvo e gates completos**

  Executar: `docker compose -f compose.test.yaml run --rm test npm exec vitest run tests/e2e/harness/restart.spec.ts`

  Esperado: teste de reinício e limpeza passa; depois `npm run gates` passa e não deixa containers de teste.
- [ ] **Etapa 5: Commit da feature aprovada**

  Executar: `git add package.json package-lock.json tsconfig.json Dockerfile compose.yaml compose.test.yaml .github/workflows/gates.yml scripts/up.mjs scripts/down.mjs scripts/gates.mjs scripts/seed.mjs src/db/migrations/001_identity.sql src/db/pool.ts src/db/seed.ts src/modules/identity/password.ts src/modules/identity/session-store.ts src/modules/identity/auth-middleware.ts src/modules/identity/csrf.ts src/modules/identity/routes.ts src/app.ts src/server.ts src/config.ts tests/unit/identity/signup.test.ts tests/unit/security/csrf.test.ts tests/integration/identity/session.test.ts tests/integration/identity/organizer-guard.test.ts tests/integration/db/seed.test.ts tests/contract/partner/auth-order.test.ts tests/e2e/harness/restart.spec.ts && git commit -m "feat(f01): add foundation and access"`

  Esperado: o commit contém somente os arquivos implementados/testados de F01 e passa nos gates. A integração ao branch principal ocorre por PR depois da avaliação independente, não nesta tarefa documental.

## Integração e evidência cross-feature

Consumidores implementam testes de contrato após sua integração e usam PostgreSQL, usuário, sessão e middleware reais de F01, não mocks:

- CF01: F02, `tests/contract/events/f01-access.contract.test.ts` — A e B reais; identidade de A só pode operar recursos próprios; participante/visitante são negados.
- CF02: F03, `tests/contract/ticketing/f01-participant.contract.test.ts` — participante autenticado é associado à compra interna e ausência de sessão não cria ingresso/job.
- CF04: F04, `tests/contract/storefront/f01-session.contract.test.ts` — signup/login/logout e isolamento de “Meus ingressos” com sessões reais.
- CF07: F05, `tests/contract/partner/f01-api-key.contract.test.ts` — middleware real antes das três rotas, incluindo corpo inválido.
- CF10: F06, `tests/contract/organizer/f01-access.contract.test.ts` — papel e sessão reais, lista/URL/ações e nenhum dado de outro organizador exposto.

Os arquivos acima são destinos previstos dos contratos das features consumidoras; não são alegados como existentes neste baseline. CF01/CF02/CF04/CF07/CF10 ficam pendentes até respectivos provedores e consumidores estarem integrados e avaliados.
