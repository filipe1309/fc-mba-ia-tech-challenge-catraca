# ADR 002 — Liquidação assíncrona com jobs duráveis

- **Estado:** proposta para implementação, aprovada para baseline documental.
- **Data:** 2026-11-29.
- **Contexto:** R06/R08/R11 exigem resposta rápida de compra, gateway simulado com atrasos curtos/longos, recuperação após restart e proteção contra respostas tardias depois do cancelamento.

## Decisão

Criar uma linha de job por ingresso na mesma transação que reserva o ingresso. O job persiste referência única ao ingresso, decisão do simulador (`approved`/`declined`), `dueAt` calculado pelo relógio do banco, estado `pending`/`completed`/`cancelled` e `completedAt`. O número do cartão e seus dígitos não são persistidos nem logados; o adaptador deriva a decisão e o prazo antes da criação do job.

Worker separado consulta candidatos vencidos sem lock de job. Para cada candidato, inicia transação, bloqueia evento → ingresso → job e revalida vencimento, estado do job, estado `pending` do ingresso e evento não cancelado. Se válido, altera ingresso e job atomicamente; caso obsoleto, não toca em estado terminal e finaliza/cancela o job conforme o dono da transição. Worker reiniciado consulta novamente jobs pendentes vencidos. Job já concluído não produz transição na reexecução.

Cancelamento do evento e mudança dos ingressos pendentes/confirmados ocorre numa única transação; os jobs dos ingressos pendentes também passam a `cancelled`. Resposta de gateway atrasada fica sem efeito. Transação nunca permanece aberta durante espera do gateway.

Modo padrão segue os atrasos do brief; configuração acelerada só existe para testes identificados e não deve ser padrão da avaliação.

## Consequências

- PostgreSQL também é a fila durável; não requer Redis.
- O worker não adquire lock de job antes do evento, evitando deadlock com cancelamento.
- Estado final fica auditável sem reprocessamento; jobs podem ser retidos para histórico.
- O SLA de tempo não é prometido enquanto o ambiente estiver indisponível.

## Verificação

Testar cartões finais `0001`–`0004` e demais, resposta inicial `pending`, confirmação/recusa nos intervalos do brief, reinício durante job rápido/lento, dois workers sobre o mesmo candidato, execução duplicada, cancelamento antes do prazo e disputa determinística entre cancelamento e liquidação nas duas ordens. Verificar que ingresso e job se atualizam atomicamente, que vaga só é liberada na recusa, que job cancelado/concluído não transiciona ingresso terminal e que não há dígitos de cartão em DB/logs.
