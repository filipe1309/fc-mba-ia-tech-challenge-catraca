# F02 — Criação e publicação de eventos: contrato de avaliação

**Feature:** F02 — Criação e publicação de eventos
**Critérios do PRD:** F02-AC01, F02-AC02, F02-AC03.
**Critério cross-feature coberto aqui:** CF01 (F01 → F02).
**Fonte normativa:** [`DESAFIO.md`](../../../DESAFIO.md), R01, R02, R04 e R13; [`docs/PRD.md`](../../PRD.md).
**Estado do artefato:** plano de avaliação; não é relatório, não afirma implementação/testes existentes e não contém vereditos.

## 1. Ambiente requerido

1. Clone limpo da branch/commit que o avaliador está avaliando; anotar SHA completo antes de iniciar. Ambiente da aplicação iniciado pelos comandos do README: `npm run up`, `npm run down` e `npm run gates`. No baseline `d57cadd`, esses comandos/harness ainda são planejados e não se afirma que estejam presentes.
2. Docker e Docker Compose, Git e Node.js LTS no host; banco e dependências da aplicação/testes executam nos containers. Web local em `http://localhost:3000`; sem chave de pagamento real ou gateway externo.
3. Rodar `npm run up` em base de teste limpa e confirmar saúde da aplicação, PostgreSQL e carga idempotente de usuários antes de avaliar. Reutilizar o mesmo ambiente durante a sequência, sem reinicializar o banco entre criação e publicação. Ao terminar, executar `npm run down`.
4. F01 deve fornecer login/logout real, papéis, sessões protegidas, seed idempotente e principal de identidade com ID persistido. O avaliador anota os IDs internos dos usuários A e B pela evidência de seed/banco; não injeta identidade simulada nos requests.
5. E-mail/senha seed de referência estabelecidos no plano geral: A `organizador-a@catraca.local` / `CatracaOrgA!2026`; B `organizador-b@catraca.local` / `CatracaOrgB!2026`; participante `participante@catraca.local` / `CatracaParticipante!2026`. Visitante: sessão anônima sem conta. Se README/seed integrado tiver credenciais diferentes, prevalece a credencial publicada na revisão avaliada; registrar qual foi usada e não inventar uma identidade alternativa.
6. Sessões isoladas em contextos separados de navegador/HTTP para A, B, participante e visitante; habilitar captura de URL, status/resposta, HTML visível e alterações de estado. Tokens CSRF são obtidos do formulário como um usuário normal, não desativados.

## 2. Fixtures

| Identidade | Origem | Uso |
| --- | --- | --- |
| Organizador A | Conta seed de organizador, autenticada por e-mail/senha | Criar e publicar evento `E-A`; dono esperado é o ID real de A. |
| Organizador B | Outra conta seed de organizador, sessão independente | Verificar isolamento em lista, URL direta e POST de publicação sobre `E-A`. |
| Participante | Conta seed com papel `participant`, sessão própria | Confirmar que não acessa a área de organização nem dados de `E-A`. |
| Visitante | Contexto sem cookie/sessão | Confirmar proteção de rota e ausência de dados de `E-A`. |
| `E-A` | Criado durante o contrato por A; nome único com prefixo `F02-Contrato-EA-` seguido do horário UTC da execução no formato `YYYYMMDDTHHmmssZ`; início pelo menos 48h no futuro; local `Sala F02`; capacidade 2; preço R$ 100,00 | Começa `draft`; permanece o mesmo ID ao publicar; não é preseedado. |

Usar horário UTC atual do sistema como base para nome único e data futura. Registrar `eventId`, `organizerId` de A e de B e URL copiada de `E-A`. Não remover/alterar o evento no meio dos itens; repetir avaliação em banco limpo.

## 3. Interface observável e regras de comparação

- Área de gestão: `GET /organizer/events`, `GET /organizer/events/new`, `POST /organizer/events`, `GET /organizer/events/{eventId}` e `POST /organizer/events/{eventId}/publish`. Para POST, usar sessão e token CSRF obtidos da UI. A criação aceita nome, início ISO-8601 com offset, local, lotação e preço decimal em reais.
- URL própria de gestão de E-A: `/organizer/events/{eventId}`. A presença do ID no path não concede autorização.
- Vitrine: `GET /events`; recebe somente eventos publicados/não cancelados. Listagem da API de parceiros `GET /api/partner/events` é interface de F05, e só é usada quando esse consumidor estiver integrado. F02 não fornece `availableSeats`; esse campo é composto pelo núcleo F03.
- Projeção pública de F02 contém `id`, `name`, `startsAt`, `venue` e `priceCents`; evento completo contém também `organizerId`, `capacity`, `status`, `createdAt` e `updatedAt`. Confirmar valores em UI/response e, quando a interface não expuser todos os campos, no registro persistido do PostgreSQL do ambiente de teste.
- Erro de validação: formulário continua sem evento persistido e indica o(s) campo(s) inválido(s). Erros de autorização nunca contêm nome, local, preço, capacidade, métricas ou ingressos do evento.
- Acordo de acesso: visitante em rota protegida é redirecionado para login; participante recebe `403`; organizador não proprietário recebe `404`, igual ao evento inexistente. Nenhum desses resultados deve alterar `E-A`.

## 4. Itens verificáveis

### F02-01 — criação, campos e validação (F02-AC01, R01)

**Ação:** autenticado como A, enviar pela UI um evento válido com nome, início futuro, local, lotação 2 e preço R$ 100,00. Conferir a tela/registro: UUID novo, `organizerId` igual ao ID da sessão A, início equivalente ao offset informado, `capacity=2`, `priceCents=10000`, `status=draft`. Em seguida submeter cada caso inválido em evento separado: nome/local vazio; início passado; data sem offset/formato inválido; capacidade 0, negativa ou fracionária; preço 0, negativo, não numérico ou com mais de duas casas.

**Esperado:** evento válido é criado como rascunho, dados são normalizados e valores monetários não sofrem arredondamento. Cada caso inválido exibe erro de campo e não cria evento/linha/job. Verificar em listagem/dados persistidos que não há registro parcial. R01 exige início futuro na criação; a comparação usa instante, não string local.

### F02-02 — estado inicial e publicação pública (F02-AC02, R02; CF05)

**Ação:** antes de publicar `E-A`, recarregar `/events` e, se F05 estiver integrado, chamar `GET /api/partner/events` com a chave indicada no README. Tentar publicar com B, participante e visitante. Depois publicar como A via UI; recarregar `/events` e consultar novamente as interfaces integradas. Repetir a publicação como A uma vez.

**Esperado:** antes da ação válida, `E-A` é `draft` e não aparece na vitrine nem na listagem de parceiros; a publicação autenticada de A muda o mesmo ID para `published` e o evento aparece com os campos-base corretos; segunda publicação não duplica evento nem cria efeito lateral. Nenhuma identidade não proprietária consegue publicar.

### F02-03 — identidade real, ownership, URL direta e mutações (F02-AC03, R04/R13; CF01)

**Ação:** criar E-A dentro da sessão real de A; comparar `organizerId` persistido com o ID real de F01. Em sessão de B, participante e visitante, abrir URL direta copiada `/organizer/events/{eventId}`. Em B, enviar também o POST de publicação com CSRF próprio. Consultar a lista de cada organizador. Como A, abrir sua URL própria.

**Esperado:** A vê nome e dados de `E-A` em URL estável derivada do ID; lista de A inclui o evento e lista de B não. B recebe `404` indistinguível de inexistente; participante recebe `403`; visitante vai ao login. Nenhum HTML/resposta desses três contém dados de E-A. POST alheio não altera status, `updatedAt` ou proprietário. A tentativa de criar por A enviando `organizerId` de B não transfere o evento. URL própria não é autorização por segredo.

### F02-04 — handoff do registro a F03 e F06 (CF03/CF11; R01/R02/R03/R04/R05/R13)

**Ação:** com os módulos consumidores integrados, verificar que F03 lê o `EventRecord` persistido e que o comando transacional de leitura/lock retorna `id`, `organizerId`, `startsAt`, `capacity`, `priceCents` e `status`. Verificar F06 carrega a mesma URL com identidade do proprietário. Tentar reduzir lotação por F03 abaixo de ocupação quando houver compras pendentes/confirmadas e tentar acessar/operar URL por B.

**Esperado:** rascunho não pode ser comprado; publicar o mesmo registro habilita compra; F03 mantém ocupação/preço histórico conforme seu contrato e rejeita lotação menor que ocupação. F06 mostra URL/dados-base apenas ao dono e delega edição/cancelamento a F03. F02 não expõe valor de vagas como dado autoritativo nem altera preço/capacidade fora do fluxo transacional.

### F02-05 — handoff para vitrine e API de parceiros (CF05/CF08; R02)

**Ação:** consultar `listPublished()`/`GET /events` e `GET /api/partner/events` antes e depois de publicar E-A; selecionar o mesmo `eventId`. Para API, usar `X-Api-Key` documentada e conferir também o evento no endpoint de compra sem completar uma compra no caso rascunho.

**Esperado:** F04 e F05 usam a mesma entidade real; draft/cancelled não são listados nem vendáveis; publish faz o ID aparecer; o contrato externo da listagem apresenta `id`, `name`, `startsAt`, `priceCents` e `availableSeats`, sendo `availableSeats` fornecido pelo cálculo de F03, não por F02. Item não avalia autenticação/erros gerais de F05, exceto o comportamento de estado de evento.

## 5. Evidências exigidas do avaliador

Para cada item, registrar resultado e evidência concreta: SHA completo avaliado; data/hora UTC; ferramenta e modelo efetivamente usados; conta/ID de usuário e `eventId`; comando ou URL e ação; status HTTP quando aplicável; captura/snapshot da UI sem dados de outras contas; consulta ou saída sanitizada que comprove campos/estado; resultado esperado versus observado. Não registrar senha, cookie, CSRF, chave de parceiro ou cartão em relatório. O relatório deve dar um veredito por item e nunca ser editado após commit.

Esse contrato não é o relatório de avaliação. A avaliação é feita por agente/sessão independente do implementador; até lá não há vereditos nem alegação de aprovação.

## 6. Mapeamento de critérios e cross-features

| Critério | Itens obrigatórios | Evidência que fecha o mapeamento |
| --- | --- | --- |
| F02-AC01 | F02-01 | Campos persistidos e todas as entradas inválidas rejeitadas sem evento parcial. |
| F02-AC02 | F02-02, F02-05 | Rascunho oculto; publicação do mesmo ID passa à vitrine/API integrada. |
| F02-AC03 | F02-03, F02-04 | URL própria, ownership e bloqueios observáveis; handoff do estado-base a F06. |
| CF01 (F01 → F02) | F02-01, F02-03 | A autenticado cria com identidade real; B/participante/visitante não leem nem operam por lista ou URL direta. |
| CF03 (F02 → F03) | F02-04 | Estado real, publicação, preço/capacidade e transação de F03 sem mock do evento. |
| CF05 (F02 → F04) | F02-02, F02-05 | Mesmo evento rascunho/publicado observado na vitrine real. |
| CF08 (F02 → F05) | F02-02, F02-05 | Mesmo evento refletido em listagem/compra da API real; disponibilidade vem de F03. |
| CF11 (F02 → F06) | F02-03, F02-04 | URL/dados reais de gestão, publicação por A e ausência de dados/efeitos para outros atores. |
