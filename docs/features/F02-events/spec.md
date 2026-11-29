# F02 — Criação e publicação de eventos: especificação

**Feature:** F02 — Criação e publicação de eventos
**Baseline documental:** PRD e plano geral no commit `d57cadd`.
**Estado:** especificação; não afirma que código, rotas ou testes já existam.
**Fonte normativa:** [`DESAFIO.md`](../../../DESAFIO.md), regras R01, R02, R04 e R13.
**Critérios:** F02-AC01, F02-AC02 e F02-AC03 do [`docs/PRD.md`](../../PRD.md).

## 1. Objetivo e limites

F02 cria eventos em nome do organizador autenticado, publica eventos próprios e fornece consultas de eventos próprias e públicas. F01 fornece autenticação e identidade; F02 deriva a propriedade dessa identidade, não de um `organizerId` enviado pelo navegador. F02 não implementa edição operacional de preço/lotação, cancelamento, ingressos, capacidade disponível ou pagamentos: edição e cancelamento transacionais pertencem a F03 e a interface operacional a F06.

## 2. Modelo do evento

O identificador é uma string UUID opaca, única e estável; a mesma string é usada em URLs e integrações. Preços são armazenados e transferidos internamente em centavos inteiros, sem ponto flutuante.

| Campo | Tipo | Regra |
| --- | --- | --- |
| `id` | string UUID | Identificador único, gerado pelo servidor. |
| `organizerId` | string UUID | ID da conta organizadora autenticada que criou o evento; imutável. |
| `name` | string | Nome aparado, não vazio, até 120 caracteres. |
| `startsAt` | instante ISO-8601 | Instante de início; deve ser futuro na criação e em toda edição (R01). Entrada aceita `Z` ou offset explícito; persistência e respostas normalizam para UTC com sufixo `Z`. |
| `venue` | string | Local aparado, não vazio, até 200 caracteres. |
| `capacity` | inteiro | Lotação mínima 1. Reduções são responsabilidade de F03 e só podem deixar capacidade maior ou igual a pendentes + confirmados (R03/R05). |
| `priceCents` | inteiro | Preço em centavos, maior que zero; entrada em reais aceita no máximo duas casas decimais e converte por multiplicação exata por 100 (por exemplo, R$ 10,50 → 1050), sem arredondamento. Uma edição futura não altera compras anteriores (R01/R03). |
| `status` | enum | `draft`, `published` ou `cancelled`; começa sempre em `draft`. |
| `createdAt` | instante UTC | Gerado pelo servidor. |
| `updatedAt` | instante UTC | Gerado pelo servidor em cada transição permitida. |

### 2.1 Ciclo de vida

- Criação produz `draft`. Rascunhos não são listados publicamente nem vendáveis.
- Publicação própria transiciona `draft` para `published`. Só `published` não cancelado é público e elegível à venda (R02).
- F03 pode transicionar `published` para `cancelled`. `cancelled` é terminal: não se edita, republica, lista para venda ou compra (R11). F02 não expõe comando para cancelar e trata o estado como somente leitura.
- Repetir publicação de evento já publicado não cria outro evento; responde com o evento no estado atual sem efeito colateral. Evento cancelado não pode ser publicado.
- O início futuro é verificado ao criar e editar, conforme R01. Publicação não muda campos do evento nem inventa uma validação de data adicional não exigida pelo brief.

## 3. Validação e erros

A validação ocorre no servidor antes de persistir qualquer evento. Falha não cria registro parcial. Datas são analisadas como ISO-8601 com `Z` ou offset explícito e comparadas como instantes UTC com o relógio do servidor; instante igual ao atual também é rejeitado. Persistência e respostas usam UTC (`Z`). Preço em reais é convertido sem arredondamento para `priceCents` após validar no máximo duas casas decimais.

| Entrada inválida | Resultado de domínio |
| --- | --- |
| Nome ausente, vazio após trim ou acima de 120 caracteres | `invalid_name` |
| Data ausente, formato/offset inválido ou data não futura | `invalid_starts_at` ou `starts_at_not_future` |
| Local ausente, vazio após trim ou acima de 200 caracteres | `invalid_venue` |
| Lotação ausente, não inteira ou menor que 1 | `invalid_capacity` |
| Preço ausente, não numérico, com mais de duas casas ou menor/igual a zero | `invalid_price` |
| Evento inexistente, de outro organizador ou sem ação autorizada | `event_not_found` (mesma resposta para inexistente e alheio) |
| Publicação de evento cancelado | `event_not_publishable` |

A tela reapresenta os valores válidos e mostra erro junto ao campo; não revela stack trace, ID do proprietário nem existência de evento alheio. Uma lotação inferior à ocupação e tentativas de editar após publicação/cancelamento são tratadas pelo serviço de edição de F03, não contornadas por F02.

## 4. Acesso, propriedade e URLs

- Criação, lista da área de gestão, leitura de gestão e publicação exigem papel `organizer` autenticado por F01.
- Em criação, `organizerId` vem exclusivamente do principal autenticado (`actor.id`). Campos enviados pelo cliente com esse nome são ignorados/rejeitados; não podem trocar o proprietário.
- Consulta e mutação de gestão sempre comparam `event.organizerId === actor.id` no servidor, inclusive na rota de URL direta e antes de renderizar nome, métricas ou ingressos (R13).
- Visitante recebe redirecionamento para login ao acessar rota protegida; participante autenticado recebe `403`; organizador alheio recebe `404` idêntico ao evento inexistente e nenhuma informação do evento. A falha de autorização não altera estado.
- A URL própria de gestão é derivada do ID: `/organizer/events/{eventId}`. Não é um segredo nem uma autorização. URL de lista e criação: `/organizer/events` e `/organizer/events/new`.
- Leitura pública só devolve eventos `published` e não cancelados. A vitrine pode recarregar e consultar de novo; não há requisito de atualização em tempo real.

## 5. Interfaces exatas entre features

Os nomes abaixo são o contrato TypeScript de aplicação previsto para os módulos em `src/modules/events/`. Os tipos são imutáveis nas fronteiras de leitura; identificadores são strings UUID. O estado e os campos retornados são os da seção 2.

```ts
export type EventId = string;
export type OrganizerId = string;
export type EventStatus = 'draft' | 'published' | 'cancelled';

export interface EventRecord {
  id: EventId;
  organizerId: OrganizerId;
  name: string;
  startsAt: string; // ISO-8601 UTC, sufixo Z
  venue: string;
  capacity: number;
  priceCents: number;
  status: EventStatus;
  createdAt: string; // ISO-8601 UTC
  updatedAt: string; // ISO-8601 UTC
}

export interface PublicEvent {
  id: EventId;
  name: string;
  startsAt: string; // ISO-8601 UTC, sufixo Z
  venue: string;
  priceCents: number;
}

export interface CreateEventInput {
  name: string;
  startsAt: string;
  venue: string;
  capacity: number;
  priceCents: number;
}

export interface EventActor {
  id: OrganizerId; // ID de F01 autenticado, não fornecido pelo formulário
  role: 'organizer';
}

export interface EventQueries {
  findById(eventId: EventId): Promise<EventRecord | null>;
  findOwnedBy(organizerId: OrganizerId, eventId: EventId): Promise<EventRecord | null>;
  listOwnedBy(organizerId: OrganizerId): Promise<readonly EventRecord[]>;
  findPublicById(eventId: EventId): Promise<PublicEvent | null>;
  listPublished(): Promise<readonly PublicEvent[]>;
}

export interface EventCommands {
  createDraft(actor: EventActor, input: CreateEventInput): Promise<EventRecord>;
  publish(actor: EventActor, eventId: EventId): Promise<EventRecord>;
}
```

`PublicEvent` deliberadamente não inclui `availableSeats`: F02 fornece dados-base/publicação; disponibilidade é projeção do núcleo F03, calculada a partir de ocupação atual e capacidade sob as regras transacionais do PRD.

A camada de persistência que F03 precisa para serializar compra, edição e cancelamento opera na transação PostgreSQL existente, sempre bloqueando primeiro a linha do evento (`SELECT ... FOR UPDATE`) e depois lendo/atualizando a mesma entidade:

```ts
import type { PoolClient } from 'pg';

export interface TransactionalEventStore {
  findByIdForUpdate(client: PoolClient, eventId: EventId): Promise<EventRecord | null>;
  saveInTransaction(client: PoolClient, event: EventRecord): Promise<void>;
}
```

`TransactionalEventStore` não autoriza usuário final. F03 valida estado/ocupação e aplica suas transições na mesma transação; F06 fornece o `EventActor` autenticado e não recebe permissão para ignorar a checagem de proprietário. A ordem de locks compartilhada é evento → ingresso → job, conforme PRD.

### 5.1 Interfaces consumidas por cada consumidor

| Consumidor | Operações exatas consumidas de F02 | Composição/limite do consumidor |
| --- | --- | --- |
| **F03 — núcleo transacional** | `EventQueries.findById()` e `TransactionalEventStore.findByIdForUpdate()` / `saveInTransaction()`; campos `id`, `organizerId`, `startsAt`, `capacity`, `priceCents`, `status`. | F03 bloqueia e valida o evento antes de reserva/edição/cancelamento. Em venda, exige `published`; calcula ocupação por `pending + confirmed`; não delega autorização final nem cálculo de vagas à leitura pública. |
| **F04 — vitrine e participante** | `EventQueries.listPublished()` e `findPublicById()`. | Só mostra os campos de `PublicEvent` para eventos publicados/não cancelados. Preço é formatado de `priceCents`; estado de vaga para a compra vem do núcleo F03, não de um contador F02. |
| **F05 — API de parceiros** | `EventQueries.listPublished()` e `findPublicById()`. | `GET /api/partner/events` mantém o formato fixo `{id,name,startsAt,priceCents,availableSeats}`. `availableSeats` é obtido de F03 como `capacity - pending - confirmed`, zero em cancelado; F02 não inventa disponibilidade. A rota de compra e consulta de ingresso pertencem a F05/F03. |
| **F06 — operação do organizador** | `listOwnedBy(actor.id)`, `findOwnedBy(actor.id,eventId)`, `createDraft(actor,input)` e `publish(actor,eventId)`. | F06 expõe lista, tela de gestão e ação de publicação para o proprietário. Edição/cancelamento chamam serviços de F03; check-in e painel consomem F03. O ID na URL não substitui `actor.id`. |

### 5.2 Rotas de UI de F02

| Método e rota | Autorização | Resultado observável |
| --- | --- | --- |
| `GET /organizer/events` | Organizador autenticado | Lista somente eventos de `actor.id`. |
| `GET /organizer/events/new` | Organizador autenticado | Formulário de nome, início, local, lotação e preço. |
| `POST /organizer/events` | Organizador autenticado + CSRF | Cria `draft` com proprietário da sessão; redireciona à URL própria. |
| `GET /organizer/events/{eventId}` | Organizador proprietário | Exibe dados do evento e controles disponíveis ao estado atual. |
| `POST /organizer/events/{eventId}/publish` | Organizador proprietário + CSRF | Publica rascunho próprio; repete de forma idempotente para publicado. |
| `GET /events` | Público | Vitrine recebe apenas `listPublished()`. O componente visual é entregue por F04. |

## 6. Responsabilidades nos fluxos cross-feature

- **CF01 (F01 → F02):** F01 valida sessão e papel e fornece a identidade estável do organizador A/B; F02 usa esse ID como proprietário ao criar e faz filtro/checagem de proprietário em lista, URL direta e publicação. Participante e visitante não obtêm dados da gestão. Não basta simular um `organizerId` no teste.
- **CF03 (F02 → F03):** F03 lê o registro real; `draft` não vende; publicação de A altera o mesmo registro e habilita venda; F03 conserva preço congelado por compra e impede reduzir lotação abaixo das reservas/confirmados. F02 não participa da decisão de vaga.
- **CF05 (F02 → F04):** o rascunho não é retornado por `listPublished()`; publicar o mesmo ID torna o evento visível após recarga da vitrine. F04 não mantém cópia de eventos independente.
- **CF08 (F02 → F05):** a listagem de parceiros consome registros publicados reais. Rascunhos e cancelados não são listados nem aceitam compra; publicação torna o ID listado. F05 compõe disponibilidade real de F03.
- **CF11 (F02 → F06):** F02 define a URL própria e os dados-base exibidos nela. F06 carrega por identidade autenticada, publica pelo comando F02, e chama F03 para editar/cancelar. A lista e a URL não expõem dados a organizador B, participante ou visitante.

## 7. Rastreabilidade

| Requisito | Decisão/critério desta spec | Regras |
| --- | --- | --- |
| F02-AC01 | Campos e validações da seção 3; testes unitários e integração do plano | R01 |
| F02-AC02 | Estado inicial, transição e filtragem pública da seção 2 | R02 |
| F02-AC03 | Identidade, URL própria, isolamento e CF01 da seção 4/6 | R04, R13 |
| CF01 | Testa conta real de A e negação para B/participante/visitante | R13 |
| CF03 / CF05 / CF08 / CF11 | Interfaces e fluxos reais da seção 5/6 | R01, R02, R03, R04, R05, R13 |
