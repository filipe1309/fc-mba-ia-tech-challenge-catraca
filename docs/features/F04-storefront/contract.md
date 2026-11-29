# F04 — Vitrine e participante: contrato de avaliação

**Feature:** F04 — Vitrine e participante
**Critérios:** F04-AC01 a F04-AC05, conforme [PRD.md](../../PRD.md).
**Cross-feature obrigatórios:** CF04 (F01 → F04), CF05 (F02 → F04), CF06 (F03 → F04).
**Baseline documental:** `d57cadd`.
**Natureza:** roteiro futuro de verificação. Nenhum resultado de execução ou aprovação é afirmado neste contrato.

## 1. Objetivo e regra de avaliação

Um avaliador que não implementou F04 verifica comportamentos observáveis na interface contra F01, F02 e F03 reais. Mocks podem ser usados apenas para o teste unitário da validação de cartão; não contam como prova de CF04, CF05 ou CF06. Cada item deve registrar esperado, observado, veredito e evidência reproduzível (comando e saída, resposta HTTP, estado persistido de teste ou screenshot/trace do browser).

## 2. Pré-condições

1. Checkout de avaliação na branch/commit que o responsável indicar; registrar SHA completo avaliado. Os arquivos de produto e scripts citados são dependências futuras e não se presume que existam na baseline documental.
2. Docker, Git e Node.js LTS instalados conforme harness do projeto. Executar o comando de subida e de gates documentado no README vigente; o ambiente deve carregar migrations e seed idempotente. Usar banco isolado e sem dados de outras avaliações.
3. Seed deve disponibilizar credencial de participante e credenciais de organizador A/B documentadas no README. Usar o participante seedado para checagens de sessão e criar também participante novo pelo formulário F04.
4. Confirmar que F01 fornece autenticação de participante, sessões compartilhadas, logout e proteção CSRF; F02 fornece criação/publicação de evento; F03 fornece `purchaseTicket()`, leitura de status e ocupação transacional. Registrar versões/SHAs desses provedores se estiverem em branches/commits separados.
5. Usar modo padrão do gateway: finais `0001` e `0002` respondem em 2–5 segundos. Não reduzir o atraso para as provas de confirmação/recusa.
6. Em cada cenário, criar evento com data futura, publicado, preço válido e lotação explicitamente indicada. Criar cenários novos para evitar ingresso ou estado residual. Não alterar diretamente o banco para simular compra; consultar o banco somente como evidência de ausência/presença de ingresso/job quando o item exigir.
7. O CSRF é tratado conforme o protocolo compartilhado de F01. Para testes HTTP, obter token pela página; no browser, submeter formulários reais.

## 3. Itens verificáveis

### F04-T01 — Vitrine respeita elegibilidade e publicação

**Procedimento:** como organizador A, criar evento rascunho futuro. Como visitante sem sessão, abrir/recarregar `GET /` e procurar nome/ID; confirmar ausência. Publicar o mesmo evento por F02; recarregar vitrine e procurar o evento. Repetir com evento cancelado e verificar que não aparece.

**Esperado:** rascunho e cancelado não são expostos; evento publicado e não cancelado aparece após recarga com nome, data/hora, local e preço corretos. Não há dependência de mock nem de cache que impeça a transição.

**Evidência:** URLs e capturas/DOM da vitrine antes e depois da publicação, estado retornado por F02 e SHA do provedor.

### F04-T02 — Participante seedado, cadastro novo, sessão e CSRF

**Procedimento:** abrir vitrine como visitante; tentar enviar compra sem autenticação. Cadastrar participante novo usando nome/e-mail/senha válidos, entrar com a conta e depois executar logout. Repetir login com participante seedado. Para cadastro, compra e logout, repetir POST sem token CSRF válido. Tentar cadastrar com campos inválidos e tentar submeter papel organizador, se a interface aceitar esse campo adversarial.

**Esperado:** vitrine é pública; visitante e sessão encerrada não compram nem acessam “Meus ingressos”; nova conta é participante, não organizador; login habilita fluxo; logout encerra a sessão; CSRF inválido não altera identidade nem cria ingresso. Cadastro não permite papel privilegiado.

**Evidência:** status/redirecionamentos observados, identidade/papel consultados pelo serviço de teste F01 e contagem de ingressos antes/depois dos POST rejeitados.

### F04-T03 — CF04: sessão identifica a conta e restringe “Meus ingressos”

**Procedimento:** com participante seedado e participante recém-cadastrado, abrir “Meus ingressos” em sessões separadas. Comprar um ingresso interno distinto para cada conta. Alternar as sessões e recarregar; também tentar passar ID de outro participante como query/form parameter, se houver parâmetro de filtro exposto.

**Esperado:** cada conta vê apenas os ingressos associados ao seu ID interno autenticado. Alterar parâmetro enviado pelo navegador não amplia a lista. Visitante e sessão após logout não acessam a lista. A identidade deriva da sessão compartilhada de F01, não de estado de sessão paralelo de F04.

**Evidência:** capturas das listas por sessão, IDs internos de fixture e consulta de teste que prova as associações distintas.

### F04-T04 — CF05: publicação F02 passa a ser visível em F04

**Procedimento:** executar a transição integral com o mesmo evento real de F02: confirmar rascunho oculto na vitrine, publicar pela gestão/provedor F02 e fazer nova requisição GET como visitante.

**Esperado:** publicação é refletida sem republicar por F04, sem fixture mockada e sem reiniciar aplicação; o evento elegível aparece na nova leitura. Evento cancelado continua fora da vitrine.

**Evidência:** resposta/render antes e depois, operações realizadas por F02 e horário das requisições.

### F04-T05 — CF06: compra unitária pendente, confirmação e recarga

**Procedimento:** criar evento publicado com lotação 3. Como participante autenticado, comprar uma vez com cartão `4000000000000001`. Registrar tempo da submissão e estado inicial. Recarregar “Meus ingressos” até cinco segundos após a compra, sem esperar o gateway dentro da resposta inicial.

**Esperado:** uma só compra é criada e nasce `pending`; a resposta inicial retorna sem aguardar a liquidação (meta observável de menos de 2 segundos em ambiente local saudável); tela mostra `pendente`, evento e código. Uma recarga busca estado persistido e mostra `confirmado` em até cinco segundos do envio. Uma vaga permanece ocupada antes e depois da confirmação; “Meus ingressos” mostra o item para o comprador.

**Evidência:** timestamps de POST e GET, código/status exibidos, ticket e job associados no banco de teste e contagem de vagas antes/depois.

### F04-T06 — CF06: recusa final `0002` libera a vaga

**Procedimento:** criar evento publicado com lotação 1 e zero compras. Comprar com cartão `4000000000000002`; consultar a tela sem esperar a resposta do gateway inicial e registrar `pending`. Recarregar até receber o resultado terminal, no máximo cinco segundos após compra. Reconsultar disponibilidade pela vitrine e fazer uma segunda compra válida com final `0001`.

**Esperado:** primeira compra nasce pendente e ocupa a vaga; após resposta, ingresso fica `declined`/rótulo `recusado` e deixa de ocupar vaga; segunda compra é aceita, nasce `pending` e passa a ocupar a única vaga. A compra recusada não é apagada e não se transforma em confirmação.

**Evidência:** sequência temporal de estados dos dois ingressos, consulta de disponibilidade e tela após cada recarga.

### F04-T07 — Esgotamento e concorrência no último lugar

**Procedimento A — esgotado:** criar evento publicado de lotação 1. Comprar com final `0001` e, enquanto estiver `pending`, observar a vitrine como participante. Tentar enviar nova compra apesar de uma página já aberta com disponibilidade anterior.

**Esperado A:** a vitrine exibe exatamente `Ingressos esgotados` no lugar da ação de compra; submissão concorrente/defasada também é recusada pelo provedor, sem ingresso/job adicional. Ocupação final permanece igual à lotação.

**Procedimento B — simultâneo:** criar evento novo de lotação 1. Em duas sessões autenticadas distintas, obter token CSRF válido e disparar ao mesmo tempo o POST de compra por ambas (cartões com final `0001`). Não esperar que o gateway confirme antes de observar os resultados iniciais.

**Esperado B:** exatamente uma tentativa cria ingresso `pending`; a outra recebe a resposta de domínio sem vaga e vê exatamente `Ingressos esgotados`; ocupação é 1, nunca 2. A garantia vem de F03/`purchaseTicket()`, não de desabilitação de botão, leitura prévia de vagas ou mutex local de F04.

**Evidência:** timestamps/saídas dos dois POSTs, conteúdo da resposta recusada e contagem/IDs de ingressos e jobs no banco. Repetir o cenário com evento novo em pelo menos duas rodadas; todas devem respeitar a mesma expectativa.

### F04-T08 — Cartão malformado não cria ingresso nem job

**Procedimento:** para evento publicado com uma vaga, submeter com sessão válida e CSRF válido cada entrada: `123`, 15 dígitos, 17 dígitos, letras misturadas e dígitos com espaços. Registrar contagem de tickets, jobs e disponibilidade antes/depois. Em seguida usar número válido de 16 dígitos.

**Esperado:** cada formato inválido é rejeitado antes de `purchaseTicket()`; nenhum ticket/job é criado e a vaga continua disponível. Mensagem de validação é visível. O número de cartão não aparece em resposta de erro ou log. O cartão válido segue o fluxo normal sem persistir o PAN integral.

**Evidência:** resposta/tela por entrada, spy apenas no teste unitário complementar, contagens do banco de teste e inspeção de logs sem expor o valor integral.

### F04-T09 — Venda de parceiro com e-mail coincidente não aparece na lista própria

**Procedimento:** criar participante com e-mail `mesmo@example.test` pela interface. Usando a API real de F05 e chave válida, criar ingresso externo para o mesmo e-mail e evento publicado. Em outra compra, criar ingresso de vitrine pela conta. Recarregar “Meus ingressos”. Consultar os IDs de ambos os tickets na API de parceiro apenas para estabelecer canal e dados de fixture.

**Esperado:** a página mostra o ingresso da vitrine associado à conta e omite o ingresso externo, apesar da igualdade de e-mail. Não deve haver junção, busca ou autorização baseada em `buyerEmail`. O contrato de consulta externa continua podendo retornar seu ingresso via F05.

**Evidência:** respostas da API com IDs/canais de teste, lista HTML da conta e associações persistidas. Remover ou mascarar o e-mail na evidência pública se necessário.

### F04-T10 — Rótulos e campos do ingresso visível

**Procedimento:** observar ingressos de participante nos estados `pending`, `confirmed` e `declined`; usar fixture de estados terminais `cancelled` e `refunded` somente se a avaliação da integração conseguir produzi-los por transição real de F03. Inspecionar cada item de “Meus ingressos”.

**Esperado:** cada item visível tem evento, status em português (`pendente`, `confirmado`, `recusado`, `cancelado`, `estornado`) e código. `checkedIn` não é tratado como status. Nenhuma compra de outro participante aparece.

**Evidência:** capturas/DOM e estados de origem conferidos pela leitura do provedor F03. Estados que não forem alcançáveis via cenário real ficam reportados como dependência pendente, sem inventar resultado.

## 4. Mapa critério → item de contrato

| Critério/critério cross-feature | Itens que comprovam | Cobertura observável |
| --- | --- | --- |
| F04-AC01 | F04-T01, F04-T04 | Elegibilidade da vitrine e transição real de publicação; CF05. |
| F04-AC02 | F04-T05, F04-T06 | Compra unitária sem aguardar gateway, pending e reload para resultado confirmado/recusado; CF06. |
| F04-AC03 | F04-T05, F04-T06, F04-T07 | Ocupação pending/confirmed, liberação na recusa, mensagem exata e capacidade concorrente; CF06. |
| F04-AC04 | F04-T03, F04-T09, F04-T10 | Associação por ID de participante, evento/status/código e isolamento de venda externa; CF04/CF06. |
| F04-AC05 | F04-T08 | Rejeição pré-serviço e ausência de ticket/job/reserva. |
| CF04 (F01 → F04) | F04-T02, F04-T03 | Cadastro/login/logout, sessão real, CSRF, identidade e privacidade. |
| CF05 (F02 → F04) | F04-T01, F04-T04 | Rascunho oculto e publicação real visível após recarga. |
| CF06 (F03 → F04) | F04-T05, F04-T06, F04-T07, F04-T08, F04-T09, F04-T10 | Compra, estados, disponibilidade, corrida, validação prévia e isolamento entre canais. |

## 5. Registro da avaliação

Para cada F04-T01 a F04-T10, o avaliador preenche no relatório de avaliação versionado fora deste contrato:

- veredito `APROVADO` ou `REPROVADO`;
- SHA completo do código avaliado e SHAs dos provedores usados;
- comando/ação exata e resultado observado, com esperado versus obtido;
- arquivo de evidência ou trecho de resposta, sem cartão completo, senha, cookie ou segredo;
- defeito, severidade e condição reproduzível em caso de reprovação.

O relatório é novo a cada rodada e não é sobrescrito. F04 só recebe aprovação quando todos os itens aplicáveis passam e CF04, CF05 e CF06 foram executados com os provedores reais. Gate geral verde, isoladamente, não substitui os itens de UI e integração deste contrato.
