# F04 — Vitrine e participante: especificação

**Feature:** F04 — Vitrine e participante
**Baseline documental:** `d57cadd`
**Estado:** especificação de comportamento e integração; não afirma implementação existente.
**Fontes normativas:** [DESAFIO.md](../../../DESAFIO.md), [PRD.md](../../PRD.md) e [plano-geral.md](../../plano-geral.md).

## 1. Objetivo e limites

Entregar uma vitrine pública de eventos elegíveis e os fluxos de participante para cadastro, autenticação, logout, compra de um ingresso por operação e consulta de seus próprios ingressos. A interface permite recarregar a página para observar a mudança assíncrona de `pending` para o estado final.

F04 não cria eventos, não implementa autenticação/sessões/CSRF, não implementa o gateway nem reserva vagas. Ela consome os contratos reais de F01 (identidade, sessão e CSRF), F02 (eventos e publicação) e F03 (compra transacional e estados de ingresso). A venda de parceiro continua sendo outra origem de ingressos e nunca concede visibilidade em “Meus ingressos” por coincidência de e-mail.

## 2. Critérios rastreados

| Critério | Comportamento especificado | Regras e dependências |
| --- | --- | --- |
| F04-AC01 | A vitrine contém apenas eventos publicados e não cancelados; publicar um evento real em F02 o torna visível após recarga. | R02, CF05 (F02 → F04) |
| F04-AC02 | Participante autenticado solicita exatamente um ingresso; a resposta não aguarda o gateway, mostra `pending` e uma recarga observa `confirmed` ou `declined`. | R06, R08, CF04 e CF06 |
| F04-AC03 | `pending` e `confirmed` ocupam vaga; a recusa libera a vaga. Sem vaga, a tentativa não cria ingresso e a interface mostra exatamente `Ingressos esgotados`. | R05, R07, CF06 (F03 → F04) |
| F04-AC04 | “Meus ingressos” mostra somente ingressos da conta autenticada, com evento, rótulo de status e código. Uma venda externa com o mesmo e-mail permanece invisível nessa área. | R09, CF04 e CF06 |
| F04-AC05 | Cartão diferente de 16 dígitos é rejeitado antes da chamada de compra e não cria ingresso/job nem reserva vaga. | R06, contrato de `purchaseTicket()` de F03 |

## 3. Usuários, rotas e limites de autenticação

- **Visitante:** pode abrir a vitrine, cadastro e login. Não pode comprar nem acessar “Meus ingressos”.
- **Participante:** pode cadastrar a própria conta com nome, e-mail e senha, entrar, sair, comprar um ingresso por envio e consultar seus ingressos.
- **Organizador:** não recebe uma tela de participante por privilégio; a gestão de eventos permanece em F06.
- **Parceiro:** não usa sessão de participante para compras externas; ingressos criados por esse canal não passam a pertencer a uma conta por e-mail.

Rotas HTTP de responsabilidade da interface F04:

| Método e caminho | Acesso | Resultado |
| --- | --- | --- |
| `GET /` | Público | Vitrine de eventos publicados e não cancelados, inclusive evento sem vagas para permitir exibir seu estado esgotado. |
| `GET /participants/new` | Público | Formulário de cadastro. |
| `POST /participants` | Público, CSRF | Solicita a criação de conta participante; não aceita elevação de papel. |
| `GET /login` | Público | Formulário de entrada. |
| `POST /login` | Público, proteção CSRF conforme F01 | Autentica e estabelece a sessão gerenciada por F01. |
| `POST /logout` | Participante, CSRF | Encerra a sessão por meio do serviço compartilhado de F01. |
| `POST /events/:eventId/purchases` | Participante autenticado, CSRF | Valida cartão e solicita uma compra de um ingresso a F03. |
| `GET /my/tickets` | Participante autenticado | Lista ingressos associados à identidade da sessão atual. |

A implementação deve conservar os caminhos públicos acordados pelo bootstrap de F01/F02. Se o contrato compartilhado definir caminhos diferentes antes da implementação de F04, atualiza-se esta especificação e seu mapa de critérios antes de codificar; não se mantém uma segunda autenticação ou sessão paralela.

## 4. Decisões funcionais

### 4.1 Vitrine e publicação

A leitura da vitrine usa a consulta real de eventos disponibilizada por F02 e filtra `published` e não cancelado. Não é suficiente esconder eventos no template: a consulta/projeção usada pela vitrine não deve expor rascunhos ou cancelados. Uma publicação realizada por F02 deve ser percebida ao recarregar a página, sem cache que preserve o estado anterior.

O cartão do evento apresenta nome, data/hora, local, preço vigente e disponibilidade conforme o contrato de eventos de F02/F03. Um evento elegível sem vagas continua identificável na vitrine e apresenta a mensagem literal `Ingressos esgotados` no lugar da ação de compra. A verificação definitiva de disponibilidade acontece no serviço de F03; conteúdo da página não é reserva.

### 4.2 Cadastro, sessão e CSRF

F04 encaminha cadastro, login, logout e identidade corrente aos serviços compartilhados de F01. Não implementa armazenamento de senha, cookie ou tabela de sessão próprios. Formulários mutáveis, inclusive cadastro, logout e compra, incluem token CSRF validado pelo middleware/serviço de F01. A sessão autenticada é a fonte de identidade para a compra e para a consulta de ingressos; identificadores de participante enviados pelo navegador são ignorados.

Após cadastro, a conta sempre recebe papel de participante. A experiência pode encaminhar a pessoa ao login, mas não presume uma sessão autenticada se F01 não a estabelecer. Login deve usar a regeneração de sessão prevista em F01; logout invalida a sessão compartilhada.

### 4.3 Compra de um ingresso e pagamento assíncrono

Cada submissão válida representa exatamente um ingresso. Antes de chamar F03, a camada HTTP verifica que `cardNumber` contém exatamente 16 dígitos ASCII. Entrada inválida retorna ao formulário com erro claro; não chama `purchaseTicket()`, não cria job e não ocupa vaga. O número integral não é gravado nem registrado em logs.

Para entrada válida, a rota usa o serviço compartilhado `purchaseTicket()` de F03, com a identidade autenticada e os dados de compra no formato da interface acordada entre as features. F04 não redefine a assinatura nem replica a transação, o lock de evento ou a lógica de capacidade. A decisão de vaga é atômica no serviço provedor. Resultado sem vaga não cria ingresso e é mapeado para a interface com o texto literal `Ingressos esgotados`; o formulário não pode tratar disponibilidade exibida anteriormente como garantia.

A compra aceita nasce `pending` e a resposta da tela não aguarda o gateway. A tela/retorno pós-compra mostra o ingresso, seu código e o rótulo `pendente`. Uma recarga busca o estado persistido atual e exibe `confirmado` ou `recusado` quando o worker concluir. Uma recusa libera vaga no núcleo F03; após nova leitura de disponibilidade, a vitrine pode permitir outra tentativa. Não usar polling nem atualização em tempo real: recarregar é suficiente.

### 4.4 “Meus ingressos” e privacidade

A consulta usa o identificador interno de participante da sessão autenticada e retorna somente compras internas associadas a esse participante. A filtragem ocorre na consulta do servidor, não só na apresentação. A rota não aceita um `participantId` arbitrário como autoridade e não procura compras por e-mail.

Uma compra pela API de parceiro pode armazenar `buyerEmail` para o contrato externo, mas esse campo não estabelece vínculo com uma conta. Mesmo que o e-mail seja idêntico ao da conta autenticada, o ingresso externo não aparece em “Meus ingressos”. Isso não altera a capacidade de F05 consultar ingressos conforme seu próprio contrato.

A lista é ordenada por `createdAt` decrescente (mais recente primeiro), com `ticketId` crescente como desempate determinístico. O filtro obrigatório é o `participantUserId` da sessão F01 junto ao canal `storefront`; não aceitar `participantUserId` vindo de query, form ou rota.

Cada item visível contém evento, estado/rótulo em português e código único. Mapeamento de rótulos: `pending` → `pendente`; `confirmed` → `confirmado`; `declined` → `recusado`; `cancelled` → `cancelado`; `refunded` → `estornado`. `checkedIn` não é status e não é apresentado como uma transição de status nesta feature.

## 5. Contratos consumidos e fornecidos

| Origem/destino | Interface usada | Condição de integração |
| --- | --- | --- |
| F01 → F04 | Sessão compartilhada, identidade autenticada, cadastro/login/logout, autorização de participante e validação CSRF | Usar o middleware/serviços comuns; nenhuma sessão local alternativa. Mapeado por CF04. |
| F02 → F04 | Consulta de vitrine e estado publicado/cancelado, preço, início e local | Dados reais de F02, visibilidade após publicação e atualização por recarga. Mapeado por CF05. |
| F03 → F04 | `purchaseTicket()` e projeção/leitura de ingressos próprios; resultado de disponibilidade e estados | A compra reserva de modo transacional e retorna sem esperar gateway; F04 respeita a interface acordada e não associa venda externa por e-mail. Mapeado por CF06. |
| F04 → usuários | Páginas públicas, formulários de participante e resultado de compra | Contrato observável pelos itens F04-T01 a F04-T08 em [contract.md](contract.md). |

## 6. Fluxo principal e falhas

1. Visitante abre a vitrine; somente eventos de F02 elegíveis são exibidos.
2. Visitante cadastra uma conta participante ou entra por F01.
3. Participante recarrega a vitrine e submete formulário CSRF-protegido de um evento.
4. F04 valida localmente formato do cartão; só então chama `purchaseTicket()`.
5. F03 decide disponibilidade e grava ingresso pendente e job de forma atômica; F04 apresenta resposta sem aguardar gateway.
6. Uma recarga consulta estado persistido; aprovação mantém a vaga ocupada e recusa libera a vaga.
7. “Meus ingressos” consulta pela identidade de sessão, sem combinar registros com base em e-mail.

Falhas observáveis: usuário não autenticado é encaminhado ao login sem criar compra; CSRF ausente/inválido não cria compra; cartão malformado não alcança F03; evento indisponível ou sem vaga não cria ingresso; erros de F03 são apresentados sem expor stack trace, cartão ou dados privados. Após qualquer falha, os critérios de ausência de ticket/job e de ocupação inalterada permanecem verificáveis no banco de teste.

## 7. Critérios de aceite e definições de pronto

F04-AC01 a F04-AC05 são os critérios normativos definidos na seção 2 e detalhados em [contract.md](contract.md). O aceite de F04 exige itens verificáveis contra F01, F02 e F03 reais, inclusive CF04, CF05 e CF06; fixtures mockadas isoladamente não comprovam essas dependências. Nenhum texto neste documento afirma que código, testes ou avaliação já existam ou tenham passado.
