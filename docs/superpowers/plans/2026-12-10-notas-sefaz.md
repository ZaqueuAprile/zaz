# Notas de compra da SEFAZ — plano de implementação

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** NF-e de compra vira lançamento `a_conferir` (uma por parcela), pelo envio do XML no Hub já e, com o certificado A1, pela busca automática na Distribuição DF-e da SEFAZ.

**Architecture:** Lógica pura em `supabase/functions/_shared/nfe/` (parser, mapeamento, importação com porta de store, certificado, cliente DF-e, sincronização), três Edge Functions finas (`fin-nfe-xml`, `fin-nfe-certificado`, `fin-nfe-sync`), uma migração e as telas Notas / Configurar / Conferir no app.

**Tech Stack:** Supabase Postgres (RLS, `security definer set search_path = ''`), Deno Edge Functions, `fast-xml-parser@5.12.1`, `node-forge@1.4.4`, Vite + React 19 + TS, Vitest, PGlite.

**Spec:** `docs/superpowers/specs/2026-12-10-notas-sefaz-design.md`

## Global Constraints

- Dinheiro em centavos inteiros; `"1234.56"` do XML → `123456` sem passar por float (parse de string). Datas `AAAA-MM-DD`.
- Só NF-e modelo 55. Destinatário (`dest/CNPJ`) = `restaurants.cnpj` (só dígitos), senão recusada.
- `unique (restaurant_id, chave)` em `fin_nfe`; importar a mesma chave de novo não cria nada.
- Lançamentos de nota: `status = 'a_conferir'`, `origin = 'sefaz'`, `kind = 'saida'`, `receipt_path = '<rid>/nfe/<chave>.xml'`; nunca folha de sócio.
- Descrição: `NF <nNF> — <fornecedor>` e, com mais de uma duplicata, ` (<i>/<n>)`.
- Gerente: não vê `fin_nfe*`, nem lançamento `sefaz` não confirmado, nem arquivos em `<rid>/nfe/`; aba Notas só para `acesso.admin`.
- Certificado: `.pfx` e senha cifrados com AES-256-GCM e chave da variável `FIN_NFE_KEY` (32 bytes em base64); a tabela `fin_nfe_certificados` não tem acesso nenhum de `authenticated`/`anon`.
- Só o evento Ciência da operação (`210210`). Nunca outro evento.
- Busca: no máximo 5 lotes por restaurante por rodada; `cStat 137` ou `656` → `proxima_em = agora + 1 h`.
- Variáveis: `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`, `SUPABASE_ANON_KEY`, `FIN_NFE_KEY`, `CRON_SECRET`, `APP_ORIGIN` (se o padrão das outras funções usar). Nada disso no app.
- Logs: só ids, chave, NSU, cStat. Nada de conteúdo da nota nem do certificado.
- Textos de resultado do envio (exatos): `'Lançada'` (+ ` (N parcelas)` quando N > 1), `'Já estava no Hub'`, `'Recusada: nota de outro CNPJ'`, `'Não é uma NF-e'`, `'Cancelamento registrado'`, `'Arquivo grande demais'`.
- Fixtures sintéticos (CNPJs de teste); nunca nota real de cliente.

## Review Focus

- Mesma nota chegando por XML e depois pela SEFAZ (ou o inverso) → um só conjunto de lançamentos. Teste na Task 3.
- Cancelamento que chega antes do XML da nota → a nota nunca é lançada. Teste na Task 3.
- Valores como `"10"`, `"10.5"`, `"0.01"`, `"1234.56"` → 1000, 1050, 1, 123456 (sem erro de arredondamento). Teste na Task 2.
- Nota com `dup` cuja soma difere de `vNF` → segue as duplicatas. Teste na Task 2.
- Certificado de outra empresa (raiz diferente) ou vencido → recusado com mensagem clara, nada é guardado. Teste na Task 5.

---

### Task 1: Banco — notas, itens, ligação, sincronização, certificados, RLS

**Files:**
- Create: `supabase/migrations/20261210000200_fin_nfe.sql`, `supabase/functions/_shared/db.fin-nfe.test.ts`

**Interfaces — Produces:**
- `fin_settings.uf text not null default 'BA'` (sigla); `restaurants.cnpj` passa a ser editável só por suporte via `fin_set_cnpj(rid uuid, p_cnpj text, p_uf text)` (valida 14 dígitos e sigla de UF; grava só dígitos).
- `fin_nfe` (colunas do spec, "A nota"), `fin_nfe_itens`, `fin_nfe_lancamentos (nfe_id, entry_id references fin_entries on delete cascade, parcela int, duplicate_of uuid references fin_entries on delete set null, primary key (nfe_id, parcela))`, `fin_nfe_sync`, `fin_nfe_certificados` (colunas do spec). `fin_nfe.alerta_dispensado boolean not null default false` para o alerta de cancelada depois de aprovada.
- RLS: select em `fin_nfe`, `fin_nfe_itens`, `fin_nfe_lancamentos`, `fin_nfe_sync` para `fin_can_admin`; nenhuma escrita do app; `fin_nfe_certificados` sem grant para `anon`/`authenticated`.
- `fin_nfe_dismiss_alert(p_id uuid)` (admin). `fin_nfe_cert_status(rid uuid) returns table (cnpj text, titular text, valido_ate date, ultima_em timestamptz, proxima_em timestamptz, ultimo_status text, ultimo_erro text, notas_ultima int)` (admin).
- `fin_entries_all` estendida: `origin not in ('bot','sefaz') or status = 'confirmado' or fin_can_admin(restaurant_id)` (substitui a condição do bot de `20261210000000/100`, mantendo o resto igual). `fin_can_see_receipt`/`fin_can_write_receipt`: `nfe/` tem a mesma regra de `bot/`.

- [ ] **Step 1: Write the failing tests:** gerente liberada não vê `fin_nfe` nem lançamento `sefaz` a conferir, vê depois de aprovado; dona vê; `fin_nfe_certificados` inacessível a dona e suporte (`42501`); chave duplicada no mesmo restaurante falha e em outro passa; `fin_set_cnpj` só suporte, recusa CNPJ com 13 dígitos; `fin_nfe_cert_status` devolve os campos públicos para admin e nada para gerente; leitura e escrita de `<rid>/nfe/x.xml` seguem a regra de `bot/`.
- [ ] **Step 2:** `npx vitest run supabase/functions/_shared/db.fin-nfe.test.ts` → FAIL.
- [ ] **Step 3:** Escrever a migração.
- [ ] **Step 4:** `npx vitest run supabase/functions/_shared/` → PASS.
- [ ] **Step 5: Commit** `feat(fin-nfe): tabelas das notas, certificados e regras de acesso`.

### Task 2: Parser da NF-e e mapeamento para lançamentos

**Files:**
- Create: `supabase/functions/_shared/nfe/xml.ts`, `xml.test.ts`, `supabase/functions/_shared/nfe/lancamentos.ts`, `lancamentos.test.ts`, `supabase/functions/_shared/nfe/fixtures/` (XMLs sintéticos)
- Modify: `supabase/functions/deno.json` (import `fast-xml-parser`), `package.json` (devDependency `fast-xml-parser@5.12.1`)

**Interfaces — Produces:**
```ts
export interface Nota {
  chave: string; numero: string; serie: string; emitidaEm: string
  emitenteCnpj: string; emitenteNome: string; destCnpj: string | null
  valorCents: number; duplicatas: { n: string; vencimento: string; valorCents: number }[]
  pagamentos: string[] // tPag
  itens: { n: number; codigo: string; descricao: string; ncm: string; cfop: string; unidade: string; quantidade: string; valorUnitCents: number; valorCents: number }[]
}
export type Documento =
  | { tipo: 'nfe'; nota: Nota }
  | { tipo: 'resumo'; chave: string; emitenteCnpj: string; emitenteNome: string; emitidaEm: string; valorCents: number }
  | { tipo: 'cancelamento'; chave: string; em: string }
  | { tipo: 'outro' }
export function lerDocumento(xml: string): Documento // nunca lança; XML inválido → { tipo: 'outro' }
export function centavos(v: string): number // "1234.56" → 123456, sem float
export interface Parcela { parcela: number; amountCents: number; dueOn: string; paidOn: string | null; paymentMethod: 'pix'|'dinheiro'|'boleto'|'cartao_pj'|'debito'|'transferencia' | null; description: string; competenceOn: string }
export function parcelasDaNota(nota: Nota): Parcela[]
```
- `lerDocumento` aceita `nfeProc`, `NFe`, `resNFe`, `procEventoNFe`/`resEvento` (cancelamento = `tpEvento 110111`), com ou sem namespace/prefixo; só modelo 55. `emitenteNome` = `xFant` || `xNome`. `chave` = `Id` de `infNFe` sem o prefixo `NFe`.
- `parcelasDaNota`: regras do spec ("Da nota para lançamentos").

- [ ] **Step 1: Write the failing tests:** `centavos` nos 4 casos da Review Focus; fixtures `com-duplicatas.xml` (3 dup, soma ≠ vNF → 3 parcelas com os `vDup`), `pix-avista.xml` (1 parcela paga na emissão, `pix`), `sem-pag.xml` (a pagar, vence na emissão), `cartao.xml` (`03` → `cartao_pj`, pago), `nfe-sem-proc.xml` (raiz `NFe`), `resumo.xml`, `cancelamento.xml`, `nfce.xml` (modelo 65 → `outro`), `nao-xml.txt` → `outro`; descrição com e sem `(i/n)`; itens lidos com quantidade como string.
- [ ] **Step 2:** `npx vitest run supabase/functions/_shared/nfe/` → FAIL.
- [ ] **Step 3:** Implementar.
- [ ] **Step 4:** Mesmo comando → PASS.
- [ ] **Step 5: Commit** `feat(fin-nfe): leitura da NF-e e parcelas`.

### Task 3: Importação idempotente (porta de store + fake)

**Files:**
- Create: `supabase/functions/_shared/nfe/importar.ts`, `importar.test.ts`, `supabase/functions/_shared/nfe/store.ts` (porta + `FakeNfeStore`)

**Interfaces:**
- Consumes: `Documento`, `parcelasDaNota` (Task 2); `sugerirContaBot`, `ContaBot` (`finbot/conta.ts`).
- Produces:
```ts
export type ResultadoImportacao =
  | { status: 'lancada'; parcelas: number; nfeId: string } | { status: 'ja_existia' }
  | { status: 'recusada_cnpj' } | { status: 'nao_nfe' } | { status: 'cancelamento' } | { status: 'resumo'; chave: string }
export interface NfeStore { /* restaurante (cnpj, timezone), nota por chave, inserir nota/itens/ligações, salvar XML, classificacao, findDuplicate, insertEntry (mes_fechado|outro), descartar lançamentos a_conferir da nota, marcar cancelada */ }
export async function importarDocumento(p: { restaurantId: string; xml: string; origem: 'xml' | 'sefaz'; store: NfeStore; log: (e: string, d: Record<string, unknown>) => void }): Promise<ResultadoImportacao>
export function textoResultado(r: ResultadoImportacao): string // textos exatos da Global Constraints
```
- Regras: spec "A nota", "Da nota para lançamentos", "Cancelamento". Nota já existente como `resumo` + chega `nfe` → completa e lança. Já `lancada` ou `cancelada` → `ja_existia` (cancelada não lança nunca). `mes_fechado` numa parcela → nota fica `lancada`, `motivo = 'Mês fechado.'` e as outras parcelas seguem.
- O implementador define a porta `NfeStore` com o mínimo que `importarDocumento` usa e escreve o `FakeNfeStore`.

- [ ] **Step 1: Write the failing tests:** lança 3 parcelas com conta sugerida e `receipt_path`; mesma chave de novo → `ja_existia`; XML depois de `sefaz` → `ja_existia`; resumo e depois nfe → lança; cancelamento antes → nota `cancelada`, XML depois → `ja_existia` e nenhum lançamento; cancelamento depois de lançar com parcelas a conferir → `descartado`; com parcela `confirmado` → continua confirmada e nota `cancelada` com alerta; outro CNPJ → `recusada_cnpj` e nota `recusada` gravada; duplicado marca `duplicate_of`; mês fechado numa parcela.
- [ ] **Step 2:** `npx vitest run supabase/functions/_shared/nfe/importar.test.ts` → FAIL.
- [ ] **Step 3:** Implementar.
- [ ] **Step 4:** PASS.
- [ ] **Step 5: Commit** `feat(fin-nfe): importação de notas sem repetir`.

### Task 4: Store do Supabase e Edge Function `fin-nfe-xml`

**Files:**
- Create: `supabase/functions/_shared/nfe/supabase-store.ts`, `supabase-store.test.ts`, `supabase/functions/_shared/nfe/enviar-xml.ts`, `enviar-xml.test.ts`, `supabase/functions/fin-nfe-xml/index.ts`
- Modify: `supabase/config.toml` (se o padrão exigir), `README.md` (seção "Hub Aprile — notas da SEFAZ": variáveis, deploy, envio de XML)

**Interfaces:**
- Consumes: `NfeStore`, `importarDocumento`, `textoResultado` (Task 3).
- Produces: `createSupabaseNfeStore(client): NfeStore`; `handleEnviarXml(body: { restaurantId: string; arquivos: { nome: string; xml: string }[] }, deps: { podeAdmin: (rid: string) => Promise<boolean>; store: NfeStore; log }): Promise<HttpResult>` → `200 { resultados: { nome, texto }[] }`, `403` sem admin, `400` com mais de 50 arquivos; arquivo > 1 MB → `'Arquivo grande demais'`.
- `index.ts`: padrão de `staff-admin` (CORS com `serveJson`, usuário pelo JWT do cabeçalho; `podeAdmin` chama `rpc('fin_can_admin')` com o cliente do usuário); store com service role.

- [ ] **Step 1: Write the failing tests:** store com `fake-supabase.ts` (23505 → `ja_existia`, FIN01 → `mes_fechado`, upload do XML em `<rid>/nfe/<chave>.xml`); `handleEnviarXml`: 403, 400, resultados na ordem dos arquivos, arquivo grande.
- [ ] **Step 2:** FAIL. **Step 3:** Implementar. **Step 4:** `npx vitest run supabase/functions/` e `npx tsc -p supabase/tsconfig.json --noEmit` limpos.
- [ ] **Step 5: Commit** `feat(fin-nfe): envio de XML pelo Hub`.

### Task 5: Certificado A1 — cifra, leitura do .pfx e Edge Function `fin-nfe-certificado`

**Files:**
- Create: `supabase/functions/_shared/nfe/certificado.ts`, `certificado.test.ts`, `supabase/functions/fin-nfe-certificado/index.ts`
- Modify: `supabase/functions/deno.json`, `package.json` (`node-forge@1.4.4`, `@types/node-forge`)

**Interfaces — Produces:**
```ts
export async function cifrar(chaveB64: string, dados: Uint8Array): Promise<string> // base64(iv|ciphertext)
export async function decifrar(chaveB64: string, cifrado: string): Promise<Uint8Array>
export interface Certificado { cnpj: string; titular: string; validoAte: string; certPem: string; keyPem: string }
export function abrirPfx(pfx: Uint8Array, senha: string): Certificado // lança ErroCertificado('Senha errada' | 'Arquivo não é um certificado A1' | 'Certificado sem CNPJ')
export function conferirCertificado(c: Certificado, cnpjRestaurante: string, hoje: string): string | null // null ok; senão 'Certificado de outra empresa' | 'Certificado vencido'
export async function handleCertificado(body: { restaurantId: string; acao: 'enviar' | 'remover'; pfxBase64?: string; senha?: string }, deps): Promise<HttpResult>
```
- CNPJ do certificado ICP-Brasil: OID `2.16.76.1.3.3` no SAN, ou o `CN` no formato `NOME:CNPJ`. Cifra com WebCrypto (AES-GCM, IV de 12 bytes).
- `enviar`: admin; abre, confere, cifra pfx e senha, `upsert` em `fin_nfe_certificados`, responde `{ cnpj, titular, validoAte }`. `remover`: apaga a linha e zera `fin_nfe_sync`.

- [ ] **Step 1: Write the failing tests:** gerar no teste um pfx autoassinado com `node-forge` (CN `EMPRESA TESTE:12345678000199`, validade conhecida); `abrirPfx` com senha certa e errada; `conferirCertificado` (mesma raiz filial `12345678000270` ok, outra raiz, vencido); `cifrar`/`decifrar` ida e volta e falha com chave errada; `handleCertificado` 403 sem admin, salva só cifrado (o teste confere que o valor salvo não contém a senha nem os bytes do pfx), remover.
- [ ] **Step 2:** FAIL. **Step 3:** Implementar. **Step 4:** PASS + tsc das funções limpo.
- [ ] **Step 5: Commit** `feat(fin-nfe): certificado A1 cifrado`.

### Task 6: Cliente da Distribuição DF-e e evento de ciência

**Files:**
- Create: `supabase/functions/_shared/nfe/dfe.ts`, `dfe.test.ts`, `supabase/functions/_shared/nfe/evento.ts`, `evento.test.ts`

**Interfaces — Produces:**
```ts
export interface Transporte { post(url: string, soapAction: string, envelope: string): Promise<string> } // TLS com certificado de cliente fica no adaptador
export interface RetornoDistribuicao { cStat: string; xMotivo: string; ultNSU: string; maxNSU: string; docs: { nsu: string; schema: string; xml: string }[] }
export function envelopeDistNSU(p: { cnpj: string; cUF: number; ultNSU: string }): string
export async function lerRetornoDistribuicao(xml: string): Promise<RetornoDistribuicao> // docZip: base64 → gunzip (DecompressionStream) → texto
export function eventoCiencia(p: { chave: string; cnpj: string; agora: Date; certPem: string; keyPem: string }): string // XML assinado (XMLDSig enveloped, RSA-SHA1, C14N), envelope de envio de lote
export function criarTransporteDeno(cert: { certPem: string; keyPem: string }): Transporte // Deno.createHttpClient({ cert, key })
export const URL_DISTRIBUICAO: string; export const URL_EVENTO: string // produção do Ambiente Nacional, conferidas na documentação
export const UF_IBGE: Record<string, number>
```
- `infEvento` gerado já canônico (sem espaços, atributos em ordem); `DigestValue` = SHA-1 base64 do `infEvento` canônico com o namespace; `SignatureValue` sobre o `SignedInfo` canônico; `X509Certificate` = corpo do PEM.

- [ ] **Step 1: Write the failing tests:** envelope com CNPJ, cUF, ultNSU de 15 dígitos e `tpAmb 1`; retorno com 2 `docZip` (gerados no teste com `CompressionStream('gzip')`) → textos certos; `cStat` e NSUs lidos; `eventoCiencia` com certificado de teste: `tpEvento 210210`, `Id = ID210210<chave>01`, digest confere com o recalculado, assinatura verifica com a chave pública (forge); `criarTransporteDeno` existe (sem teste de rede).
- [ ] **Step 2:** FAIL. **Step 3:** Implementar. **Step 4:** PASS.
- [ ] **Step 5: Commit** `feat(fin-nfe): cliente da distribuição de DF-e e ciência da operação`.

### Task 7: Sincronização e Edge Function `fin-nfe-sync`

**Files:**
- Create: `supabase/functions/_shared/nfe/sincronizar.ts`, `sincronizar.test.ts`, `supabase/functions/fin-nfe-sync/index.ts`
- Modify: `README.md` (agendamento no `pg_cron`, `FIN_NFE_KEY`, plano B se o certificado de cliente não funcionar)

**Interfaces:**
- Consumes: Tasks 3, 5, 6.
- Produces: `sincronizarRestaurante(p: { restaurantId: string; agora: Date; deps: { store: NfeStore & SyncStore; transporte: Transporte; cert: Certificado; log } }): Promise<{ novas: number; status: string }>` e `sincronizarTodos(...)`. `SyncStore`: ler/gravar `fin_nfe_sync`, listar restaurantes com certificado.
- Regras: spec "Busca automática na SEFAZ". `resumo` → `importarDocumento` (grava resumo) + envia ciência (falha na ciência só registra). Certificado vencido → não consulta, `ultimo_erro = 'Certificado vencido'`. Erros em português: `'SEFAZ fora do ar'`, `'Certificado recusado'`, `'Consultas demais, tentando de novo em 1 hora'`.
- `index.ts`: exige `x-cron-secret`, decifra cada certificado com `FIN_NFE_KEY`, monta o transporte Deno, roda `sincronizarTodos`.

- [ ] **Step 1: Write the failing tests (transporte falso):** `proxima_em` no futuro → não consulta; 138 com 2 docs e `ultNSU < maxNSU` → segue até 5 lotes e para; 137 → +1 h; 656 → +1 h com o erro; resumo dispara uma ciência; procNFe lança; cancelamento descarta; exceção de rede → `'SEFAZ fora do ar'` e NSU não anda; vencido não consulta.
- [ ] **Step 2:** FAIL. **Step 3:** Implementar. **Step 4:** PASS + tsc das funções.
- [ ] **Step 5: Commit** `feat(fin-nfe): busca automática das notas na SEFAZ`.

### Task 8: Hub — aba Notas, Conferir com nota, Configurar com CNPJ e certificado

**Files:**
- Create: `aprile/app/src/pages/fin/Notas.tsx`, `Notas.test.tsx`, `aprile/app/src/fin/apiNfe.ts`, `apiNfe.test.ts`
- Modify: `aprile/app/src/pages/Financeiro.tsx`, `aprile/app/src/pages/fin/Conferir.tsx` (+ teste), `aprile/app/src/pages/fin/Configurar.tsx` (+ teste)

**Interfaces:**
- `apiNfe.ts`: `notas(rid, from, to)`, `nota(id)` (com itens e lançamentos ligados), `enviarXmls(rid, files: File[])` (lê texto no navegador e chama `functions.invoke('fin-nfe-xml')`; devolve `{ nome, texto }[]`), `dispensarAlerta(id)`, `alertasCancelada(rid)`, `statusCertificado(rid)`, `enviarCertificado(rid, file, senha)` / `removerCertificado(rid)` (`functions.invoke('fin-nfe-certificado')`), `salvarCnpj(rid, cnpj, uf)`.
- **Notas** (aba depois de "Conferir", só `acesso.admin`): sem CNPJ cadastrado → `Cadastre o CNPJ do restaurante em Configurar.`; botão "Enviar XML" (input múltiplo `.xml`), resultados por arquivo; seletor de mês; lista (dd/mm, fornecedor, `NF <n>`, valor, situação `Lançada` / `Aguardando XML` / `Cancelada` / `Recusada`, motivo); detalhe com itens (descrição, qtd unidade, valor) e lançamentos ligados; alertas "Nota cancelada depois de aprovada" com **Dispensar**.
- **Conferir:** item com `origin = 'sefaz'` mostra `Nota <n> de <fornecedor>` e o link **Ver nota** (abre o detalhe da aba Notas por rota `#financeiro/notas/<id>` ou modal — escolha do implementador seguindo o roteamento existente) no lugar da miniatura; alerta de cancelada no topo.
- **Configurar → Notas da SEFAZ:** CNPJ e UF (edição só suporte); certificado (admin): enviar `.pfx` + senha, mostra titular/CNPJ/validade, aviso a 30 dias do vencimento, remover com confirmação; estado da última busca.

- [ ] **Step 1: Write the failing tests:** aba só para admin; sem CNPJ mostra o aviso; envio mostra os textos por arquivo; lista e detalhe; Dispensar; Conferir com `Ver nota`; Configurar: suporte edita CNPJ, dona não; enviar certificado chama a função com o arquivo em base64 e mostra titular; aviso de vencimento; remover pede confirmação.
- [ ] **Step 2:** FAIL. **Step 3:** Implementar. **Step 4:** `npx vitest run` e `npm run build` limpos.
- [ ] **Step 5: Commit** `feat(fin-nfe): aba Notas e certificado no Hub`.
