# Avaliação suplementar independente — F01 Secure cookie em HTTPS

- **Veredito do checkpoint de provedor:** `PASS` para F01-T01 a F01-T05, com desvio de ambiente não bloqueante documentado.
- **Escopo desta avaliação:** fechar a evidência HTTPS ausente em F01-T03 e revisar o conjunto de evidências próprias F01 já existente.
- **SHA de código avaliado:** `ce7a88b16998e18d9901a89c284b130003d12ae5`.
- **Data/hora UTC:** `2026-11-30T12:01:50Z`.
- **Ferramenta/modelo:** execução prática pelo coordenador com GitHub Copilot / GPT-6 Luna; revisão independente de escopo/veredito pelo agente `code-reviewer` (modelo específico não informado pelo agente; não inferido).
- **Relatório anterior preservado:** [avaliação F01 de 2026-11-30](../../../../../../.worktrees/f01-evaluation-2026-11-29/docs/features/F01-foundation/evaluations/F01-foundation-evaluation-2026-11-30.md). Este documento novo não altera nem sobrescreve seu conteúdo.

## Ambiente e isolamento

- Sistema: macOS; Node.js do host `v25.4.0` (não LTS); a aplicação e os gates foram executados nas imagens de Node 24 do projeto; PostgreSQL 17 Alpine.
- Worktree de código avaliado: `.worktrees/f01-tls-https-eval`, detached em `ce7a88b16998e18d9901a89c284b130003d12ae5`.
- Worktree de implementação permanece isolada em `.worktrees/f01-impl`; nenhum arquivo de produto foi alterado.
- Projeto Compose exclusivo: `catraca-f01-tls`; volume de dados exclusivo `catraca-f01-tls_catraca-data`.
- TLS local: certificado autoassinado temporário para `localhost`, com Nginx como terminador TLS e proxy para o serviço web; `COOKIE_SECURE=true` e `TRUST_PROXY=true` somente na configuração efêmera do ambiente de avaliação.
- Após o teste, `docker compose ... down` removeu serviços/rede sem remover volume. Configuração temporária, script de sonda, certificado e chave foram apagados.
- Não foram incluídos valores de cookie, sessão, segredo ou credencial neste relatório.

## Evidência suplementar de F01-T03

**Ação:** GET real por HTTPS em `https://localhost:43131/login`, através do proxy TLS, com o serviço de aplicação e banco do Compose isolado. Um script sanitizador leu o cabeçalho `Set-Cookie` em memória e imprimiu somente booleanos e o status.

**Comando executado para os gates no código avaliado:** `npm --prefix .worktrees/f01-impl run gates`.

**Comando executado para a sonda sanitizada:** `node .worktrees/f01-tls-https-eval/check-secure-cookie.mjs`.

**Resultado observado da sonda:**

```json
{"status":"200","httpOnly":true,"secure":true,"sameSiteLax":true,"sessionValueOmitted":true}
```

A resposta foi HTTP 200. O cabeçalho da sessão não foi impresso; o teste confirmou que os atributos `HttpOnly`, `Secure` e `SameSite=Lax` estavam presentes. O código de produto permaneceu exatamente no SHA avaliado.

### Gates executados nesta rodada

`npm --prefix .worktrees/f01-impl run gates` terminou com código zero. Resultado: lint, typecheck e build aprovados; 7 arquivos de teste e 10 testes aprovados. O harness Compose de gates removeu seu container e rede temporários.

## Vereditos F01 próprios

| Item | Veredito | Evidência considerada |
|---|---|---|
| F01-T01 — Bootstrap, seed idempotente, gates e down | `PASS` com desvio de ambiente | Evidências práticas do relatório anterior, gates completos repetidos nesta rodada, Compose de avaliação isolado e preservação do volume. O host não era Node LTS; a aplicação executou em Node 24 no container. |
| F01-T02 — Signup sem elevação de papel | `PASS` | Relatório anterior: signup real, papel participant apesar de campos adversariais, normalização, hash e CSRF. |
| F01-T03 — Sessão, CSRF, logout e cookie | `PASS` combinado | Relatório anterior: rotação de ID, persistência após restart, CSRF, logout, remoção da sessão e replay negado. Esta rodada completa o ramo HTTPS com `Secure=true`, `HttpOnly=true` e `SameSite=Lax=true`. |
| F01-T04 — Guard de papel do organizador / R13 | `PASS` para o guard de papel | Relatório anterior: visitante e participant negados antes do handler; organizer autenticado autorizado pelo gate de papel. Ownership de recursos permanece com consumidores. |
| F01-T05 — Chave parceira antes do parser | `PASS` | Relatório anterior: chave ausente/inválida vence JSON malformado; chave válida avança ao parser; nenhum segredo em logs. |

A revisão independente do agente `code-reviewer` confirmou que a evidência nova fecha a lacuna HTTPS de T03 e que os critérios próprios F01-T01..05 podem ser aprovados independentemente dos CF, conforme a seção 7 do contrato F01. A revisão também manteve explícito o desvio de Node host não LTS.

## Limites que permanecem

- CF01, CF02, CF04, CF07 e CF10 continuam pendentes de seus consumidores reais; não são aprovados por este relatório.
- F01 ainda não foi integrada à `main` nem publicada em PR. Este checkpoint é somente de prontidão do provedor F01.
- A avaliação não demonstra compatibilidade da execução de scripts host em Node LTS. O código/runtime de aplicação foi testado no container Node 24, e a divergência do host permanece como limitação de ambiente, não como falha funcional observada.
- O relatório anterior permanece imutável; este relatório suplementar é uma nova evidência e veredito para a lacuna identificada.
