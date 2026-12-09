# Bot de comprovantes — plano de implementação

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Um número de WhatsApp da Aprile lê fotos/PDFs/textos de pagamento nos grupos do financeiro de cada restaurante e cria lançamentos `a_conferir`, que a dona ou a Aprile aprovam numa fila no Hub.

**Architecture:** Nova Edge Function `fin-bot-webhook` (Deno) que recebe o webhook da uazapi e chama `handleFinBotWebhook` em `supabase/functions/_shared/finbot/` — lógica pura com portas (store, uazapi, leitor) e um `FakeFinBotStore` para testes, como em `_shared/bot/`. Uma migração cria `fin_bot_groups` e `fin_bot_messages`, deixa `fin_entries.account_id` opcional fora de `confirmado` e restringe a aprovação. No app, uma aba "Conferir" e uma seção em Configurar.

**Tech Stack:** Supabase Postgres (RLS, `security definer set search_path = ''`), Deno Edge Functions, `@anthropic-ai/sdk`, uazapi v2, Vite + React 19 + TS, Vitest, PGlite (`createTestDb`).

**Spec:** `docs/superpowers/specs/2026-12-09-bot-comprovantes-design.md`

## Global Constraints

- Dinheiro em centavos inteiros (`bigint`/`number` inteiro). Datas `AAAA-MM-DD`; "hoje" no fuso do restaurante (`restaurants.timezone`).
- Interface em português, funciona a partir de 360 px de largura.
- Só `status = 'confirmado'` conta em DRE, fluxo, painéis e saldos. Um lançamento do bot nunca nasce confirmado.
- O bot nunca escolhe folha de sócio (`fin_is_partner_account`), folha inativa, nem folha `receita` para saída ou não-`receita` para entrada.
- `fin_bot_messages.external_id` único: reenvio do webhook não duplica nada.
- Funções SQL novas: `security definer set search_path = ''`, `revoke execute ... from public, anon` e grant explícito.
- Segredos só em variáveis da função: `UAZAPI_BASE_URL`, `FIN_BOT_INSTANCE_TOKEN`, `FIN_BOT_WEBHOOK_SECRET`, `ANTHROPIC_API_KEY`, `FIN_BOT_MODEL` (padrão `claude-sonnet-5-5`), `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`. Nada disso no app nem no repositório.
- Arquivo do comprovante: `fin-comprovantes/<restaurant_id>/bot/<external_id>.<ext>`; imagem jpeg/png/webp ou PDF, até 10 MB.
- Conteúdo de foto/texto do cliente não vai para log; log só com ids, status e motivo.
- Reações: `✅` quando lança, `❓` quando dá erro; nenhuma quando ignorada.
- Mensagens de erro para a tela (texto exato): `'Não consegui ler o valor.'`, `'Mês fechado.'`, `'Arquivo grande demais.'`, `'Não consegui baixar o arquivo.'`, `'Não consegui ler o comprovante.'`, `'Não terminou de processar.'`.
- Commits terminam com as linhas de atribuição da sessão; nunca dados reais de clientes em fixtures.

## Review Focus

- Foto que não é comprovante (cardápio, selfie) → Claude devolve `e_financeiro: false` → mensagem `ignorada`, nenhum lançamento, nenhuma reação. Teste em Task 4.
- Webhook reenviado com o mesmo `messageid` enquanto o primeiro ainda processa → um só registro e um só lançamento. Teste em Task 4 (dois `handle` seguidos com o mesmo corpo).
- Data sem ano ou ano errado lido pelo modelo (ex.: 2025 em dezembro de 2026, ou 2027 num recibo de janeiro) → fora de ±400 dias vira nulo e cai na data da mensagem. Teste em Task 3.
- Lançamento do bot com `account_id` nulo aparecendo no Livro Caixa, no "A pagar" (`fin_open_payables`) ou nos totais → não pode quebrar nem somar. Teste em Task 1 (`fin_open_payables` e `fin_month_totals` ignoram `a_conferir` sem conta) e Task 6 (Livro mostra "Sem conta").
- Gerente com o financeiro liberado tentando aprovar pelo Livro Caixa ou direto na API → barrado no banco e sem botão. Teste em Task 1 e Task 6.

---

### Task 1: Banco — tabelas do bot, conta opcional e aprovação só da dona/Aprile

**Files:**
- Create: `supabase/migrations/20261210000000_fin_bot.sql`
- Test: `supabase/functions/_shared/db.fin-bot.test.ts`

**Interfaces:**
- Produces (tabelas):
  - `fin_bot_groups (group_jid text primary key, name text not null default '', restaurant_id uuid null references restaurants on delete set null, active boolean not null default true, created_at timestamptz not null default now(), linked_at timestamptz)`.
  - `fin_bot_messages (id uuid pk default gen_random_uuid(), external_id text not null unique, group_jid text not null references fin_bot_groups, restaurant_id uuid not null references restaurants on delete cascade, sender_phone text not null default '', sender_name text not null default '', kind text not null check (kind in ('imagem','pdf','texto')), text text not null default '', media_path text, status text not null default 'recebida' check (status in ('recebida','lancada','ignorada','erro')), error text, entry_id uuid references fin_entries on delete set null, duplicate_of uuid references fin_entries on delete set null, created_at timestamptz not null default now(), processed_at timestamptz)`; índice `(restaurant_id, status, created_at)`.
- Produces (funções, `authenticated`):
  - `fin_bot_link_group(p_group_jid text, rid uuid) returns void` — só `has_role(rid, array['suporte'])`; grava `restaurant_id = rid, linked_at = now(), active = true`. Erro `FINB1` se o grupo já é de outro restaurante.
  - `fin_bot_unlink_group(p_group_jid text) returns void` — só suporte do restaurante atual do grupo; `restaurant_id = null, linked_at = null`.
  - `fin_bot_dismiss(p_id uuid) returns void` — só `fin_can_admin(restaurant_id)`; só de `erro` (ou `recebida` com mais de 10 min) para `ignorada`.
- Produces (mudanças em `fin_entries`): `account_id` sem `not null`; `check (status <> 'confirmado' or account_id is not null)`; trigger que, ao passar de `a_conferir` para `confirmado`, exige `fin_can_admin(restaurant_id)` quando `auth.uid()` não é nulo (erro `FINB2`). A aprovação em mês fechado continua barrada pelo FIN01 existente.

- [ ] **Step 1: Write the failing tests** em `db.fin-bot.test.ts` (padrão de `db.fin-fixes.test.ts`: `createTestDb`, membros dona/gerente/suporte, gerente com `gerente_liberada = true`):
  - `service role insere a_conferir com account_id nulo; confirmado sem conta falha (check)`.
  - `dona aprova a_conferir com conta`; `gerente liberada não aprova (FINB2)`; `aprovar sem conta falha`.
  - `fin_is_partner_account(null) é falso` e `gerente vê o a_conferir sem conta no select` (a política de `fin_entries` não pode esconder nem quebrar com nulo).
  - `fin_open_payables e fin_month_totals não contam a_conferir` (inserir um `a_conferir` sem conta e sem `paid_on` e conferir os totais iguais aos de antes).
  - `fin_bot_groups: suporte vê grupo sem restaurante e liga; dona não vê grupo sem restaurante nem liga; ligar grupo de outro restaurante dá FINB1; desligar volta restaurant_id nulo`.
  - `fin_bot_messages: dona e suporte veem as do restaurante; gerente liberada não vê; ninguém do app insere ou atualiza direto; fin_bot_dismiss passa erro para ignorada e recusa lancada`.
- [ ] **Step 2:** `npx vitest run supabase/functions/_shared/db.fin-bot.test.ts` → FAIL (tabelas não existem).
- [ ] **Step 3:** Escrever a migração. Revisar cada função e view de `20261209000*.sql` que faz `join public.fin_accounts ... on a.id = e.account_id` e confirmar que só lê `confirmado` ou trata nulo; ajustar a que não fizer. Política de `fin_bot_groups`: select para `has_role(restaurant_id, array['suporte'])` ou (`restaurant_id is null` e o usuário é suporte em algum restaurante, via `public.members`); sem insert/update/delete pelo app. `fin_bot_messages`: select para `fin_can_admin(restaurant_id)`; sem escrita pelo app.
- [ ] **Step 4:** `npx vitest run supabase/functions/_shared/` → PASS (inclusive os testes antigos de financeiro).
- [ ] **Step 5: Commit** `feat(fin-bot): tabelas do bot, conta opcional até aprovar e aprovação só de dona/suporte`.

### Task 2: uazapi — mensagem de grupo, download de mídia e reação

**Files:**
- Create: `supabase/functions/_shared/finbot/mensagem.ts`, `supabase/functions/_shared/finbot/mensagem.test.ts`, `supabase/functions/_shared/finbot/fixtures/uazapi-grupo.json`
- Modify: `supabase/functions/_shared/bot/uazapi.ts` (cliente), `supabase/functions/_shared/bot/uazapi.test.ts`

**Interfaces:**
- Produces:
  ```ts
  export interface GroupMessage {
    instance: string; externalId: string; groupJid: string; groupName: string
    senderPhone: string; senderName: string; fromMe: boolean
    kind: 'imagem' | 'pdf' | 'texto' | 'outro'; mimetype: string; text: string // texto ou legenda
    at: Date
  }
  export function parseGroupMessage(body: unknown): GroupMessage | null // null: não é evento de mensagem, não é grupo, é status
  ```
  E no `UazapiClient`: `downloadMedia(messageId: string): Promise<{ bytes: Uint8Array; mimetype: string }>` (POST `/message/download` `{ id, return_base64: true }`, lê `base64Data`/`mimetype`; se vier só `fileURL`, baixa a URL) e `react(chatId: string, messageId: string, emoji: string): Promise<void>` (POST `/message/react` `{ number: chatId, id: messageId, text: emoji }`).
- Rotas e campos são suposição da uazapi v2: fixture com `"_origem"` dizendo isso, como em `bot/fixtures/uazapi-message.json`. `senderPhone` sai de `message.sender` (dígitos); `groupName` de `message.groupName` ou `chat.name`; legenda de `message.text` ou `content.caption`; `kind` pdf só quando `messageType` é documento e o mimetype é `application/pdf`.

- [ ] **Step 1: Write the failing tests:** fixtures `imagem`, `pdf`, `texto`, `audio`, `docx`, `doProprioNumero`, `privado`, `status`; `parseGroupMessage` devolve `kind` `imagem`/`pdf`/`texto`/`outro`/`outro`, `fromMe: true`, `null`, `null`; legenda vira `text`. Cliente: `downloadMedia` decodifica base64 e devolve o mimetype; com só `fileURL` faz o segundo fetch; status não-OK lança erro; `react` manda o corpo acima com o header `token`.
- [ ] **Step 2:** `npx vitest run supabase/functions/_shared/finbot/mensagem.test.ts supabase/functions/_shared/bot/uazapi.test.ts` → FAIL.
- [ ] **Step 3:** Implementar. Não mexer em `parseWebhook` nem no comportamento do bot de atendimento.
- [ ] **Step 4:** Mesmo comando → PASS; `npx vitest run supabase/functions/_shared/bot/` → PASS.
- [ ] **Step 5: Commit** `feat(fin-bot): mensagem de grupo, download de mídia e reação na uazapi`.

### Task 3: Leitura — filtro de texto, chamada ao Claude, validação e sugestão de conta

**Files:**
- Create: `supabase/functions/_shared/finbot/leitura.ts`, `leitura.test.ts`, `supabase/functions/_shared/finbot/conta.ts`, `conta.test.ts`

**Interfaces:**
- Produces (`leitura.ts`):
  ```ts
  export type Forma = 'pix' | 'dinheiro' | 'boleto' | 'cartao_pj' | 'debito' | 'transferencia'
  export interface Leitura {
    financeiro: boolean; kind: 'entrada' | 'saida'; amountCents: number | null
    data: string | null; vencimento: string | null; pago: boolean
    fornecedor: string | null; descricao: string; forma: Forma | null
  }
  export function pareceSerPagamento(texto: string): boolean
  export const LEITURA_TOOL: Anthropic.Tool // name 'registrar_leitura', campos da tabela do spec
  export function validarLeitura(raw: unknown, hoje: string): Leitura // nunca lança; campo inválido vira null
  export type Leitor = (input: { media?: { bytes: Uint8Array; mimetype: string }; texto: string; hoje: string }) => Promise<Leitura>
  export function criarLeitor(anthropic: Anthropic, model: string): Leitor
  ```
- Produces (`conta.ts`):
  ```ts
  export function normalizar(texto: string): string // idêntica a aprile/app/src/fin/sugestao.ts
  export interface ContaBot { id: string; dreGroup: string; partner: boolean; active: boolean; level: 'conta' | 'folha' }
  export function sugerirContaBot(p: {
    fornecedor: string | null; descricao: string; kind: 'entrada' | 'saida'
    aliases: Map<string, string>; historico: { textoNorm: string; accountId: string }[]; contas: ContaBot[]
  }): string | null
  ```
- `pareceSerPagamento`: verdadeiro só com valor (`R$` seguido de número, ou número com `,dd`) **e** uma das palavras `pago, paguei, pix, boleto, vence, venc, nota, nf, transferencia, transferência, deposito, depósito, recebido, entrada` (sem acento e caixa).
- `validarLeitura`: `amountCents` inteiro > 0 (aceita número em reais com casas? não — o schema pede centavos; número não inteiro → `Math.round`; ≤ 0 → null); datas `AAAA-MM-DD` válidas e a no máximo 400 dias de `hoje` para trás ou para frente, senão null; `forma` fora da lista → null; `descricao` cortada em 140 caracteres; `financeiro` ausente → false.
- `criarLeitor`: uma chamada `messages.create` com `ANTHROPIC_OPTIONS` (de `bot/brain.ts`), `tool_choice: { type: 'tool', name: 'registrar_leitura' }`, imagem como bloco `image` base64 ou PDF como bloco `document` base64, mais um bloco de texto com a legenda; system prompt em português com a data de hoje e "na dúvida, deixe nulo". Devolve `validarLeitura(tool_use.input, hoje)`.
- `sugerirContaBot`: tenta `fornecedor`, depois `descricao`, com `sugerirConta` (mesma lógica do app: alias exato, depois histórico pela primeira palavra de ≥ 4 letras); descarta a sugestão se a folha não existir em `contas`, não for `folha`, estiver inativa, for de sócio, ou não combinar com o tipo (`receita` ↔ entrada).

- [ ] **Step 1: Write the failing tests:**
  - `pareceSerPagamento`: verdadeiro para `'paguei o gás R$ 120'`, `'pix 350,00 peixaria'`, `'boleto vence dia 15 - 1.234,56'`; falso para `'bom dia pessoal'`, `'pix'`, `'chegaram 30 kg'`, `'R$ 50'` sem palavra.
  - `validarLeitura` com `hoje = '2026-12-09'`: valor `12345` fica; `-1` e `'abc'` → null; data `'2025-12-01'` fica (373 dias); `'2025-01-01'` → null; `'2026-02-30'` → null; `forma: 'cheque'` → null; entrada vazia → `financeiro: false`.
  - `criarLeitor` com Anthropic falso: manda `tool_choice` forçado, bloco `image` para `image/jpeg`, bloco `document` para `application/pdf`, só texto quando não há mídia; devolve a leitura validada; resposta sem `tool_use` lança erro.
  - `normalizar` igual ao do app para `'Peixaria São João Ltda.'`, `'GÁS 13kg'` (importar o do app no teste e comparar).
  - `sugerirContaBot`: alias pelo fornecedor; histórico pela descrição; folha de sócio → null; folha inativa → null; folha `receita` para saída → null.
- [ ] **Step 2:** `npx vitest run supabase/functions/_shared/finbot/` → FAIL.
- [ ] **Step 3:** Implementar.
- [ ] **Step 4:** Mesmo comando → PASS.
- [ ] **Step 5: Commit** `feat(fin-bot): leitura do comprovante com Claude e sugestão de conta`.

### Task 4: Processamento — `handleFinBotWebhook` com store falso

**Files:**
- Create: `supabase/functions/_shared/finbot/store.ts` (porta + `FakeFinBotStore`), `supabase/functions/_shared/finbot/processar.ts`, `processar.test.ts`

**Interfaces:**
- Consumes: `parseGroupMessage`, `UazapiClient.downloadMedia/react` (Task 2); `pareceSerPagamento`, `Leitor`, `Leitura`, `sugerirContaBot`, `ContaBot` (Task 3).
- Produces:
  ```ts
  export interface FinBotStore {
    group(jid: string): Promise<{ restaurantId: string | null; active: boolean } | null>
    registerGroup(jid: string, name: string): Promise<void>
    restaurant(id: string): Promise<{ timezone: string } | null>
    insertMessage(m: NovaMensagem): Promise<string | null> // id; null se external_id já existe
    updateMessage(id: string, patch: Partial<{ status: StatusMsg; error: string | null; mediaPath: string | null; entryId: string | null; duplicateOf: string | null }>): Promise<void>
    uploadReceipt(path: string, bytes: Uint8Array, mimetype: string): Promise<void>
    classificacao(restaurantId: string): Promise<{ contas: ContaBot[]; aliases: Map<string, string>; historico: { textoNorm: string; accountId: string }[] }>
    findDuplicate(p: { restaurantId: string; kind: 'entrada' | 'saida'; amountCents: number; data: string }): Promise<string | null>
    insertEntry(e: NovoLancamento): Promise<{ id: string } | { erro: 'mes_fechado' | 'outro'; detalhe?: string }>
  }
  export interface FinBotDeps { store: FinBotStore; uazapi: Pick<UazapiClient, 'downloadMedia' | 'react'>; ler: Leitor; now: () => Date; waitUntil: (p: Promise<unknown>) => void; log: (event: string, data: Record<string, unknown>) => void }
  export async function handleFinBotWebhook(body: unknown, deps: FinBotDeps): Promise<void>
  ```
  `NovoLancamento` = campos de `fin_entries` do spec ("O lançamento"), com `status: 'a_conferir'`, `origin: 'bot'`.
- Ordem e regras: seção "Ordem dentro da função" do spec. `handleFinBotWebhook` faz os passos 1–3 de forma síncrona e põe o resto em `deps.waitUntil(...)`. `findDuplicate`: mesmo restaurante, mesmo tipo e valor, `status <> 'descartado'`, `competence_on` ou `paid_on` a até 3 dias de `data`. Data da competência: `leitura.data ?? dia da mensagem no fuso do restaurante`. `insertEntry` com `mes_fechado` → erro `'Mês fechado.'`. Mídia > 10 MB → `'Arquivo grande demais.'` sem chamar o leitor. Falha no download → `'Não consegui baixar o arquivo.'`; exceção do leitor → `'Não consegui ler o comprovante.'`; `amountCents` nulo → `'Não consegui ler o valor.'`. Toda saída por erro reage `❓`; lançado reage `✅`; `financeiro: false` → `ignorada`, sem reação. Falha na reação só vai para `log`.

- [ ] **Step 1: Write the failing tests** (todos chamam `handleFinBotWebhook` e depois `await` as promessas passadas a `waitUntil`):
  - `imagem num grupo ligado vira a_conferir com comprovante, conta sugerida e reação ✅` (confere `receipt_path = '<rid>/bot/<externalId>.jpg'`, `paid_on` quando `pago`, `due_on`).
  - `mesmo webhook duas vezes → um registro e um lançamento`.
  - `grupo desconhecido é registrado e nada é lido`; `grupo sem restaurante não é lido`; `grupo inativo não é lido`.
  - `mensagem do próprio número, áudio e texto sem cara de pagamento não geram registro`.
  - `texto com cara de pagamento vira lançamento sem comprovante`.
  - `leitor diz que não é financeiro → ignorada, sem lançamento, sem reação`.
  - `mês fechado → erro 'Mês fechado.' e reação ❓`; `download falha → erro`; `arquivo de 11 MB → erro sem chamar o leitor`; `leitor lança → erro`; `valor nulo → erro`.
  - `duplicado: lança e grava duplicate_of`.
  - `data nula usa o dia da mensagem no fuso do restaurante` (mensagem às 01:00 UTC de 10/12 em `America/Bahia` → `2026-12-09`).
  - `reação que falha não muda o status lancada`.
- [ ] **Step 2:** `npx vitest run supabase/functions/_shared/finbot/processar.test.ts` → FAIL.
- [ ] **Step 3:** Implementar `FakeFinBotStore` (em memória, `insertEntry` devolve `mes_fechado` para meses marcados com `fecharMes(rid, 'AAAA-MM')`) e `handleFinBotWebhook`.
- [ ] **Step 4:** Mesmo comando → PASS.
- [ ] **Step 5: Commit** `feat(fin-bot): processamento das mensagens do grupo`.

### Task 5: Edge Function `fin-bot-webhook` e store do Supabase

**Files:**
- Create: `supabase/functions/fin-bot-webhook/index.ts`, `supabase/functions/_shared/finbot/supabase-store.ts`, `supabase/functions/_shared/finbot/supabase-store.test.ts`
- Modify: `README.md` (seção nova "Hub Aprile — bot de comprovantes": variáveis, apontar o webhook da instância, adicionar o número aos grupos, ligar o grupo em Configurar)

**Interfaces:**
- Consumes: `FinBotStore`, `handleFinBotWebhook` (Task 4); `createUazapiClient` (Task 2); `criarLeitor` (Task 3); `ANTHROPIC_OPTIONS`.
- Produces: `createSupabaseFinBotStore(client: SupabaseClient): FinBotStore`. `insertMessage` usa `insert ... ` e trata o código `23505` como `null`; `insertEntry` traduz o erro `FIN01` (mês fechado, ver `20261209000100_fin_rules.sql`) em `{ erro: 'mes_fechado' }`; `uploadReceipt` no bucket `fin-comprovantes` com `upsert: true` e `contentType`; `classificacao` lê folhas e contas (para saber `partner` pela conta-pai), `fin_aliases` e os últimos 500 lançamentos confirmados (`supplier`/`description` normalizados).
- `index.ts` segue `whatsapp-webhook/index.ts`: lê as variáveis da Global Constraints, 405 para não-POST, 401 sem `?k=` certo, `handleFinBotWebhook(await req.json(), deps)` com `waitUntil = (p) => EdgeRuntime.waitUntil(p)` (declarar o tipo em `deno-shim.d.ts` se faltar), responde `200 ok` sempre que o segredo confere (também quando o corpo é inválido).

- [ ] **Step 1: Write the failing tests** em `supabase-store.test.ts` com `fake-supabase.ts` (o mesmo usado pelos testes de staff): `insertMessage` devolve null em `23505`; `insertEntry` devolve `mes_fechado` para erro com `FIN01` na mensagem/código; `classificacao` marca como `partner` a folha cuja conta-pai tem `partner_kind`; `findDuplicate` monta o filtro de ±3 dias.
- [ ] **Step 2:** `npx vitest run supabase/functions/_shared/finbot/supabase-store.test.ts` → FAIL.
- [ ] **Step 3:** Implementar o store, o `index.ts` e a seção do README.
- [ ] **Step 4:** `npx vitest run supabase/functions/` → PASS; `npx tsc -p tsconfig.json --noEmit` (ou o `tsc -b` do build) sem erro novo.
- [ ] **Step 5: Commit** `feat(fin-bot): Edge Function fin-bot-webhook`.

### Task 6: Hub — aba "Conferir", conta vazia e aprovação só de admin

**Files:**
- Create: `aprile/app/src/pages/fin/Conferir.tsx`, `aprile/app/src/pages/fin/Conferir.test.tsx`
- Modify: `aprile/app/src/fin/api.ts` (+ `api.test.ts`), `aprile/app/src/pages/Financeiro.tsx`, `aprile/app/src/pages/fin/Lancar.tsx` (+ teste), `aprile/app/src/pages/fin/LivroCaixa.tsx` (+ teste)

**Interfaces:**
- Consumes: tabelas e regras da Task 1.
- Produces (`api.ts`):
  ```ts
  export interface MensagemBot { id: string; external_id: string; sender_name: string; sender_phone: string; kind: 'imagem'|'pdf'|'texto'; text: string; media_path: string | null; status: 'recebida'|'lancada'|'ignorada'|'erro'; error: string | null; entry_id: string | null; duplicate_of: string | null; created_at: string }
  export const filaConferir: (rid: string) => Promise<Resposta<Entrada[]>> // status a_conferir, mais antigo primeiro
  export const mensagensBot: (rid: string, desde: string) => Promise<Resposta<MensagemBot[]>>
  export const dispensarMensagem: (id: string) => Promise<Resposta> // rpc fin_bot_dismiss
  export const contarConferir: (rid: string) => Promise<Resposta<number>>
  ```
  `Entrada.account_id` passa a `string | null`.
- `Conferir` (`{ rid, timezone, userId }`): para cada `a_conferir` mostra a miniatura do comprovante (`urlComprovante`; PDF vira link "Abrir PDF"), "Enviado por <nome> em <dd/mm hh:mm>" quando há mensagem do bot ligada, o aviso `Parece repetido de <descrição> (<valor>, <dd/mm>)` quando `duplicate_of`, e `Lancar` em modo `editar`; botões **Aprovar** (desabilitado com o texto `Escolha a conta` quando `account_id` é nulo) e **Descartar**. Abaixo, "Não lançados": mensagens `erro`, e `recebida` com mais de 10 min (mostradas com `'Não terminou de processar.'`), dos últimos 30 dias, com foto, motivo, **Lançar à mão** (abre `Lancar` novo com `comprovante={media_path}`) e **Dispensar**. Lista vazia: `Nada para conferir.`
- `Financeiro.tsx`: aba `{ id: 'conferir', label: 'Conferir' }` logo após "Livro caixa", só quando `acesso.admin`; o rótulo mostra o número (`Conferir (3)`) quando > 0.
- `Lancar`: nova prop `comprovante?: string` (caminho já no bucket, usado como `receipt_path` quando não se envia arquivo); editar um lançamento com `account_id` nulo abre sem folha escolhida.
- `LivroCaixa`: conta nula aparece como `Sem conta`; botão "Aprovar" só com `admin` (prop nova, vinda de `acesso.admin`) e só com conta.

- [ ] **Step 1: Write the failing tests:** `Conferir` lista os `a_conferir` com miniatura, aprova (chama `aprovarLancamento`), desabilita Aprovar sem conta com `Escolha a conta`, descarta, mostra o aviso de duplicado, lista "Não lançados" (inclui `recebida` antiga com `Não terminou de processar.`), dispensa e abre "Lançar à mão" com o comprovante; `Financeiro` mostra a aba só para admin e com contador; `LivroCaixa` sem botão Aprovar para gerente e `Sem conta` para conta nula; `Lancar` salva com `receipt_path` vindo de `comprovante`.
- [ ] **Step 2:** `npx vitest run aprile/app/src/pages/fin aprile/app/src/fin` → FAIL.
- [ ] **Step 3:** Implementar, seguindo o estilo de `LivroCaixa.tsx` (classes `btn-line`, `pill`, `acoes`, `muted`), em coluna única abaixo de 600 px.
- [ ] **Step 4:** Mesmo comando → PASS; `npm run build` sem erro.
- [ ] **Step 5: Commit** `feat(fin-bot): fila Conferir no Hub`.

### Task 7: Hub — Configurar → Grupo do WhatsApp (só suporte)

**Files:**
- Modify: `aprile/app/src/pages/fin/Configurar.tsx`, `aprile/app/src/pages/fin/Configurar.test.tsx`, `aprile/app/src/fin/api.ts` (+ `api.test.ts`)

**Interfaces:**
- Consumes: `fin_bot_groups`, `fin_bot_link_group`, `fin_bot_unlink_group` (Task 1).
- Produces (`api.ts`): `gruposBot(): Promise<Resposta<{ group_jid: string; name: string; restaurant_id: string | null; linked_at: string | null }[]>>`, `ligarGrupo(groupJid: string, rid: string)`, `desligarGrupo(groupJid: string)`.
- Seção "Grupo do WhatsApp" visível só quando o papel atual (`useSession().current.role`) é `suporte`: "Ligados a este restaurante" (nome, `desde dd/mm/aaaa`, botão **Desligar** com confirmação) e "Sem restaurante" (nome e botão **Ligar a este restaurante**). Sem grupos: `Nenhum grupo ainda. Adicione o número da Aprile ao grupo do financeiro e mande uma mensagem.` Erro `FINB1`: `Esse grupo já é de outro restaurante.`

- [ ] **Step 1: Write the failing tests:** seção some para a dona; suporte vê as duas listas; ligar chama a rpc com o `rid` atual e recarrega; desligar pede confirmação; mensagem de `FINB1`; texto de lista vazia.
- [ ] **Step 2:** `npx vitest run aprile/app/src/pages/fin/Configurar.test.tsx aprile/app/src/fin/api.test.ts` → FAIL.
- [ ] **Step 3:** Implementar.
- [ ] **Step 4:** `npx vitest run` (tudo) → PASS; `npm run build` sem erro.
- [ ] **Step 5: Commit** `feat(fin-bot): ligar grupo do WhatsApp em Configurar`.
