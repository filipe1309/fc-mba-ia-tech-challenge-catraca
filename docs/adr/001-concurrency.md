# ADR 001 — Reserva concorrente e invariantes de ocupação

- **Estado:** proposta para implementação, aprovada para baseline documental.
- **Data:** 2026-11-29.
- **Contexto:** R03/R05/R07 exigem não exceder lotação perante compras concorrentes, incluindo API e vitrine, e impedir redução da lotação abaixo das reservas.

## Decisão

PostgreSQL é a autoridade da ocupação. Toda operação capaz de criar ou remover ocupação, editar capacidade, cancelar evento, liquidar pagamento ou fazer check-in toma lock da linha do evento (`SELECT ... FOR UPDATE`) antes de bloquear ingresso/job. A ordem global é evento → ingresso → job. Em `READ COMMITTED`, a instrução de contagem de ingressos `pending` e `confirmed` é separada da instrução que adquire o lock e executada somente depois de obtê-lo, para receber snapshot novo. Mutex de processo não participa da prova de correção.

A compra valida dados antes da transação; bloqueia e valida evento; conta ocupação; recusa se não publicado/cancelado ou sem vaga; congela `pricePaidCents`; insere ingresso pendente e job de gateway atomicamente; confirma a transação e responde sem aguardar gateway. Recusa liquida para `declined` e libera a vaga na transação; cancelamento transforma pendentes/confirmados conforme R11. Edição não permite `capacity < pending + confirmed`.

## Consequências

- Todos os canais chamam o mesmo serviço transacional.
- SQL e transações explícitas são essenciais; qualquer caminho que altere estados precisa respeitar lock order.
- Uma contagem agregada em uma `CHECK` não substitui a serialização das operações.
- Testes precisam usar PostgreSQL real e múltiplas conexões/processos.

## Prova e critérios

A prova combina revisão do protocolo e teste observável. Para eventos novos de lotação 5, executar no mínimo dez rodadas, 30 POSTs simultâneos por rodada, gateway controlado para não liberar vagas durante a rajada; cada rodada deve produzir exatamente cinco `202`, 25 `409`, nenhum `500` inesperado e ocupação nunca superior a cinco nos pontos de commit instrumentados. Repetir com múltiplos clientes/processos. Testar também compra vs redução de lotação, alteração de preço, recusa e cancelamento/liquidação em ambas as ordens.

## Fontes

- [PostgreSQL: explicit locking](https://www.postgresql.org/docs/current/explicit-locking.html)
- [PostgreSQL: transaction isolation](https://www.postgresql.org/docs/current/transaction-iso.html)
