# Catraca — MVP de venda de ingressos

> **Estado em 2026-11-29:** planejamento e baseline documental em andamento. O produto e o harness ainda não foram implementados. Não use comandos planejados como se estivessem disponíveis.

## Como rodar

**Ainda não disponível.** O harness alvo requer apenas Docker, Git e Node.js LTS no host. Após implementação, o contrato é:

- Subir tudo com `npm run up`.
- Derrubar os serviços iniciados com `npm run down` (preservando dados).
- Rodar lint, tipos e testes com `npm run gates`.
- Executar o fluxo final com `npm run verify:acceptance`.

## Endereços

Após implementação: produto e API em `http://localhost:3000`; API base em `http://localhost:3000/api/partner`. Atualmente não há servidor rodando.

## Credenciais demonstrativas planejadas

| Papel | E-mail | Senha |
| --- | --- | --- |
| Organizador A | `organizador-a@catraca.local` | `CatracaOrgA!2026` |
| Organizador B | `organizador-b@catraca.local` | `CatracaOrgB!2026` |
| Participante | `participante@catraca.local` | `CatracaParticipante!2026` |

Chave de parceiro planejada: `catraca-local-partner-key`. São valores locais demonstrativos, não credenciais reais. No modo padrão o gateway é simulado e não requer chave de pagamento.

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
- Avaliações: cada pasta de feature terá `evaluations/`; ainda não existem relatórios.
- PRs da wave paralela: ainda não criados. Este repositório não tem PRs de implementação.

## Decisões

- **Stack planejada:** TypeScript, Express, EJS, PostgreSQL, Zod e worker separado; SSR reduz a integração para o MVP e PostgreSQL permite transações explícitas.
- **Concorrência (R07):** lock da linha do evento e contagem separada de pendentes + confirmados depois do lock, dentro de `READ COMMITTED`. Detalhes e prova planejada em [ADR 001](docs/adr/001-concurrency.md).
- **Pagamento assíncrono:** job durável inserido com ingresso pendente; worker processa fora da transação da compra e revalida estados sob locks. Ver [ADR 002](docs/adr/002-payment-jobs.md).
- **Avaliação:** avaliador independente, com sessão nova e ambiente isolado, executa o contrato sobre SHA identificável; relatório imutável registra evidências e ferramenta/modelo reais.
- **Ferramenta:** GitHub Copilot foi confirmada como aceita pelo responsável do desafio para esta execução.

## Pull requests

Nenhum PR foi aberto ainda. A wave F04/F05/F06 documental foi produzida em branches isoladas, mas a evidência de PRs paralelos exigida para entrega é da wave de implementação e continua pendente.
