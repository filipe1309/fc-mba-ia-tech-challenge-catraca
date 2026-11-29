# F01 — Fundação e acesso: contrato de avaliação

**Estado:** contrato a executar depois da implementação; não há resultados observados neste documento.
**Feature avaliada:** F01 — Fundação e acesso.
**Critérios de origem:** F01-AC01 a F01-AC04 em `docs/PRD.md`.
**Baseline documental:** `d57cadd`.

## 1. Ambiente

1. Usar clone limpo do repositório na branch candidata de F01 e anotar SHA completo avaliado. Não reaproveitar volumes ou containers de outra avaliação.
2. Host Linux/macOS com Docker e Compose, Git e Node.js LTS. Não instalar PostgreSQL, navegador, dependências npm ou serviços auxiliares no host.
3. Executar `npm run up`; aguardar healthchecks e seed terminarem. O modo padrão usa gateway simulado, sem chave de pagamento real.
4. Endereço web esperado: `http://localhost:3000`. As rotas de identidade previstas são `/signup`, `/login` e `POST /logout`. A chave de parceiro e credenciais locais de demonstração são as definidas em `docs/plano-geral.md`/README final.
5. Executar testes específicos em containers de teste e evitar compartilhamento de banco entre avaliadores. Para verificação de estado limpo, `npm run down` e remoção explícita do volume de teste são pré-condição; não apagar volume do produto em procedimento de preservação de sessão.

### Fixtures estáveis

| Fixture | Identidade/papel esperado | Uso |
| --- | --- | --- |
| `organizador-a@catraca.local` | Organizador A, papel `organizer` | Validação de acesso organizador e identidade consumida por CF01/CF10. |
| `organizador-b@catraca.local` | Organizador B, papel `organizer` | Comparação de identidade distinta e isolamento de propriedade nos consumidores. |
| `participante@catraca.local` | Participante seed, papel `participant` | Negação da área organizadora e acesso de consumidor CF02/CF04. |
| Usuário criado durante procedimento | Nome, e-mail único e senha informados no signup; papel deve ser `participant` | Provar que dados controlados pelo cliente não elevam privilégios. |
| Chave demonstrativa | `catraca-local-partner-key` | Testes de chave válida, ausente e inválida nas rotas de consumidor CF07. |
| Corpo inválido | JSON malformado, por exemplo `{` | Confirmar que chave ausente/inválida falha antes do parsing. |

Senhas de seed: usar os valores locais listados no README final a partir das definições demonstrativas em `docs/plano-geral.md`; nunca registrar senhas em evidência compartilhada. Para testes automatizados, preferir fixtures controladas e segredos mascarados.

## 2. Regras de execução e segurança

- Executar cada item no SHA informado; registrar ferramenta/modelo reais, data UTC e comandos exatos.
- Testes unitários podem isolar criptografia, mas critérios cross-feature usam aplicação, banco, autenticação e middleware de F01 reais. Não substituir serviço de sessão, usuários, guard ou `partnerApiKeyAuth` por mock.
- Para CF01 e CF10, consumidor também deve testar ownership usando usuários-seed A e B reais. F01 autentica papel/identidade; filtragem por proprietário é responsabilidade de F02/F06.
- Para CF02, compra interna deve consumir `AuthPrincipal.userId` de sessão real, sem usar e-mail enviado como identidade.
- Para CF04, manter cookies de duas contas em contextos de navegador isolados e comprovar que logout revoga o cookie anterior.
- Para CF07, enviar chave ausente/incorreta às três rotas de F05 com JSON malformado no POST; autenticação deve ser executada antes do parser.
- Respostas de negação não podem conter nome, métricas, ingressos ou outros dados do recurso protegido. Em falha de armazenamento de sessão, o comportamento é negar acesso.

## 3. Procedimentos e itens verificáveis

| ID | Procedimento | Resultado esperado |
| --- | --- | --- |
| F01-T01 — Bootstrap e seed idempotente | Em clone limpo executar `npm run up`; aguardar saúde e contar usuários-seed. Executar `npm run seed` duas vezes (ou o alvo equivalente dentro do container); recontar identidades e confirmar que nenhum evento/ingresso preexistente foi removido/recriado. Executar `npm run gates`, depois `npm run down`; verificar containers/porta do projeto encerrados. | `up`, seed e gates terminam com código zero; há exatamente dois usuários `organizer` e um `participant` da seed, sem duplicação; dados não relacionados preservados; `down` não remove volumes e deixa serviço web indisponível e nenhum container do projeto em execução. |
| F01-T02 — Signup sem elevação | Enviar signup válido com os campos nome, e-mail e senha; repetir em fixture controlada incluindo `role: "organizer"` e `organizerId` arbitrário. Consultar papel persistido por teste de integração, sem expor hash. | Conta criada como `participant` em todos os casos; nenhum campo do cliente altera papel; hash `scrypt` com salt não é igual à senha em claro; e-mail normalizado e unicidade aplicados. |
| F01-T03 — Sessão, CSRF e logout | Fazer login; comparar identificador de sessão pré/pós autenticação; inspecionar cookie; reiniciar somente processo web preservando banco e reapresentar cookie; enviar POST sem/com CSRF; fazer logout e reapresentar cookie antigo. | ID muda no login; cookie `HttpOnly`, `SameSite=Lax` e `Secure` em HTTPS; sessão persiste após reinício até expirar/invalidar; POST mutável sem CSRF é negado e com token válido passa; logout remove registro e cookie anterior não autoriza; `GET` não realiza logout. |
| F01-T04 — Guard de organizador / R13 | Com visitante, participante e organizador, chamar rota-canário protegida por `requireOrganizer`; observar marcador do handler e corpo da resposta. Fazer signup com papel forjado e repetir. | Visitante e participante são negados antes do handler, sem dados; organizador autenticado passa pelo gate de papel; signup forjado não passa. O guard não é tratado como autorização de propriedade; consumidores fazem essa checagem. |
| F01-T05 — Ordem da chave de parceiro | Em router de contrato de F01, enviar à rota protegida um POST com JSON malformado sem chave, com chave errada e com chave válida. Verificar os marcadores de entrada no parser/handler. | Sem chave e chave errada retornam exatamente status `401` e corpo `{"error":"unauthorized"}` sem chegar ao parser/handler; chave válida avança ao parser e erro JSON é classificado como parsing, nunca `401`. Cabeçalho, chave e corpo não aparecem em logs. |
| F01-T06 — Contratos reais dos consumidores | Depois de F02–F06 integrados, rodar os alvos de contrato CF01, CF02, CF04, CF07 e CF10 listados na seção 4 com stack e banco reais. | Cada consumidor exercita sessão/identidade/middleware reais de F01, passa seu cenário e demonstra comportamento cross-feature. Mocks de F01 invalidam o item. |

## 4. Alvos de teste e procedimentos cross-feature

Os caminhos são alvos planejados, não afirmações de que arquivos ou testes já existam.

| CF | Consumidor e alvo previsto | Procedimento mínimo com F01 real | Evidência funcional exigida |
| --- | --- | --- | --- |
| CF01 — F01 → F02 | F02, `tests/contract/events/f01-access.contract.test.ts` | Logar como A/B reais, criar/publicar evento pela integração F02, tentar listar/abrir/operar cruzado e como participante/visitante. | Identidade de A opera somente eventos próprios; nenhuma resposta cruzada revela dados. F02 valida proprietário antes de revelar recurso. |
| CF02 — F01 → F03 | F03, `tests/contract/ticketing/f01-participant.contract.test.ts` | Comprar pelo fluxo interno com participante autenticado; repetir sem sessão e com sessão inválida. | Compra válida associa o `userId` autenticado; tentativa anônima não cria ingresso nem job; e-mail do request não substitui principal. |
| CF04 — F01 → F04 | F04, `tests/contract/storefront/f01-session.contract.test.ts` | Registrar/login, comprar com sessão real, consultar Meus ingressos em sessão própria e de outra conta, fazer logout e repetir cookie. | Fluxos dependem de identidade real; cada participante vê somente os próprios ingressos e logout revoga acesso. |
| CF07 — F01 → F05 | F05, `tests/contract/partner/f01-api-key.contract.test.ts` | Nas três rotas, enviar sem chave e chave errada; para compra usar corpo JSON malformado. Depois repetir com chave válida. | Os seis casos de chave inválida retornam `401 unauthorized` antes de parsing; chave válida alcança validação/handler. F05 usa middleware compartilhado real. |
| CF10 — F01 → F06 | F06, `tests/contract/organizer/f01-access.contract.test.ts` | A cria E1; B acessa lista, URL direta e mutações de E1; repetir como participante e visitante. | B/participante/visitante não recebem nenhum dado de E1 nem operam recurso; URL direta também nega; A autenticado pode acessar recurso próprio. |

Para cada contrato cross-feature, iniciar `npm run up` com dependências reais integradas e executar o alvo correspondente no container de teste: `docker compose -f compose.test.yaml run --rm test npm exec vitest run tests/contract/events/f01-access.contract.test.ts` (CF01); `docker compose -f compose.test.yaml run --rm test npm exec vitest run tests/contract/ticketing/f01-participant.contract.test.ts` (CF02); `docker compose -f compose.test.yaml run --rm test npm exec vitest run tests/contract/storefront/f01-session.contract.test.ts` (CF04); `docker compose -f compose.test.yaml run --rm test npm exec vitest run tests/contract/partner/f01-api-key.contract.test.ts` (CF07); e `docker compose -f compose.test.yaml run --rm test npm exec vitest run tests/contract/organizer/f01-access.contract.test.ts` (CF10). Esses são alvos futuros dos consumidores, não arquivos/testes declarados como existentes. Registrar o comando e a saída observada na avaliação.

## 5. Campos de evidência

Registrar um bloco por item e por execução. Evidência observada deve vir da saída real do comando, resposta HTTP, inspeção de cookie/banco ou efeito visível; não completar campos por inferência.

| Campo | Conteúdo exigido |
| --- | --- |
| `item_id` | ID de F01-T01 a F01-T06 ou CF01/CF02/CF04/CF07/CF10. |
| `criterion_ids` | Critério(s) F01-AC e CF relacionados. |
| `evaluated_sha` | SHA completo do commit de código avaliado, anterior ao commit do relatório. |
| `timestamp_utc` | Data/hora UTC da execução. |
| `tool_model` | Ferramenta e modelo reais do avaliador. |
| `environment` | Sistema, versões Docker/Node e identificador do projeto Compose/banco isolado. |
| `fixture` | Identidade e papel usados; mascarar senha, cookie e chave. |
| `command_or_action` | Comando literal executado ou passos de navegador/HTTP reproduzíveis. |
| `expected` | Status, corpo, estado, efeito de persistência ou ausência de efeito exigido. |
| `observed` | Saída/status/corpo/efeito efetivamente visto; incluir arquivo/trecho de log ou evidência anexada. |
| `verdict` | `PASS` somente quando observado satisfaz esperado; caso contrário `FAIL`. |
| `evidence_ref` | Caminho relativo da captura/saída mascarada no relatório de avaliação. |
| `notes` | Limitações, falhas de infraestrutura ou dependências ainda não executadas; nunca inventar sucesso. |

## 6. Matriz de rastreabilidade — critérios F01 e dependências

| Critério F01 do PRD | Item(ns) verificável(is) | CF cobertos neste contrato ou nos consumidores | Limite de responsabilidade |
| --- | --- | --- | --- |
| F01-AC01 | F01-T01 | — | Harness/seed/gates; não comprova implementação das demais features. |
| F01-AC02 | F01-T02, F01-T03 | CF02 (F03), CF04 (F04) | Cadastro/login/logout e sessão são reais; criação/filtragem de ingressos é comportamento do consumidor. |
| F01-AC03 (R13) | F01-T02, F01-T03, F01-T04 | CF01 (F02), CF10 (F06) | F01 impõe papel; F02/F06 provam escopo por proprietário e não exposição em URL/lista/ação. |
| F01-AC04 | F01-T05 | CF07 (F05) | F01 autentica antes do parser; F05 instala o middleware nas três rotas reais. |

CF01, CF02, CF04, CF07 e CF10 devem também constar do relatório do respectivo consumidor e usar F01 real. Sua execução depende da integração das features indicadas; resultado ausente permanece não avaliado, nunca presumido aprovado.

## 7. Dependências e estado de avaliação

- F01 é Wave 1 e não consome feature de produto.
- CF01 requer F02; CF02 requer F03; CF04 requer F04; CF07 requer F05; CF10 requer F06. A ordem segue o grafo do PRD: F01 → F02 → F03 → consumidores F04/F05/F06.
- A avaliação independente de F01 pode aprovar os itens próprios F01-T01 a F01-T05 após implementação. F01-T06 e os cinco CF só ficam aprovados quando consumidores integrados forem exercitados com F01 real.
- Nenhuma evidência, execução, aprovação ou implementação é declarada neste baseline documental.