# F01 — Fundação e acesso: especificação

**Estado:** especificação documental para implementação; este documento não afirma que o produto ou os testes existem.
**Baseline:** `d57cadd`
**Fontes normativas:** `DESAFIO.md`, `docs/PRD.md` e `docs/plano-geral.md`.

## 1. Objetivo e limites

F01 fornece a base executável local, persistência inicial, seed demonstrativa e identidade/autorização consumidas pelas demais features. Suas responsabilidades são: subir e derrubar o ambiente reproduzível; preparar schema e usuários-seed sem duplicação; autenticar participantes e organizadores; manter sessões persistentes e protegidas; impor os papéis no servidor; e validar a chave da API de parceiro antes de qualquer parsing do corpo das rotas de parceiro.

F01 não cria nem autoriza eventos por propriedade, não implementa compra ou ingresso, não implementa as três rotas de negócio do parceiro e não monta telas de gestão. Consumidores aplicam autorização de recurso: o middleware de F01 comprova a identidade e o papel; F02/F06 filtram eventos pelo identificador do organizador. F01 não eleva privilégios por cadastro, perfil enviado pelo cliente, e-mail ou identificador conhecido.

## 2. Critérios de aceite e decisões

### F01-AC01 — Ambiente, seed e gates

Em clone limpo, `npm run up` disponibiliza aplicação, banco e worker via Docker Compose, aplica migrations e executa seed idempotente; `npm run down` encerra os recursos criados pelo projeto sem apagar dados; `npm run gates` executa os gates, incluindo testes automatizados, sem requerer instalação de dependências adicionais ou serviço de dados no host. Docker, Git e Node.js LTS são os únicos pré-requisitos no host. Dependências de aplicação, PostgreSQL, ferramentas de teste e navegador de automação são fornecidos por imagens/containers Docker. A reinicialização preserva os dados e não duplica os usuários-seed.

### F01-AC02 — Identidade e sessão do participante

O cadastro público recebe nome, e-mail e senha, normaliza e torna o e-mail único e sempre cria `participant`. Login valida credenciais e regenera o identificador de sessão. A sessão fica armazenada no PostgreSQL e sobrevive à reinicialização da aplicação até expirar ou ser invalidada; logout por `POST` invalida a sessão no servidor, destrói o cookie e impede reutilização do cookie anterior. Rotas autenticadas obtêm usuário e papel exclusivamente da sessão validada.

### F01-AC03 — Papéis, autorização e R13

O papel é um valor fechado `participant | organizer`, persistido no usuário e nunca definido por entrada pública. A seed cria os organizadores; o produto não oferece cadastro público de organizador. `requireAuthenticated` e `requireOrganizer` negam requisições sem contexto válido ou sem papel autorizado antes de executar a ação protegida. Visitantes e participantes não acessam a área de organizador; organizadores autenticados recebem identidade que consumidores usam para limitar recursos próprios. A autorização de propriedade de evento permanece com F02/F06, que devem negar dados também em URL direta. Nenhuma negação pode renderizar nome, métricas ou ingressos do recurso protegido. Isso atende R13 sem confundir autenticação de papel com autorização de propriedade.

### F01-AC04 — Autenticação de parceiro

As rotas de parceiro usam middleware compartilhado que compara `X-Api-Key` com a chave demonstrativa configurada no ambiente. Chave ausente ou incorreta retorna exatamente `401` e `{"error":"unauthorized"}`. O middleware de autenticação é montado antes de qualquer parser de JSON aplicável ao prefixo `/api/partner`; JSON malformado ou corpo inválido não pode preceder nem substituir o resultado `401`. A chave é comparada em tempo constante quando ambas as strings estão disponíveis, não é exibida em respostas/logs e não é obtida do corpo.

## 3. Interfaces providas

Os nomes abaixo são contratos de módulo a implementar, não símbolos já existentes.

| Interface | Contrato |
| --- | --- |
| `AuthPrincipal` | Contexto imutável `{ userId, name, email, role }`, com `role` restrito a `participant` ou `organizer`; nunca contém hash de senha ou segredo de sessão. |
| `requireAuthenticated` | Carrega principal de sessão persistida válida. Para navegação HTML sem sessão, redireciona a `/login`; para rotas JSON protegidas, responde `401` sem executar handler. |
| `requireOrganizer` | Exige sessão válida e papel `organizer`; demais papéis recebem negação genérica sem dados protegidos. Não substitui o filtro de propriedade do consumidor. |
| `POST /signup` | Recebe apenas nome, e-mail e senha; ignora ou rejeita `role`, `organizerId` ou campo equivalente, sem elevar o papel. Sucesso cria participante e estabelece sessão. |
| `GET /login`, `POST /login` | Apresenta formulário e autentica credenciais; sucesso regenera sessão antes de associar usuário. |
| `POST /logout` | Exige CSRF válido, invalida a sessão persistida e expira o cookie; não existe logout por `GET`. |
| `partnerApiKeyAuth` | Middleware compartilhado que autentica cabeçalho antes de parsing/validação e devolve o JSON de erro fixo. F05 o instala nas três rotas. |
| `npm run up`, `npm run down`, `npm run gates` | Interface do harness, sem instalação manual no host; `up` não destrói dados e `down` encerra apenas os recursos pertencentes ao projeto. |
| Seed de identidade | Cria os dois organizadores e um participante previstos no plano geral, sem duplicar nem resetar dados de eventos/ingressos em reexecuções. |

### Interfaces que os consumidores devem usar

- **F02 / CF01:** usa `requireOrganizer` e o `AuthPrincipal.userId` real para associar propriedade. Deve provar com duas contas de organizador que a identidade de A não dá acesso a eventos de B. A checagem de propriedade é responsabilidade do consumidor.
- **F03 / CF02:** a compra interna recebe o participante autenticado via `AuthPrincipal.userId`; jamais resolve dono por e-mail informado pelo cliente. Uma requisição sem sessão válida não cria ingresso/job. A associação do ingresso é responsabilidade do consumidor.
- **F04 / CF04:** usa sessão real para controlar compra e filtra “Meus ingressos” pelo `userId`; cadastro, login, logout e sessão de outra conta não podem revelar ingressos alheios.
- **F05 / CF07:** usa `partnerApiKeyAuth` real nas três rotas. Chave inválida/ausente deve vencer parsing, validação e consulta de domínio, inclusive para JSON malformado.
- **F06 / CF10:** usa `requireOrganizer` real antes da operação e compara proprietário autenticado com o dono do evento antes de carregar/renderizar qualquer dado. A, B, participante e visitante são exercitados em lista, URL direta e ações.

Todos esses critérios cross-feature são provados pelos contratos dos consumidores contra F01 real e os demais provedores reais já integrados; substituir sessão, usuário, middleware ou serviço de F01 por mock não satisfaz CF01, CF02, CF04, CF07 ou CF10.

## 4. Decisões de segurança e persistência

### Sessões

- Armazenamento no PostgreSQL; sessão não é apenas um token assinado/autossuficiente no cookie.
- Cookie `HttpOnly`, `SameSite=Lax`, escopo mínimo e `Secure` em ambiente HTTPS; em HTTP local, `Secure` é desativado somente pela configuração de desenvolvimento.
- Regenerar ID na autenticação para impedir fixação; destruir registro no logout e expirar cookie no navegador. Nenhuma rota aceita sessão cujo registro expirou ou foi removido.
- `saveUninitialized: false` (ou semântica equivalente): visitante anônimo não ganha sessão persistida até precisar do fluxo de autenticação/CSRF. Sessões têm expiração explícita.
- Proteger todas as mutações HTML autenticadas, incluindo cadastro/login/logout, com token CSRF validado no servidor; não aceitar mutação por `GET`. API de parceiro autentica por chave e não usa sessão/cookie como substituto.

### Credenciais e seed

- Senhas recebem hash com `scrypt` e salt individual; nunca são armazenadas/logadas em claro.
- E-mail é normalizado antes da restrição única. Resposta de login não distingue e-mail inexistente de senha incorreta.
- Seed de desenvolvimento usa as credenciais demonstrativas documentadas em `docs/plano-geral.md` e no README final: organizador A, organizador B, participante e `catraca-local-partner-key`. São credenciais locais de demonstração, não segredos de produção.
- Seed usa chaves únicas e inserção idempotente (`ON CONFLICT DO NOTHING` ou equivalente). Reexecução não duplica contas, não altera dados de usuário existentes e não recria/resetta eventos ou ingressos. Segredos/credenciais configuráveis são lidos do ambiente/secret mount; não entram no Git como segredos de produção.

### Parsing e chave de parceiro

No roteamento Express, a autenticação de chave deve ser anterior ao parser de corpo das rotas parceiras. É permitido parser global para outras áreas apenas se exclui o prefixo de parceiro; alternativamente, montar o parser no router depois de `partnerApiKeyAuth`. O middleware retorna imediatamente ao negar autenticação. Teste com `Content-Type: application/json` e corpo sintaticamente malformado confirma que chave inválida produz `401`, não erro de parsing. O valor esperado vem de configuração obrigatória local/documentada; comparação não revela o valor esperado, a chave recebida ou conteúdo do corpo em logs.

## 5. Ambiente e dependências

No host há apenas Docker com Compose, Git e Node.js LTS. `npm run up` e `npm run down` coordenam containers do projeto; `npm run gates` executa dependências de teste e navegador em container, com banco isolado. Não exigir PostgreSQL, Redis, instalação global de pacotes, navegador ou `npm install` no host. Somente o serviço web publica a porta de aplicação; banco e worker permanecem na rede interna. O gateway padrão é simulado e não requer chave real.

## 6. Falhas e garantias

- Falta de Docker, porta ocupada, migration ou healthcheck malsucedido faz `up` encerrar com diagnóstico e código diferente de zero, sem afirmar sucesso parcial.
- Erro de signup por e-mail duplicado é tratado sem expor dados da conta existente; erros de credenciais são genéricos.
- Ausência de segredo da API em ambiente necessário à aplicação falha de forma explícita no bootstrap; segredo incorreto em request sempre recebe o erro fixo `401`.
- Falha de banco/sessão não deve conceder acesso por fallback permissivo. Em indisponibilidade, responder erro e negar a operação protegida.
- `down` limpa containers, rede e recursos temporários do projeto, não encerra serviços externos e não remove volumes persistentes.

## 7. Rastreabilidade

| Origem | Decisão ou interface F01 |
| --- | --- |
| F01-AC01 | Harness Docker, migrations, healthchecks, gates e seed repetível. |
| F01-AC02 | Signup de participante, login, rotação de ID, sessão PostgreSQL persistente e logout invalidante. |
| F01-AC03 / R13 | Papéis fechados, `requireOrganizer`, ausência de elevação e autorização do recurso delegada ao dono do recurso. |
| F01-AC04 | Chave do parceiro verificada antes do parsing e erro `401` fixo. |
| CF01 | Identidade de organizador consumida por F02; isolamento por proprietário exercitado com F01 real. |
| CF02 | Identidade de participante consumida por F03; nenhum ticket/job sem participante autenticado na compra interna. |
| CF04 | Sessão real de F01 controla compra e leitura de ingressos pessoais em F04. |
| CF07 | Middleware real de F01 protege as três rotas de F05 antes do parsing. |
| CF10 | Papel/sessão reais de F01 protegem a gestão F06; F06 valida propriedade antes de revelar dados. |

## 8. Fora do escopo de F01

Propriedade e CRUD de eventos; lotação, venda, gateway, worker e ingresso; telas da vitrine, check-in e painel; autorização por propriedade de evento; API de negócio do parceiro; cadastro de organizador; provedor externo de identidade; recuperação de senha por e-mail; OAuth, MFA e RBAC configurável; infraestrutura fora de Docker local.
