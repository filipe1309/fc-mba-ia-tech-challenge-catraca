# Catraca — MVP de venda de ingressos

> **Estado em 2026-12-04:** a integração candidata F01–F06 está disponível para avaliação independente. A aceitação de produto cobre os passos 2–16; os passos 1, 17 e 18, as avaliações independentes e a conclusão global do desafio continuam pendentes. Não trate features como aprovadas sem evidência independente.

## Como rodar

O harness de F01 requer Docker, Git e Node.js LTS no host. Os comandos implementados são:

- Subir banco, aplicação web e worker com `npm run up` (preserva os dados existentes).
- Derrubar os serviços do projeto com `npm run down` (preserva volumes de dados).
- Executar lint, verificação de tipos e testes com `npm run gates` em containers isolados.
- Reexecutar a seed idempotente com `npm run seed`.
- `npm run verify:acceptance` executa o fluxo de produto dos passos 2–16 com PostgreSQL, rotas HTTP reais e o worker/gateway nos tempos padrão. Não prova os passos 1, 17 ou 18 nem substitui avaliações independentes.

## Endereços

Quando iniciado via `npm run up`: aplicação em `http://localhost:3000`; API base em `http://localhost:3000/api/partner`. Não há servidor iniciado automaticamente.

## Credenciais demonstrativas

| Papel | E-mail | Senha |
| --- | --- | --- |
| Organizador A | `organizador-a@catraca.local` | `CatracaOrgA!2026` |
| Organizador B | `organizador-b@catraca.local` | `CatracaOrgB!2026` |
| Participante | `participante@catraca.local` | `CatracaParticipante!2026` |

Chave de parceiro: `catraca-local-partner-key`. São valores locais demonstrativos, não credenciais reais. No modo padrão o gateway é simulado e não requer chave de pagamento.

## Mapa dos artefatos

- Requisitos: [DESAFIO.md](DESAFIO.md)
- PRD: [docs/PRD.md](docs/PRD.md)
- Plano coordenador: [docs/plano-geral.md](docs/plano-geral.md)
- Entrada de agentes: [AGENTS.md](AGENTS.md)
- Estado: [docs/project-state.json](docs/project-state.json)
- Concorrência: [docs/adr/001-concurrency.md](docs/adr/001-concurrency.md)
- Jobs de pagamento: [docs/adr/002-payment-jobs.md](docs/adr/002-payment-jobs.md)
- F01: [spec](docs/features/F01-foundation/spec.md), [plano](docs/features/F01-foundation/plan.md), [contrato](docs/features/F01-foundation/contract.md)
- F02: [spec](docs/features/F02-events/spec.md), [plano](docs/features/F02-events/plan.md), [contrato](docs/features/F02-events/contract.md)
- F03: [spec](docs/features/F03-ticketing/spec.md), [plano](docs/features/F03-ticketing/plan.md), [contrato](docs/features/F03-ticketing/contract.md)
- F04: [spec](docs/features/F04-storefront/spec.md), [plano](docs/features/F04-storefront/plan.md), [contrato](docs/features/F04-storefront/contract.md)
- F05: [spec](docs/features/F05-partner-api/spec.md), [plano](docs/features/F05-partner-api/plan.md), [contrato](docs/features/F05-partner-api/contract.md)
- F06: [spec](docs/features/F06-organizer-operations/spec.md), [plano](docs/features/F06-organizer-operations/plan.md), [contrato](docs/features/F06-organizer-operations/contract.md)
- Avaliações: existe o relatório de prontidão do provedor F03 em [reports/2026-11-29-provider-readiness.md](docs/features/F03-ticketing/reports/2026-11-29-provider-readiness.md); ele aprova apenas aquele checkpoint, não o aceite cross-feature. As avaliações independentes finais continuam pendentes.
- PRs: histórico conhecido listado na seção [Pull requests](#pull-requests); a auditoria ainda precisa determinar quais comprovam a wave paralela e validar seus seis pares de commits.

## Decisões

- **Stack planejada:** TypeScript, Express, EJS, PostgreSQL, Zod e worker separado; SSR reduz a integração para o MVP e PostgreSQL permite transações explícitas.
- **Concorrência (R07):** lock da linha do evento e contagem separada de pendentes + confirmados depois do lock, dentro de `READ COMMITTED`. Detalhes e prova planejada em [ADR 001](docs/adr/001-concurrency.md).
- **Pagamento assíncrono:** job durável inserido com ingresso pendente; worker processa fora da transação da compra e revalida estados sob locks. Ver [ADR 002](docs/adr/002-payment-jobs.md).
- **Avaliação:** avaliador independente, com sessão nova e ambiente isolado, executa o contrato sobre SHA identificável; relatório imutável registra evidências e ferramenta/modelo reais.
- **Ferramenta:** GitHub Copilot foi confirmada como aceita pelo responsável do desafio para esta execução.

## Pull requests

PRs já integrados: [#6](https://github.com/filipe1309/fc-mba-ia-tech-challenge-catraca/pull/6), [#7](https://github.com/filipe1309/fc-mba-ia-tech-challenge-catraca/pull/7), [#8](https://github.com/filipe1309/fc-mba-ia-tech-challenge-catraca/pull/8), [#9](https://github.com/filipe1309/fc-mba-ia-tech-challenge-catraca/pull/9) e [#10](https://github.com/filipe1309/fc-mba-ia-tech-challenge-catraca/pull/10). O PR [#11](https://github.com/filipe1309/fc-mba-ia-tech-challenge-catraca/pull/11) foi encerrado como redundante. A auditoria do passo 18 ainda precisa confirmar quais PRs contam para a wave paralela e verificar os seis pares first-commit/last-commit; esses links, por si só, não provam paralelismo.
