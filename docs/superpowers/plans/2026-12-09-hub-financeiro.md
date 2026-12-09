# Hub Financeiro (projeto 1) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Pôr o financeiro dos restaurantes no Hub: livro caixa, vendas do dia, DRE, fluxo de caixa com previsão, metas, conta dos sócios, engenharia de cardápio e a importação do histórico das planilhas.

**Architecture:**
- **Banco.** Tabelas `fin_*` e `menu_*` no mesmo Supabase do Hub, com RLS por função e travas em gatilhos: mês fechado, auditoria e sócio obrigatório.
- **Consultas.** Funções SQL `security definer` devolvem somas cruas: totais por folha e mês, vendas, movimentos de caixa e contas a pagar.
- **Regras.** Um módulo TypeScript puro em `aprile/app/src/fin/` monta o DRE, os indicadores, a previsão, a matriz do cardápio e os saldos dos sócios. As telas e o importador de histórico usam esse mesmo módulo, e assim a regra fica num lugar só.

**Tech Stack:**
- Supabase: Postgres, RLS, Storage.
- React 19 + TypeScript, Vite multipage, app em `aprile/app/`.
- Vitest com PGlite para o SQL e jsdom para as telas.
- `exceljs` só na linha de comando do histórico.

**Spec:** `docs/superpowers/specs/2026-12-09-hub-financeiro-design.md`

## Global Constraints

**Dados e formatos**
- Dinheiro é sempre inteiro em centavos (`bigint` no banco, `number` no TS). Na tela aparece como `R$ 1.234,56`. Nunca usar float para somar.
- Mês é a data do dia 1 (`date`, `'2026-07-01'`). Datas são `date`, sem hora.
- O "hoje" de cada restaurante usa `restaurants.timezone` (padrão `America/Bahia`).
- Só entram em painel lançamentos `status = 'confirmado'`. `a_conferir` e `descartado` nunca entram.

**Banco**
- Funções SQL usam `security definer set search_path = ''`, com `revoke execute ... from public, anon` e `grant` explícito, como nas migrações existentes.
- Toda função lida pelo app começa checando `public.fin_can_see(rid)`.

**Quem vê**
- Dona e suporte veem tudo.
- Gerente só vê com `fin_settings.gerente_liberada = true`. Mesmo liberada, a gerente nunca vê folhas de sócio (`partner_kind` não nulo) nem a tela Sócios, e não altera plano, metas, configuração ou fechamento.
- Atendente e cozinha não veem nada.

**Interface**
- O texto é todo em português, simples e sem jargão.
- Tudo funciona a partir de 360 px. Rolagem horizontal só dentro de tabelas.
- Visual com os tokens de `aprile/app/src/styles.css`, Lora + Manrope.

**Dependências e privacidade**
- Nenhum dado real das planilhas das clientes no repositório: testes e fixtures são sintéticos.
- Não adicionar biblioteca de gráfico nem de PDF. Gráficos em SVG à mão. PDF por `window.print()` com CSS de impressão.
- `exceljs@4.4.0` entra como devDependency, usada só em `scripts/fin/`.

**Verificação antes de cada commit**
- `npx vitest run` passa.
- `npx tsc -b`, `npx tsc -p supabase/tsconfig.json` e `npx oxlint` passam.

## Review Focus

1. **Lançamento em mês fechado** pelo app, por um import ou por uma edição que move a data para dentro de um mês fechado. A pessoa espera ver "Mês fechado" e nada gravado. (Task 2)
2. **Gerente liberada tentando ver pró-labore por outro caminho**: `select` direto em `fin_entries`, as somas de `fin_month_totals` ou o total das fixas. Nada de folha de sócio pode aparecer. (Tasks 1 e 3)
3. **Planilha com linha sem data, data de outro ano no meio do mês, valor com texto ou `#REF!`.** O importador não grava nada disso e lista em pendências com aba e linha. (Task 15)
4. **Reimportar o histórico do mesmo restaurante.** Não duplica, apaga só o que veio de importação, e mantém o que foi lançado à mão. (Task 15)
5. **Mês sem receita (receita líquida 0).** O DRE mostra "—" nos %, sem `NaN` ou `Infinity`, e os indicadores ficam vazios. (Task 4)

---

### Task 1: Banco do financeiro — tabelas, acesso, RLS e plano-padrão

**Files:**
- Create: `supabase/migrations/20261209000000_fin_base.sql`
- Create: `supabase/migrations/20261209000050_fin_storage.sql`
- Test: `supabase/functions/_shared/db.fin.test.ts`

**Interfaces:**
- Produces, tables:
  - **`fin_settings`**: `restaurant_id pk`, `gerente_liberada bool default false`, `metas jsonb`, `opening_balance_cents bigint default 0`, `opening_balance_on date null`.
  - **`fin_accounts`**: `id`, `restaurant_id`, `parent_id null`, `level 'conta'|'folha'`, `name`, `dre_group`, `partner_kind null`, `affects_cash bool default true`, `sort int`, `active bool default true`.
  - **`fin_partners`**: `id`, `restaurant_id`, `name`, `active`.
  - **`fin_entries`**: `id`, `restaurant_id`, `kind 'entrada'|'saida'`, `amount_cents bigint >0`, `description`, `supplier null`, `account_id` (must be a folha), `partner_id null`, `competence_on date`, `due_on null`, `paid_on null`, `payment_method null`, `status 'a_conferir'|'confirmado'|'descartado' default 'confirmado'`, `origin 'manual'|'importacao'|'bot'|'sefaz'|'recorrencia' default 'manual'`, `receipt_path null`, `recurring_id null`, `import_id null`, `created_by null`, `reviewed_by null`, `reviewed_at null`, `created_at`.
  - **`fin_sales_daily`**: `id`, `restaurant_id`, `day`, `payment_method`, `channel`, `amount_cents`, `orders int null`, `import_id null`. Unique `(restaurant_id, day, payment_method, channel)`.
  - **`fin_aliases`**: `restaurant_id`, `text_norm`, `account_id`. Primary key `(restaurant_id, text_norm)`.
  - **`fin_recurring`**: `id`, `restaurant_id`, `description`, `supplier null`, `account_id`, `amount_cents`, `due_day int 1..28`, `payment_method null`, `active`, `starts_on date`.
  - **`fin_months`**: `restaurant_id`, `month`, `staff_count int null`, `ticket_salao_cents null`, `ticket_delivery_cents null`, `orders int null`, `closed_at null`, `closed_by null`. Primary key `(restaurant_id, month)`.
  - **`fin_month_reopenings`**: `id`, `restaurant_id`, `month`, `reason text not null`, `by`, `at`.
  - **`fin_audit`**: `id`, `restaurant_id`, `entry_id`, `action 'update'|'delete'`, `before jsonb`, `after jsonb null`, `by null`, `at`.
  - **`fin_imports`**: `id`, `restaurant_id`, `kind 'vendas'|'historico'|'cardapio'`, `file_name`, `period_start null`, `period_end null`, `rows_read`, `rows_written`, `rows_pending`, `created_by null`, `created_at`.
  - **`menu_items`**: `id`, `restaurant_id`, `name`, `category`, `saipos_code null`, `active`.
  - **`menu_item_prices`**: `item_id`, `since date`, `price_cents`, `cost_cents null`. Primary key `(item_id, since)`.
  - **`menu_sales`**: `id`, `restaurant_id`, `item_id`, `period_start`, `period_end`, `quantity int`, `amount_cents`, `import_id null`. Unique `(item_id, period_start, period_end)`.
- **Enums as text checks:**
  - `dre_group` ∈ `receita, deducoes, cmv_comida, cmv_bebidas, cmv_embalagens, cmo_eventual, tarifas, impostos, ocupacao, utilidades, administrativas, marketing, manutencao, terceirizados, pessoal, retirada, financeiras, nao_operacional, so_caixa`.
  - `partner_kind` ∈ `aporte, emprestimo_socio, devolucao, consumo_socio, pro_labore, distribuicao`.
  - `payment_method` (sales) ∈ `dinheiro, pix, debito, credito, externa, fiado, nao_informado`.
  - `payment_method` (entries) ∈ `pix, dinheiro, boleto, cartao_pj, debito, transferencia`.
  - `channel` ∈ `salao, delivery, eventos, dark_kitchen, couvert, lojinha, nao_informado`.
- **Access functions:**
  - `public.fin_can_see(rid uuid) → boolean`: dona/suporte, or gerente when liberada.
  - `public.fin_can_admin(rid uuid) → boolean`: dona/suporte.
  - `public.fin_can_see_partners(rid uuid) → boolean`: same as admin.
  - All three are granted to authenticated.
- `public.fin_seed_default_plan(rid uuid) → void`, service only. It runs from an `after insert` trigger on `restaurants` and is backfilled for existing restaurants in the migration. It also inserts the `fin_settings` row with the default metas.
- **Default metas jsonb:**
  ```
  {"cmv":[28,32],"cmo":[22,27],"aluguel":[5,8],"utilidades":[3,5],"marketing":[1,5],"administrativas":[1,5],"manutencao":[1,3],"impostos":[null,9],"tarifas":[null,3.5],"lucro":[10,15]}
  ```

- [ ] **Step 1: Write the failing tests** in `db.fin.test.ts`. Follow the helpers of `db.base.test.ts`: restaurante A with dona, gerente, atendente and cozinha; restaurante B with its own dona.
  - `'restaurante novo nasce com plano-padrão e configurações'`: after insert, A has `fin_settings` with `gerente_liberada = false` and `metas->'cmv' = '[28,32]'`. The plan has the folhas `'Carnes e frango'` (`cmv_comida`), `'Simples Nacional'` (`impostos`), `'Aluguel'` (`ocupacao`), `'Pró-labore'` conta (`retirada`, `partner_kind = 'pro_labore'`), `'Consumo dos sócios'` (`deducoes`, `partner_kind = 'consumo_socio'`, `affects_cash = false`), `'Recebimento de fiado'` (`so_caixa`) and `'Lojinha'` (`cmv_comida`).
  - `'dona e suporte leem e gravam; atendente e cozinha não veem nada'`: atendente and cozinha get 0 rows from `fin_entries`, `fin_accounts` and `fin_settings`, and an insert into `fin_entries` fails.
  - `'gerente não vê nada até ser liberada'`: before liberation, 0 rows. After the dona sets `gerente_liberada = true`, she reads entries but not those whose folha has `partner_kind`. Her insert into a pró-labore folha fails. Her update of `fin_settings` and `fin_accounts` fails.
  - `'restaurante B não vê nada de A'`, for every `fin_*` and `menu_*` table.
  - `'lançamento só aponta para folha do mesmo restaurante'`: the insert fails with a conta (`level = 'conta'`) and with B's folha.
- [ ] **Step 2: Run** `npx vitest run supabase/functions/_shared/db.fin.test.ts`. Expected: FAIL, table does not exist.
- [ ] **Step 3: Implement the migration.**
  - The default plan is the table in spec "Plano de contas", with the folha names as written there. Add the folhas `Aporte` (`nao_operacional`, `aporte`), `Empréstimo do sócio` (`nao_operacional`, `emprestimo_socio`), `Devolução ao sócio` (`nao_operacional`, `devolucao`) and `Distribuição de lucro` (`nao_operacional`, `distribuicao`).
  - The account check (folha, same restaurant) is a `before insert or update` trigger on `fin_entries`, `fin_recurring` and `fin_aliases`.
  - The RLS write policies use `fin_can_see` for entries, sales, aliases and menu sales. They use `fin_can_admin` for settings, accounts, partners, recurring, months and menu items/prices.
  - Policies on `fin_entries` add `and not exists (folha with partner_kind) or fin_can_see_partners(rid)`, for both using and with check.
  - `fin_audit` and `fin_imports` get select-only access for admin.
- [ ] **Step 4: Storage migration** `20261209000050_fin_storage.sql`, wrapped in `do $$ begin if exists (select 1 from pg_namespace where nspname = 'storage') then ... end if; end $$`.
  - It creates the private bucket `fin-comprovantes`.
  - Policies: read and write when the first path segment is a restaurant id with `fin_can_see`.
  - The migration must be a no-op in PGlite.
- [ ] **Step 5: Run** the tests. Expected: PASS. Then run the whole suite: `npx vitest run`.
- [ ] **Step 6: Commit** `feat(fin): tabelas, acesso e plano-padrão do financeiro`.

### Task 2: Travas — mês fechado, auditoria, sócio obrigatório e recorrências

**Files:**
- Create: `supabase/migrations/20261209000100_fin_rules.sql`
- Test: `supabase/functions/_shared/db.fin-rules.test.ts`

**Interfaces:**
- Consumes: the Task 1 tables and access functions.
- Produces:
  - `public.fin_close_month(rid uuid, p_month date) → void`, admin only.
  - `public.fin_reopen_month(rid uuid, p_month date, p_reason text) → void`, admin only. `p_reason` must be non-blank.
  - `public.fin_ensure_recurring(rid uuid, p_month date) → int`, which returns how many entries it created. It needs `fin_can_see`. It is idempotent: it never creates twice for the same `(recurring_id, month)`, enforced by a unique index on `fin_entries (recurring_id, competence_on)`.
  - `SQLSTATE 'FIN01'`, message `'mes_fechado'`. `'FIN02'`, message `'socio_obrigatorio'`.

- [ ] **Step 1: Write the failing tests:**
  - `'mês fechado recusa inserir, editar e excluir'`: close `2026-07-01`. Then insert competence `2026-07-15` → error `FIN01`. Update an existing July entry → `FIN01`. Update a June entry moving it to July → `FIN01`. Delete a July entry → `FIN01`. The same holds for `fin_sales_daily` with `day = 2026-07-03`, and for the service role.
  - `'reabrir pede motivo e fica registrado'`: `fin_reopen_month(a, '2026-07-01', '  ')` → error. With `'Nota esquecida'` → the month opens and there is 1 row in `fin_month_reopenings` with `by` = dona.
  - `'gerente liberada não fecha nem reabre mês'`.
  - `'alteração e exclusão gravam auditoria'`: update `amount_cents` 1000 → 1500 gives `fin_audit` `action = 'update'`, `before->>'amount_cents' = '1000'`, `after->>'amount_cents' = '1500'` and `by` = the user. Delete gives `action = 'delete'` and `after` null.
  - `'folha de sócio exige sócio'`: insert into the `Pró-labore` folha without `partner_id` → `FIN02`. With a partner of another restaurant → error.
  - `'recorrência gera uma vez por mês'`: a recurring row with `due_day = 10` and amount 400000. `fin_ensure_recurring(a, '2026-08-01')` returns 1 and creates an entry with `kind = 'saida'`, `status = 'confirmado'`, `origin = 'recorrencia'`, `competence_on = '2026-08-01'`, `due_on = '2026-08-10'` and `paid_on` null. Calling it again returns 0. A month before `starts_on` creates nothing. An inactive recurring row creates nothing. A closed month creates nothing and does not raise.
- [ ] **Step 2: Run** the tests. Expected: FAIL.
- [ ] **Step 3: Implement.**
  - A `before insert/update/delete` trigger on `fin_entries` and `fin_sales_daily` checks `date_trunc('month', old/new date)` against `fin_months.closed_at`.
  - An `after update/delete` trigger on `fin_entries` writes `fin_audit`, with `by = auth.uid()`.
  - A `before insert/update` trigger requires `partner_id` when the folha has a `partner_kind`, and requires that partner to belong to the same restaurant.
- [ ] **Step 4: Run** the tests. Expected: PASS, and the full suite is green.
- [ ] **Step 5: Commit** `feat(fin): fechamento de mês, auditoria, sócio obrigatório e recorrências`.

### Task 3: Consultas SQL dos painéis

**Files:**
- Create: `supabase/migrations/20261209000200_fin_queries.sql`
- Test: `supabase/functions/_shared/db.fin-queries.test.ts`

**Interfaces:**
- Produces functions. All are `security definer`, check `fin_can_see(rid)` (raise `42501` otherwise), and are granted to authenticated:
  - `fin_month_totals(rid uuid, p_from date, p_to date) → table(month date, account_id uuid, cents bigint)`.
    - Confirmed entries by `competence_on` month, in `[p_from, p_to]`.
    - Sign: `entrada − saida` for `receita` and `so_caixa`, and `saida − entrada` for every other group.
    - Rows of folhas with `partner_kind` are omitted when `not fin_can_see_partners(rid)`.
  - `fin_sales_days(rid uuid, p_from date, p_to date) → table(day date, payment_method text, channel text, cents bigint, orders int)`.
  - `fin_cash_days(rid uuid, p_from date, p_to date) → table(day date, in_cents bigint, out_cents bigint)`. The cash comes from:
    - confirmed entries with `paid_on` in the range on a folha with `affects_cash`;
    - sales on `day`, except `payment_method = 'fiado'`.
    - Partner folhas are hidden as above.
  - `fin_cash_balance(rid uuid, p_until date) → bigint`. It is `opening_balance_cents` plus the net of every `fin_cash_days` from `opening_balance_on` (or the beginning) through `p_until`.
  - `fin_open_payables(rid uuid) → table(id uuid, due_on date, cents bigint, description text, account_id uuid)`: confirmed saídas with `paid_on` null and `affects_cash`.
  - `fin_partner_moves(rid uuid, p_from date, p_to date) → table(partner_id uuid, month date, partner_kind text, cents bigint)`. It needs `fin_can_see_partners`.
  - `fin_access(rid uuid) → table(ver boolean, admin boolean, socios boolean)`. This one does not raise.

- [ ] **Step 1: Write the failing tests** with a fixed small month (July/2026):
  - sales: 1000 pix and 500 fiado on 07-03;
  - a saída of 300 on Carnes, paid 07-05;
  - a saída of 200 on Aluguel, unpaid, due 08-10;
  - an entrada of 50 on Recebimento de fiado, paid 07-20;
  - a consumo dos sócios of 80 with a partner;
  - an `a_conferir` saída of 999.

  Assert:
  - `fin_month_totals`: Carnes 300, Aluguel 200, Recebimento de fiado 50, Consumo 80, and no 999.
  - `fin_cash_days`: 07-03 in 1000 (the fiado is out); 07-05 out 300; 07-20 in 50; the consumo does not appear.
  - `fin_cash_balance(a, '2026-07-31')` with opening balance 10000 on 07-01 = 10000 + 1000 − 300 + 50 = 10750.
  - `fin_open_payables`: one row, 200, due 08-10.
  - As a liberated gerente: `fin_month_totals` has no Consumo row, and `fin_partner_moves` raises.
  - Atendente: every function raises, and `fin_access` returns `(false,false,false)`.
- [ ] **Step 2: Run.** Expected: FAIL.
- [ ] **Step 3: Implement** the migration.
- [ ] **Step 4: Run.** Expected: PASS.
- [ ] **Step 5: Commit** `feat(fin): consultas dos painéis`.

### Task 4: Módulo de regras — dinheiro, plano e DRE

**Files:**
- Create: `aprile/app/src/fin/money.ts`, `aprile/app/src/fin/grupos.ts`, `aprile/app/src/fin/dre.ts`
- Test: `aprile/app/src/fin/money.test.ts`, `aprile/app/src/fin/dre.test.ts`

**Interfaces:**
- Produces:
  - **`money.ts`:**
    - `formatBRL(cents: number): string`: `123456 → 'R$ 1.234,56'`, `-5 → '-R$ 0,05'`.
    - `parseBRL(text: string): number | null`. It accepts `'1.234,56'`, `'1234,5'`, `'R$ 12'` and `'12.5'`, and returns `null` for `''`, `'abc'` and `'#REF!'`.
    - `formatPct(x: number | null): string`: `0.3125 → '31,3%'`, `null → '—'`.
  - **`grupos.ts`:** `type DreGroup` (the 19 keys from Task 1), and `DRE_GROUP_LABEL: Record<DreGroup,string>`.
  - **`dre.ts`:**
    - `interface Conta { id: string; parentId: string | null; level: 'conta' | 'folha'; name: string; group: DreGroup; partnerKind: string | null; sort: number }`
    - `interface MesDados { month: string; totals: Map<string, number> /* folha id → cents */; salesByMethod: Record<string, number>; salesByChannel: Record<string, number>; staffCount: number | null; orders: number | null; ticketSalao: number | null; ticketDelivery: number | null }`
    - `interface LinhaDre { key: string; label: string; cents: number; pct: number | null; nivel: 0 | 1 | 2; contaId?: string; children?: LinhaDre[] }`
    - `buildDre(contas: Conta[], mes: MesDados, opts: { semRetirada: boolean }): { linhas: LinhaDre[]; resultado: ResultadoDre }`
    - `interface ResultadoDre { receitaBruta; deducoes; receitaLiquida; custosVariaveis; cmv; margem; fixas; pessoal; gastosOperacionais; resultado; naoOperacional; saldo: number; indicadores: Indicadores }`
    - `interface Indicadores { cmvPct; cmoPct; primePct; margemPct; resultadoPct; pontoEquilibrio; produtividade; ticketSalao; ticketDelivery: number | null }`
    - `pontoEquilibrioTrimestre(valores: (number | null)[]): number | null`
    - `comparativos(meses: ResultadoDre[] /* ordenados */, alvo: string): { anterior?: ResultadoDre; anoPassado?: ResultadoDre; mediaAno: ResultadoDre | null; trimestre: ResultadoDre; semestre: ResultadoDre; ano: ResultadoDre }`
    - `somarResultados(rs: ResultadoDre[]): ResultadoDre`

- [ ] **Step 1: Write the failing tests** in `dre.test.ts`. They use a fixed plan and month:
  - sales 100000 in total (pix 60000, credito 40000);
  - entrada eventos 10000;
  - deduções 5000;
  - CMV comida 20000, bebidas 8000, embalagens 2000;
  - CMO eventual 1000; tarifas 3000; impostos 6000;
  - ocupação 8000; utilidades 3000; administrativas 2000; marketing 1000; manutenção 1000; terceirizados 1500;
  - pessoal 22000; retirada 10000; financeiras 500;
  - não operacional 4000.

  Assert:
  - `receitaBruta = 110000`, `receitaLiquida = 105000`.
  - `cmv = 30000`, `custosVariaveis = 40000`, `margem = 65000`.
  - `fixas = 49000` (includes pessoal, retirada and financeiras).
  - `gastosOperacionais = 89000`, `resultado = 16000`, `saldo = 12000` (resultado − não operacional).
  - Indicators: `cmvPct ≈ 30000/105000`, `cmoPct ≈ 22000/105000`, `primePct = cmvPct + cmoPct`, `pontoEquilibrio = round(49000 / (65000/105000))`, `resultadoPct ≈ 16000/105000`.
  - `produtividade = 110000 / staffCount` when `staffCount = 10`, and `null` when it is null.
  - `semRetirada: true`: no line with key `retirada`, `fixas = 39000`, `resultado = 26000`, and the result label is `'Resultado antes da retirada dos sócios'`.
  - Zero receita: every `pct` is `null`, `pontoEquilibrio` is `null`, and nothing is `NaN`.
  - `pontoEquilibrioTrimestre([100, null, 0, 200]) = 150`.
  - `comparativos`: with Jan–Aug 2026 plus Jul/2025, target `2026-08-01` gives `anterior.month = '2026-07-01'`, `anoPassado` undefined (no Aug/2025), a trimestre of Jul+Aug, a semestre of Jul+Aug, and `ano` = the sum of Jan–Aug.
  - Line order: receita bruta, deduções, receita líquida, custos variáveis (CMV comida, CMV bebidas, embalagens, CMO eventual, tarifas, impostos), margem, despesas fixas (ocupação, utilidades, administrativas, marketing, manutenção, terceirizados, pessoal, retirada, financeiras), gastos operacionais, resultado, then the não operacional block and saldo.
- [ ] **Step 2: Run** `npx vitest run aprile/app/src/fin`. Expected: FAIL.
- [ ] **Step 3: Implement.**
  - The arithmetic is exactly spec "Estrutura do DRE".
  - Every % divides by `receitaLiquida` and is `null` when that is ≤ 0.
  - `so_caixa` groups never enter the DRE.
  - Folha lines nest under their conta, and contas under their group line.
- [ ] **Step 4: Run.** Expected: PASS.
- [ ] **Step 5: Commit** `feat(fin): regras do DRE e indicadores`.

### Task 5: Módulo de regras — caixa, previsão, mapa, metas, sócios, cardápio e sugestão de conta

**Files:**
- Create: `aprile/app/src/fin/fluxo.ts`, `mapa.ts`, `metas.ts`, `socios.ts`, `cardapio.ts`, `sugestao.ts`
- Test: one `*.test.ts` next to each file

**Interfaces:**
- **`fluxo.ts`:**
  - `saldoCorrido(inicio: number, dias: { day: string; in: number; out: number }[]): { day: string; saldo: number }[]`
  - `previsao(p: { hoje: string; saldoHoje: number; vendasUltimas4Semanas: { day: string; cents: number }[]; contasAPagar: { due_on: string; cents: number }[]; dias?: number }): { dias: { day: string; vendaPrevista: number; pagar: number; saldo: number }[]; primeiroNegativo: string | null }`
    - The default horizon is 35 days, counting from `hoje + 1`.
    - The predicted sale of a day is the integer average of the same weekday in the 4 weeks before `hoje`, where weeks with no sale count as 0. It never includes fiado (the caller already filters it).
    - Overdue unpaid bills are charged on the first day.
- **`mapa.ts`:** `mapaDoMes(month: string, vendas: { day: string; cents: number }[]): { semanas: (number | null)[][] /* 7 colunas seg..dom */; totalSemana: number[]; totalDia: number[]; total: number }`. Week 1 is the Monday–Sunday week that contains day 1. Days outside the month are `null`.
- **`metas.ts`:**
  - `type Meta = [number | null, number | null]`
  - `statusMeta(chave: string, pct: number | null, meta: Meta): 'verde' | 'amarelo' | 'vermelho' | null`
    - For costs: `pct ≤ max` gives verde, `≤ max + 2pp` gives amarelo, else vermelho.
    - For `lucro`: `pct ≥ min` gives verde, `≥ min − 2pp` gives amarelo, else vermelho.
    - A `null` pct gives `null`.
  - `METAS_PADRAO`: the Task 1 json.
- **`socios.ts`:** `saldoSocio(moves: { partner_kind: string; cents: number }[]): { aportes: number; emprestimos: number; devolucoes: number; consumo: number; proLabore: number; distribuicao: number; saldo: number }`, where `saldo = aportes + emprestimos − devolucoes − consumo`.
- **`cardapio.ts`:**
  - `precoVigente(precos: { since: string; price_cents: number; cost_cents: number | null }[], dia: string)`
  - `matriz(itens: { id: string; category: string; price: number; cost: number | null; quantity: number }[]): { id: string; cmvPct: number | null; margem: number | null; participacao: number; classe: 'estrela' | 'burro_de_carga' | 'quebra_cabeca' | 'cao' | 'sem_custo' }[]`
  - The rules are those of spec "Engenharia de cardápio", applied per category.
- **`sugestao.ts`:**
  - `normalizar(texto: string): string`: lowercase, no accents, no digits or punctuation, collapsed spaces. `'Compras Rondelli 271,10'` gives `'compras rondelli'`, and `'Hortifruit e hortaliças bar '` gives `'hortifruit e hortalicas bar'`.
  - `sugerirConta(texto: string, aliases: Map<string, string>, historico: { textoNorm: string; accountId: string }[]): string | null`. The order is: exact alias match; then the most frequent account among history entries sharing the first word of 4+ letters; then `null`.

- [ ] **Step 1: Write the failing tests**, one per rule:
  - `previsao` with saldo 5000, a constant sale of 1000 on Mondays only, and a bill of 30000 due on day 3. Assert `primeiroNegativo` and the exact saldo on days 1–3, plus an overdue bill landing on day 1.
  - `mapaDoMes('2026-09-01', ...)`: 1 Sept 2026 is a Tuesday, so `semanas[0][0] === null` and `semanas[0][1]` is the 1 Sept value.
  - `statusMeta('cmv', 0.31, [28,32]) = 'verde'`, `0.335 → 'amarelo'`, `0.36 → 'vermelho'`; `('lucro', 0.09, [10,15]) = 'amarelo'`; `('impostos', 0.08, [null,9]) = 'verde'`.
  - `saldoSocio`: aporte 1000, empréstimo 500, devolução 200, consumo 150 and pró-labore 3000 give `saldo = 1150` and `proLabore = 3000`.
  - `matriz` with 4 items in one category forming one item per quadrant, and an item with `cost: null` getting `'sem_custo'`. That item is excluded from the averages.
  - `sugerirConta` for the three paths.
- [ ] **Step 2: Run.** Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run.** Expected: PASS.
- [ ] **Step 5: Commit** `feat(fin): caixa, previsão, mapa, metas, sócios, cardápio e sugestão`.

### Task 6: App — módulo Financeiro, acesso e acesso a dados

**Files:**
- Modify: `aprile/app/src/lib/can.ts`, `aprile/app/src/lib/modulos.ts`, `aprile/app/src/App.tsx`, `aprile/app/src/styles.css`
- Create: `aprile/app/src/fin/api.ts`, `aprile/app/src/fin/useFinAcesso.ts`, `aprile/app/src/pages/Financeiro.tsx`
- Test: `aprile/app/src/lib/can.test.ts` (extend), `aprile/app/src/pages/Financeiro.test.tsx`

**Interfaces:**
- **`can.ts`:**
  - Adds `'ver_financeiro'` to `Action`. It is in the tables of dona, suporte and gerente, but not atendente or cozinha.
  - The gerente's real permission comes from `fin_access`.
- `MODULOS_ATIVOS = ['inicio', 'equipe', 'financeiro']`.
- **`useFinAcesso(restaurantId: string | null, role: Role | null): { carregando: boolean; ver: boolean; admin: boolean; socios: boolean }`.** Dona and suporte resolve to all-true without a request. Gerente calls the `fin_access` rpc. Other roles resolve to all-false.
- **`api.ts`:** thin wrappers over `getSupabase()`, each returning `{ data, error }`:
  - `contas(rid)`, `socios(rid)`, `lancamentos(rid, filtro)`;
  - `salvarLancamento(input)`, `excluirLancamento(id)`;
  - `totaisMes(rid, from, to)`, `vendasDias(rid, from, to)`, `salvarVendaDia(rid, day, linhas)`;
  - `caixaDias`, `saldoCaixa`, `contasAPagar`;
  - `movimentosSocios`, `meses(rid, from, to)`, `fecharMes`, `reabrirMes`, `garantirRecorrencias`;
  - `config(rid)`, `salvarConfig`;
  - `cardapio(rid)`, `salvarPreco`;
  - `enviarComprovante(rid, file) → path`, which writes to the `fin-comprovantes` bucket at `${rid}/${yyyy}/${mm}/${uuid}-${nome}`.
  - Errors with `code === 'FIN01'` map to the message `'Esse mês está fechado. Peça à dona para reabrir.'`.
- **Routes** `#/financeiro/<aba>`, where `aba ∈ lancar | livro | vendas | painel | dre | fluxo | socios | cardapio | configurar` and the default is `painel`.
  - `socios` and `configurar` only appear when `socios` or `admin` is true.
  - `Financeiro.tsx` renders a horizontal tab bar that scrolls at 360 px, plus the active tab.
  - Tabs that later tasks have not built yet show `Em construção`.
  - When opened, it calls `garantirRecorrencias(rid, mêsAtual)` once.

- [ ] **Step 1: Write the failing tests:**
  - `can('gerente','ver_financeiro') === true`, `can('atendente','ver_financeiro') === false`.
  - `Financeiro.test.tsx`, mocked like `Equipe.test.tsx`:
    - a dona sees the tabs `Lançar, Livro caixa, Vendas, Painel, DRE, Fluxo de caixa, Sócios, Cardápio, Configurar`;
    - a non-liberated gerente (`fin_access` → ver false) sees `O financeiro não foi liberado para a sua função. Fale com a dona.`;
    - a liberated gerente sees no `Sócios` and no `Configurar`;
    - opening calls `fin_ensure_recurring` once.
  - The App menu shows `Financeiro` for the dona and not for the atendente (extend `App.test.tsx`).
- [ ] **Step 2: Run.** Expected: FAIL.
- [ ] **Step 3: Implement.**
  - The menu item uses `acao: 'ver_financeiro'`. For the gerente, `Casca` also hides it when `useFinAcesso().ver` is false.
  - The icon path is `'M4 19V5M4 19h16M8 15v-4M12 15V8M16 15v-6'`.
- [ ] **Step 4: Run** the whole suite and `npx tsc -b`. Expected: PASS.
- [ ] **Step 5: Commit** `feat(fin): módulo Financeiro no app`.

### Task 7: Tela Lançar

**Files:**
- Create: `aprile/app/src/pages/fin/Lancar.tsx`
- Test: `aprile/app/src/pages/fin/Lancar.test.tsx`

**Interfaces:**
- Consumes: from `api.ts`, `contas`, `socios`, `salvarLancamento` and `enviarComprovante`. Also `sugerirConta` and `normalizar`, and `parseBRL`.
- Produces: `export default function Lancar({ rid, onSalvo }: { rid: string; onSalvo?: () => void })`.

**Form, top to bottom:**
1. A `Saída | Entrada` toggle, with Saída as the default.
2. Valor: `inputMode="decimal"`, using `parseBRL`.
3. Descrição ou fornecedor.
4. Conta: a search over active folhas by name or conta, with the suggestion pre-selected and marked `sugerida`.
5. Sócio: only when the folha has `partner_kind`, and required then.
6. Data: defaults to today in the restaurant's timezone.
7. Forma: the 6 options of entries.
8. `Pago | A pagar`. A pagar shows `Vencimento`, which is required.
9. Comprovante: optional file or photo, `accept="image/*,application/pdf"`.
10. A `Repetir todo mês` checkbox. It only shows for a saída, and saves a `fin_recurring` row with `due_day = min(dia, 28)` as well.

**Saving:**
- When paid, `competence_on = due_on = paid_on = data`.
- When a pagar, `paid_on = null`.
- After saving, a learned alias is stored when the user changed the suggested folha: upsert `fin_aliases(text_norm → folha)`.
- The screen then shows `Lançado.` and clears the form, keeping Saída and today's date.
- Errors: an empty or invalid valor shows `Informe um valor.`; no folha shows `Escolha a conta.`; FIN01 shows the closed-month message.

- [ ] **Step 1: Write the failing tests:**
  - It fills valor `'1.234,56'` and the description `'Compras Rondelli'`. The suggested folha comes from the mocked alias `'compras rondelli' → Hortifruti`. Saving calls insert with `amount_cents: 123456`, `kind: 'saida'` and the three dates equal.
  - A pagar without vencimento blocks with `Informe o vencimento.`
  - Choosing `Pró-labore` shows Sócio, and saving without one shows `Escolha o sócio.`
  - Changing the suggested folha upserts the alias.
  - `Repetir todo mês` inserts into `fin_recurring`.
  - A FIN01 error shows the closed-month message.
- [ ] **Step 2: Run.** Expected: FAIL.
- [ ] **Step 3: Implement.** Wire it as the `lancar` tab.
- [ ] **Step 4: Run.** Expected: PASS.
- [ ] **Step 5: Commit** `feat(fin): tela Lançar`.

### Task 8: Tela Livro caixa

**Files:**
- Create: `aprile/app/src/pages/fin/LivroCaixa.tsx`
- Test: `aprile/app/src/pages/fin/LivroCaixa.test.tsx`

**Behaviour:**
- **Filters:** mês (default current), conta (any), and situação, one of `Todos | Pagos | A pagar | A conferir`.
- **List**, ordered by date then creation:
  - date, description, account, entrada/saída in color, forma, situação;
  - a running balance (`saldoCorrido`, starting from `fin_cash_balance(dia anterior ao mês)`), only in the `Todos` and `Pagos` views. It counts paid entries only.
- **Each row opens editing**, which reuses the `Lancar` form in edit mode. Add the prop `editar?: Entrada` to `Lancar`.
- **Actions:** `Marcar como pago` (sets `paid_on` to today), and `Excluir` with a confirmation dialog `Excluir este lançamento? Fica registrado no histórico.`
- **`a_conferir` rows** show the badge `A conferir` and the buttons `Aprovar` (status → confirmado, `reviewed_by`/`reviewed_at`) and `Descartar`.
- **Comprovante:** a link that opens a signed URL, valid for 60 s.

- [ ] **Step 1: Write the failing tests:**
  - The running balance of 3 paid rows starting at 10000 shows `R$ 100,00 → …`, with exact strings.
  - The `A pagar` filter queries `paid_on is null`.
  - `Marcar como pago` updates `paid_on`.
  - `Excluir` requires confirmation.
  - `Aprovar` sets status `confirmado`.
  - A FIN01 on update shows the closed-month message next to the row.
- [ ] **Step 2: Run.** Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run.** Expected: PASS.
- [ ] **Step 5: Commit** `feat(fin): tela Livro caixa`.

### Task 9: Telas Vendas e Painel

**Files:**
- Create: `aprile/app/src/pages/fin/Vendas.tsx`, `aprile/app/src/pages/fin/Painel.tsx`, `aprile/app/src/components/Barras.tsx`
- Test: `Vendas.test.tsx`, `Painel.test.tsx`

**Behaviour:**
- **Vendas:**
  - A day picker (default yesterday).
  - One `R$` field per sales forma: dinheiro, pix, débito, crédito, vendas externas, fiado.
  - An optional `Pedidos/pessoas` count.
  - An optional split by origem (salão, delivery, eventos, dark kitchen, lojinha, couvert). When the split is not filled, the channel is `salao`.
  - Saving replaces that day's rows (delete then insert inside one rpc-free sequence; on error, show `Não salvou. Tente de novo.`).
  - Below the form, the list of the month's days with totals.
  - The text `Importar do Saipos: em breve` is shown disabled. The reader waits for the sample, per the spec.
- **Painel:**
  - A month picker.
  - The mapa de faturamento table from `mapaDoMes`: rows `1ª semana…`, columns `Seg…Dom`, `Total`, with a `Total` row and a `Média` row.
  - `Faturamento por dia` as `Barras` (SVG, one bar per day, value on hover/title).
  - Indicator cards from `buildDre` for the month: CMV %, CMO %, Prime cost, Margem, Ponto de equilíbrio, Resultado %, Ticket médio. Each card has its `statusMeta` color dot and the meta range text, such as `Meta 28–32%`.
  - A liberated gerente gets `semRetirada: true`.
- **`Barras.tsx`:** `({ dados: { rotulo: string; valor: number }[]; altura?: number }) => JSX`. It uses a pure SVG `viewBox` with `width: 100%`.

- [ ] **Step 1: Write the failing tests:**
  - Vendas: saving `pix 600,00` and `fiado 50,00` for 2026-07-03 deletes that day and inserts 2 rows with `channel: 'salao'`.
  - Painel: given mocked sales for Sept 2026 with 1 Sept = 1000, the first week row shows `—` on Seg and `R$ 10,00` on Ter.
  - The CMV card shows `30,0%` and the class `verde` against the meta `[28,32]`.
- [ ] **Step 2: Run.** Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run.** Expected: PASS.
- [ ] **Step 5: Commit** `feat(fin): telas Vendas e Painel`.

### Task 10: Tela DRE, impressão e fechamento

**Files:**
- Create: `aprile/app/src/pages/fin/Dre.tsx`, plus a print section in `styles.css`
- Test: `aprile/app/src/pages/fin/Dre.test.tsx`

**Behaviour:**
- **Month picker.** It loads 24 months back from the chosen month (for the comparatives), from `totaisMes`, `vendasDias` and `meses`.
- **Table:** line, `R$`, `%`, then columns `Mês anterior`, `Mesmo mês ano passado`, `Média do ano`, `Trimestre`, `Semestre`, `Ano`. On phones the first 3 columns stay visible and the rest scroll inside the table.
- **Drill-down.** Tapping a folha line opens the list of its lançamentos of that month, read-only, linking to the Livro caixa filtered by that conta.
- **Below the table:** the indicators block, and the `Informações não operacionais` block with `Saldo`.
- **`Imprimir / PDF`** calls `window.print()`. The print CSS hides the menus and comparatives and shows the restaurant name and month in the header, as a two-column layout with valor and %.
- **`Fechar mês`** (admin only, month not closed) opens a confirmation, then `fecharMes`. A closed month shows the badge `Mês fechado em dd/mm/aaaa` and, for admin, `Reabrir`, which asks for the motivo (required).
- **Resumo months:** when the month has entries whose description is `'Total do mês (planilha)'`, the note `Mês importado em totais` is shown.
- A liberated gerente gets `semRetirada: true` and the result label from Task 4.

- [ ] **Step 1: Write the failing tests:**
  - With mocked totals equal to the Task 4 fixture, the screen shows `Receita líquida` `R$ 1.050,00` and `Resultado operacional` `R$ 160,00`.
  - The dona sees `Fechar mês`. Confirming calls `fin_close_month`.
  - Reopening without a motivo is blocked with `Escreva o motivo.`
  - A liberated gerente sees no `Retirada dos sócios` line and sees `Resultado antes da retirada dos sócios`.
  - `Imprimir / PDF` calls `window.print`.
- [ ] **Step 2: Run.** Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run.** Expected: PASS.
- [ ] **Step 5: Commit** `feat(fin): tela DRE com impressão e fechamento`.

### Task 11: Tela Fluxo de caixa

**Files:**
- Create: `aprile/app/src/pages/fin/Fluxo.tsx`
- Test: `aprile/app/src/pages/fin/Fluxo.test.tsx`

**Behaviour:**
- **Resumo do mês** (by cash date): saldo anterior; entradas split into `Vendas` (by forma, without fiado) and other entradas by conta; saídas grouped by DRE group and then conta; saldo do mês; saldo acumulado.
- **Previsão 35 dias**, from `previsao()`:
  - inputs: today's balance (`saldoCaixa(hoje)`), the last 28 days of sales without fiado, and `contasAPagar`;
  - output: a line or bars of the projected balance, plus a table of days with bills;
  - when `primeiroNegativo` is set, a red alert: `O saldo previsto fica negativo em dd/mm.`
- **No initial balance configured** (`opening_balance_on` null and no history): a notice linking to Configurar, `Informe o saldo inicial para ver o saldo e a previsão.`

- [ ] **Step 1: Write the failing tests:**
  - The summary splits sales without fiado.
  - The alert text appears with the exact date when the mocked payables push the balance below zero.
  - The notice appears when there is no initial balance.
- [ ] **Step 2: Run.** Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run.** Expected: PASS.
- [ ] **Step 5: Commit** `feat(fin): tela Fluxo de caixa com previsão`.

### Task 12: Telas Sócios e Cardápio

**Files:**
- Create: `aprile/app/src/pages/fin/Socios.tsx`, `aprile/app/src/pages/fin/Cardapio.tsx`
- Test: `Socios.test.tsx`, `Cardapio.test.tsx`

**Behaviour:**
- **Sócios** (only when `socios` access is true):
  - a month picker;
  - one card per active partner, with aportes, empréstimos, devoluções, consumo, the month's saldo and the accumulated saldo (`saldoSocio` over all months up to the chosen one), plus pró-labore and distribuição shown apart under `Fora do saldo`;
  - each card expands into its lançamentos;
  - a quick `Notinha` button opens partner, valor and data, then saves a `saida` on the `Consumo dos sócios` folha with that partner, status confirmado and `paid_on` null.
- **Cardápio:**
  - a period picker, listing the distinct `menu_sales` periods, the latest by default;
  - a category filter;
  - a 2×2 matrix with the item names in each quadrant (`Estrela`, `Burro de carga`, `Quebra-cabeça`, `Cão`);
  - a table with item, categoria, preço, custo, CMV %, margem, quantidade, participação and classe;
  - `Sem custo` items are listed apart;
  - admin can edit preço and custo inline, which inserts a `menu_item_prices` row with `since = hoje`;
  - a liberated gerente sees and cannot edit;
  - the text `Importar produtos do Saipos: em breve` is shown disabled.

- [ ] **Step 1: Write the failing tests:**
  - Sócios: with mocked moves, the card shows `Saldo R$ 11,50` (the Task 5 fixture) and the pró-labore under `Fora do saldo`.
  - `Notinha` inserts with the partner and the consumo folha.
  - Cardápio: 4 mocked items land in the 4 quadrants.
  - Editing a cost inserts a price row dated today.
  - A gerente sees no edit buttons.
- [ ] **Step 2: Run.** Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run.** Expected: PASS.
- [ ] **Step 5: Commit** `feat(fin): telas Sócios e Cardápio`.

### Task 13: Tela Configurar

**Files:**
- Create: `aprile/app/src/pages/fin/Configurar.tsx`
- Test: `aprile/app/src/pages/fin/Configurar.test.tsx`

**Sections** (admin only), one save button each with its message next to it:
1. **Sócios:** add, rename, deactivate. Adding a partner also creates their folha `Pró-labore <nome>` under the conta Pró-labore.
2. **Plano de contas:** a list by DRE group → conta → folha, with rename, show/hide (`active`), and `Nova folha` under a conta. The DRE group of a conta cannot change.
3. **Metas:** min and max per key of `METAS_PADRAO`, in %, with an empty value meaning "sem limite".
4. **Despesas fixas:** list, edit and deactivate the `fin_recurring` rows.
5. **Saldo inicial:** valor and data.
6. **Mês:** for a chosen month, nº de funcionários (pre-filled with the active `members_public` count when empty), pedidos and tickets.
7. **Gerente:** the toggle `Liberar o financeiro para a gerente`.

- [ ] **Step 1: Write the failing tests:**
  - Adding the partner `'Marina'` inserts the partner and a folha `'Pró-labore Marina'` with `partner_kind: 'pro_labore'`.
  - Hiding a folha updates `active: false`.
  - Saving metas writes `{"cmv":[27,31],...}`.
  - The gerente toggle updates `gerente_liberada`.
  - The funcionários field is pre-filled from the members count.
- [ ] **Step 2: Run.** Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run.** Expected: PASS.
- [ ] **Step 5: Commit** `feat(fin): tela Configurar`.

### Task 14: Importador de histórico — leitores da planilha

**Files:**
- Create: `scripts/fin/leitores.ts`, `scripts/fin/tipos.ts`
- Test: `scripts/fin/leitores.test.ts`, with fixtures built in the test using `exceljs` (no files of client data)
- Modify: `package.json` (devDependency `exceljs@4.4.0`)

**Interfaces** (`tipos.ts`):
- `interface Pendencia { aba: string; linha: number; motivo: string; texto?: string }`
- `interface LinhaLivro { aba: string; linha: number; data: string; descricao: string; saida: number; entrada: number; pagoEm: string | null; letraForma: string | null; classificacao: string | null }`
- `interface VendaDia { day: string; cents: number }`
- `interface MesMapa { month: string; dias: VendaDia[]; pedidos: number | null; ticket: number | null }`
- `interface MesDre { month: string; linhas: { rotulo: string; linha: number; cents: number }[] }`, which keeps only the leaf lines, not the formula totals.
- `interface CustoFixo { descricao: string; cents: number }`
- `interface Consumo { aba: string; itens: { day: string; cents: number; obs: string | null }[] }`
- `interface PratoPlanilha { linha: number; nome: string; letraA: string | null; letraB: string | null; quantidade: number | null; valorTotal: number | null; preco: number | null; custo: number | null }`

**Functions** (`leitores.ts`). Each takes an `exceljs` `Worksheet` and returns `{ itens; pendencias: Pendencia[] }`:
- **`lerLivroCaixa(ws)`.**
  - The header row has `DATA`, `DESCRIÇÃO`, `SAÍDA`, `ENTRADA`, `SALDO`, `PAGAMENTO`, `FORMA` and `CLASSIFICAÇÃO`, found by name after trim and upper case, not by position.
  - Rows whose `DATA` is a month name (`JUNHO`) open a month block.
  - Rows without a date are skipped silently.
  - Pendências:
    - a date outside the open month block;
    - a non-numeric or error (`#REF!`) value in saída or entrada;
    - both saída and entrada empty.
  - `PAGO dd/mm` becomes `pagoEm` with the year of the row date. Otherwise `pagoEm = data`.
  - Cell values are taken from the formula result (`cell.result`) when the cell is a formula.
- **`lerMapa(ws, ano)`.**
  - Month blocks start at a row whose column A or B is a month name.
  - Week rows are `PRIMEIRA…QUINTA SEMANA`, with columns Seg..Dom.
  - Dates are derived with the rule of `mapaDoMes` (week 1 contains day 1).
  - A value on a day outside the month is a pendência.
  - `QUANTIDADE` and `TICKET` rows fill `pedidos` and `ticket`.
- **`lerDreMensal(ws)`.**
  - Months are found in the header row with dates; the value column is the date column itself.
  - Only rows whose cell is a number or a sum of literals (`=620.49+351.18`) count as leaf lines. Rows with `SUM(` or cell references are totals and are ignored.
  - It reads the leaf lines up to `Total Gastos Operacionais`, plus the não operacional leaf lines.
- **`lerCustoFixo(ws)`:** rows after the `DESPESA` and `VALOR MENSAL` header.
- **`lerConsumo(ws)`:** `DATA` and `VALOR` rows, stopping at `TOTAL`.
- **`lerCardapio(ws)`:** the header row with `Itens`, `Quant`, `Valor Total`, `Cardapio Novo` and `Ficha Tecnica`, taking columns A and B as letters. Rows with an empty name are skipped.
- **`parseValor(v: unknown): number | null`:** accepts numbers (reais) and strings like `'R$ 1.234,56'`, and returns cents. It returns `null` for errors and text.

- [ ] **Step 1: Write the failing tests:** a synthetic workbook per reader, covering:
  - a `JUNHO` block with a row dated 2023 (→ pendência), a `#REF!` value (→ pendência) and `PAGO 25/06` (→ `pagoEm '2026-06-25'`);
  - a mapa for Sept 2026 whose first week is empty, with a fourth week starting Monday 21 (→ day `2026-09-21`), `QUANTIDADE 301` and `TICKET 100,66` (→ 10066);
  - a DRE with `=620.49+351.18` (→ 97167), `=SUM(D31:D35)` (ignored) and a typed number;
  - a cardápio row with cost and one without.
- [ ] **Step 2: Run.** Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run.** Expected: PASS.
- [ ] **Step 5: Commit** `feat(fin): leitores do histórico das planilhas`.

### Task 15: Importador de histórico — ligação, gravação e conferência

**Files:**
- Create: `scripts/fin/importar-historico.ts` (CLI), `scripts/fin/ligacao.ts`, `scripts/fin/gravar.ts`, `scripts/fin/conferir.ts`
- Test: `scripts/fin/ligacao.test.ts`, `scripts/fin/gravar.test.ts`, `scripts/fin/conferir.test.ts`
- Modify: `README.md` (section "Hub Aprile — importar histórico financeiro")

**CLI**, with `SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY` set:
- `npx tsx scripts/fin/importar-historico.ts ler --restaurante <id> --arquivo planilha.xlsx --saida ./trabalho/`
  - It writes `ligacao.json` and `pendencias.csv` into `--saida`.
  - The tool prints a warning when `--saida` is inside the repository: `Use uma pasta fora do repositório: são dados da cliente.`
- `... importar --restaurante <id> --arquivo planilha.xlsx --ligacao ./trabalho/ligacao.json [--confirmar]`
  - Without `--confirmar`, it only prints what it would write plus the conferência.

**`ligacao.json`:**
- `abas`: which tab is the livro caixa, mapa, DRE, custo fixo, cardápio and each consumo tab, with that tab's partner name.
- `classificacoes`: `[{ texto, linhas, folha: <nome da folha|null>, sugestao }]`. The suggestion comes from `sugerirConta` against the restaurant's aliases and folha names.
- `letras`: `{ P: 'pix', D: 'dinheiro', B: 'boleto', C: 'cartao_pj', <outras>: null }`, with counts.
- `letrasCardapio`: `{ A: { N: null, F: null }, B: { A: null, ... } }`, to be filled by the Aprile as categories.
- `mesesResumidos`: the months that have a DRE column but no livro caixa rows.
- `entradaProLaboreVira`: `'emprestimo_socio'`.
- `socios`: the names found.

**Writing** (`gravar.ts`, via the service client):
1. Delete the restaurant's `fin_entries`, `fin_sales_daily` and `menu_sales` with `origin = 'importacao'` / `import_id` from a previous historico import. Manual and recorrência rows are kept.
2. Insert a `fin_imports` row.
3. Write the livro caixa:
   - `VENDAS` rows become `fin_sales_daily`, with `nao_informado` and `nao_informado`, summed per day.
   - Other rows become entries, with status confirmado, the folha from the ligação, and `partner_id` for partner folhas.
   - Entradas classified as pró-labore go to `Empréstimo do sócio`.
   - Rows whose classification has `folha: null` go to pendências and are not written.
4. Write the resumo months: one `saida` (or `entrada` for receita lines) per DRE leaf line, on the last day of the month, described as `Total do mês (planilha)`, with competence and paid on that day. Sales come from the mapa days.
5. Write the consumo tabs as `Consumo dos sócios` entries, with the tab's partner.
6. Custo fixo becomes `fin_recurring`, with `due_day` 10 and `starts_on` the first month after the history.
7. The mapa `pedidos` and `ticket` go to `fin_months`.
8. The cardápio becomes `menu_items` (category from `letrasCardapio`), `menu_item_prices` (`since` = period start) and one `menu_sales` period. Per the spec, the SBM period is 2025-07-01 to 2026-07-01. The period is read from the sheet's `Data Inicial` text `dd/mm/aaaa a dd/mm/aaaa`.

**Conferência** (`conferir.ts`): `conferir(dreHub: Map<month, ResultadoDre>, dreSheet: MesDre[], ligacao) → { month: string; linha: string; planilha: number; hub: number; diferenca: number }[]`. It compares per leaf line mapped to a folha and prints only the differences, together with the receita bruta total.

- [ ] **Step 1: Write the failing tests:**
  - `ligacao`: 3 distinct classifications with typos gives 3 entries with counts and the expected suggestions.
  - `gravar`, with a fake service client recording calls (like `scripts/hub/cadastro.test.ts`):
    - a second run deletes only `importacao` rows;
    - a pró-labore entrada goes to the empréstimo folha with its partner;
    - an unmapped classification is not written and goes to pendências;
    - a resumo month writes one entry per leaf line on the last day.
  - `conferir`: a 1-cent difference is reported, and equal lines are not.
- [ ] **Step 2: Run.** Expected: FAIL.
- [ ] **Step 3: Implement.** The conferência uses `buildDre` from `aprile/app/src/fin/dre.ts` with the restaurant's plan.
- [ ] **Step 4: Run** the whole suite plus `npx tsc -p supabase/tsconfig.json` and `npx tsc -b`. Expected: PASS.
- [ ] **Step 5: Commit** `feat(fin): importador de histórico (ligação, gravação e conferência)`.

### Follow-ups (not tasks of this plan)
- Saipos readers for sales and products sold. These become tasks once the dona sends the sample exports.
- The real history import of the two restaurants is an Aprile operation: run `ler`, review the ligação with the dona, then run `importar --confirmar`. It happens after deploy, outside the repository.
