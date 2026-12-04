# Guia para agentes — Catraca

## Fonte de verdade e estado atual

- Requisitos obrigatórios: [DESAFIO.md](DESAFIO.md); não altere para acomodar a implementação.
- PRD, waves, critérios e dependências: [docs/PRD.md](docs/PRD.md).
- Plano coordenador: [docs/plano-geral.md](docs/plano-geral.md).
- Estado verificável: [docs/project-state.json](docs/project-state.json).
- ADRs: [docs/adr/001-concurrency.md](docs/adr/001-concurrency.md), [docs/adr/002-payment-jobs.md](docs/adr/002-payment-jobs.md).
- Cada feature terá spec, plano, contrato e relatórios em `docs/features/Fxx-*/`.
- Baseline documental inicial em `d57cadd`; F01–F06 estão implementadas e mergeadas, com relatórios independentes integrais apontados em `docs/project-state.json`. Auditoria e prova histórica: [docs/delivery-audit-2026-12-04.md](docs/delivery-audit-2026-12-04.md). Não declarar feature concluída sem implementação, contrato aprovado por avaliador independente e merge; não confundir aprovação funcional com integração final da entrega.

## Comandos do produto (alvo do harness)

- `npm run up`: build, inicialização, migrations, seed e web/worker saudáveis.
- `npm run down`: remover serviços/redes/órfãos iniciados, preservando dados.
- `npm run gates`: lint, tipos, testes e validação documental aplicável ao estágio.
- `npm run seed`: seed idempotente.
- `npm run verify:acceptance`: fluxo integrado no modo de gateway padrão.

**Estado nesta branch:** `up`, `down`, `gates`, `seed` e `verify:acceptance` estão implementados. A aceitação cobre os passos de produto 2–16, mas não prova os passos 1, 17 ou 18 nem substitui avaliações independentes; não declare o desafio concluído por causa de uma execução aprovada. Em `main`, confirme o estado pela implementação efetivamente mergeada.

## Regras técnicas que não podem ser enfraquecidas

1. Stack aprovada para documentação: TypeScript, Express, EJS, PostgreSQL, `pg`, Zod, sessões persistidas, worker e jobs persistidos. Fixar versões e lockfile.
2. Toda compra usa o núcleo `purchaseTicket()`. Sob `READ COMMITTED`, bloquear primeiro evento; contar `pending + confirmed` em instrução separada após lock; validar, congelar preço, inserir ingresso/job na mesma transação e responder sem gateway.
3. Ordem de locks universal: evento → ingresso → job. Nenhum worker bloqueia job antes do evento. Cancelamento e liquidação revalidam estados sob os locks.
4. Jobs não persistem/logam cartão ou dígitos; cancelamento terminaliza ingressos e jobs pendentes atomicamente; worker é idempotente e recuperável.
5. Autorizar no servidor antes de carregar/renderizar dados. Filtrar organizador por `organizerId`. Cadastro público sempre papel participante. Sessão HttpOnly/SameSite, regeneração no login, invalidação no logout e CSRF em formulários.
6. API autentica `X-Api-Key` antes de parsing, inclusive JSON inválido; erros de compra após autenticação seguem 422 → 404 → 409.
7. Valor monetário é inteiro em centavos. `checkedIn` é booleano separado do estado. Receita conta somente confirmados e preço histórico.
8. Gateway padrão: `0001`/`0003` aprovam; `0002`/`0004` e demais recusam; atrasos padrão 2,5 s e 35 s. Aceleração somente em perfil explícito de teste.

## Protocolo de execução e isolamento

- Siga waves: F01 → F02 → F03 → F04/F05/F06. Na Wave 4, os três implementadores devem iniciar simultaneamente em worktrees/branches independentes e gerar PRs separados; invocações sequenciais não provam paralelismo.
- Leia o spec, plano e contrato da feature antes de editar. Ownership e paths permitidos são estritos; arquivos compartilhados têm integrador responsável.
- Trabalhos simultâneos nunca compartilham checkout, banco, projeto Compose, volumes ou evidências.
- Use TDD: teste falhando, implementação mínima, suíte passando, commit. Não desative critérios para fazer os gates passarem.
- Avaliador deve ser sessão/agente novo, não o implementador. Relatórios são novos e imutáveis; nunca sobrescrever reprovação.
- Não faça merge por conta própria quando estiver atuando como subagent. Coordenador integra sequencialmente e roda gates após cada merge.
- Não faça commit direto em `main` para implementação. Preserve o estado do usuário; confirmar branch, status e SHA antes de atuar.
- Mudar interface comum requer proposta ao coordenador, atualização de baseline e revalidação dos consumidores.

## GitHub e ferramenta

O repositório remoto observado é público (`filipe1309/fc-mba-ia-tech-challenge-catraca`). A branch local inicial era `main`, sem commits e sem `origin/main` rastreada. O primeiro commit documental existe localmente; confirmar a relação com remoto antes de publicar ou abrir PR. A ferramenta aceita para implementação/avaliação foi confirmada pelo responsável do desafio para esta execução; relatórios devem registrar ferramenta/modelo reais sem inferência.

## Gates documentais

- Todo Fxx-AC tem pelo menos um item de contrato verificável.
- Todo CF do PRD aparece em pelo menos um contrato de consumidor, com provedor real.
- Cobrir R01–R13 e as 12 arestas do grafo.
- `docs/project-state.json` só marca `completed` depois de aprovação integral e merge; paths e SHAs precisam existir.
- Uma wave paralela precisa demonstrar os seis pares first-commit vs last-commit por commits exclusivos reais. Não usar commits vazios, ancestrais compartilhados ou timestamps alterados.
