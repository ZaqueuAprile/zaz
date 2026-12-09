# Ficha técnica por ingrediente — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Insumos com preço (manual ou vindo das notas), preparos e ficha técnica por prato, com custo calculado no banco e botão "Atualizar custo" no Cardápio.

**Architecture:** Uma migration nova com as tabelas, RLS, trigger anti-ciclo e funções SQL (`fin_custo_fichas`, `fin_insumos_da_nota`, `fin_itens_sem_insumo`, `fin_ligar_item`). A importação de notas do projeto 3 chama `fin_insumos_da_nota` depois de gravar os itens. No app, uma aba "Insumos" (admin) e o editor de ficha dentro do Cardápio, os dois usando um componente de receita comum.

**Tech Stack:** Supabase Postgres (RLS, `security definer set search_path = ''`), PGlite nos testes (`createTestDb`), Deno edge (`_shared/nfe`), Vite + React 19 + TS, Vitest.

**Spec:** `docs/superpowers/specs/2026-12-11-ficha-tecnica-design.md`

## Global Constraints

- Tudo da ficha (insumos, preços, preparos, linhas, ligações, custos) só para `fin_can_admin(restaurant_id)` (dona e suporte). Gerente não lê nem escreve nada.
- Dinheiro em centavos inteiros (`bigint`); quantidades e fatores `numeric`; custo de prato arredondado para centavos só no fim do prato.
- Unidades de insumo: `kg`, `L`, `un`. Quantidade em receita na unidade base: `g` (kg), `mL` (L), `un` (un). Rendimento de preparo em `g`, `mL` ou `un`.
- Preço vigente = linha de maior `desde`; no mesmo dia, `manual` ganha de `nota`.
- O custo do Cardápio (`menu_item_prices`) só muda por "Atualizar custo", que grava linha nova com `since` = hoje no fuso do restaurante, mantendo o preço vigente.
- Preparo não pode depender de si mesmo, direto ou indireto (erro `ciclo_preparo`).
- Funções SQL: `security definer set search_path = ''`, revoke de `public`/`anon`; `fin_insumos_da_nota` só `service_role`.
- Textos da tela em português; tudo funciona a partir de 360 px.
- Nova migration: `supabase/migrations/20261211000000_fin_ficha.sql` (não editar migrations já aplicadas).

## Review Focus

- Nota com o mesmo produto (fornecedor+código) em duas linhas da mesma nota → um só preço gravado (o da última linha), sem erro de chave.
- Ligação com fator errado (0, negativo, vazio) → recusada pela tela e pelo banco (`check fator > 0`).
- Insumo desativado ainda usado numa ficha → a ficha continua calculando; ele só some das buscas de novas linhas.
- Prato com ficha vazia (nenhuma linha) → não aparece como "custo 0"; aparece "sem ficha".
- Preparo com rendimento em `un` usado em ficha (ex.: 1 un de massa de pizza) → custo por unidade correto.

---

### Task 1: Banco — tabelas, RLS e anti-ciclo

**Files:**
- Create: `supabase/migrations/20261211000000_fin_ficha.sql`
- Test: `supabase/functions/_shared/db.fin-ficha.test.ts` (mesmo padrão de `db.fin-nfe.test.ts`: `createTestDb`, restaurantes A e B, membros dona/gerente/suporte/donaB, `set local role authenticated` + claims como nos testes existentes)

**Interfaces:**
- Produces (tabelas, colunas exatas):
  - `fin_insumos (id uuid pk, restaurant_id uuid not null, nome text not null check (btrim(nome) <> ''), unidade text not null check (unidade in ('kg','L','un')), ativo boolean not null default true, unique (restaurant_id, id))` + índice único `(restaurant_id, lower(nome))`.
  - `fin_insumo_precos (insumo_id uuid not null → fin_insumos on delete cascade, restaurant_id uuid not null, desde date not null, preco_cents bigint not null check (>= 0), origem text not null check (origem in ('manual','nota')), nfe_item_id uuid null → fin_nfe_itens on delete set null, primary key (insumo_id, desde, origem))`, FK composta `(restaurant_id, insumo_id)`.
  - `fin_preparos (id uuid pk, restaurant_id, nome text not null, rendimento numeric not null check (> 0), unidade_rendimento text not null check (in ('g','mL','un')), ativo boolean default true, unique (restaurant_id, id))` + único `(restaurant_id, lower(nome))`.
  - `fin_receita_linhas (id uuid pk, restaurant_id, menu_item_id uuid null, preparo_id uuid null, insumo_id uuid null, componente_preparo_id uuid null, quantidade numeric not null check (> 0), fator_correcao numeric not null default 1 check (>= 1), ordem int not null default 0)`, checks `num_nonnulls(menu_item_id, preparo_id) = 1` e `num_nonnulls(insumo_id, componente_preparo_id) = 1`, FKs compostas com `restaurant_id` para `menu_items`, `fin_preparos` (dono e componente) e `fin_insumos`, todas `on delete cascade` exceto o insumo/componente (`restrict`).
  - `fin_insumo_ligacoes (restaurant_id, emitente_cnpj text not null, codigo text not null, insumo_id uuid null, fator numeric null, primary key (restaurant_id, emitente_cnpj, codigo))`, check `(insumo_id is null and fator is null) or (insumo_id is not null and fator > 0)`, FK composta para `fin_insumos`.
  - Trigger `fin_receita_sem_ciclo` (before insert/update em `fin_receita_linhas`): se `componente_preparo_id` não é nulo e `preparo_id` não é nulo, busca recursiva nas linhas cujo dono é o componente; se alcança `preparo_id` (ou componente = dono), `raise exception 'ciclo_preparo'`.
- RLS: as cinco tabelas com select/insert/update/delete para `fin_can_admin(restaurant_id)`; grants para `authenticated`.

- [ ] **Step 1: Write the failing tests** em `db.fin-ficha.test.ts`:
  - `dona cria insumo, preço, preparo e linhas; gerente não lê nenhuma tabela (0 linhas) e não insere (42501)`.
  - `donaB não lê nem escreve no restaurante A`.
  - `nome de insumo repetido com caixa diferente dá 23505`.
  - `linha com menu_item_id e preparo_id juntos é recusada (23514)`; `linha sem componente é recusada`.
  - `ligação com insumo e fator 0 é recusada; ligação ignorada (insumo e fator nulos) é aceita`.
  - `preparo usando a si mesmo dá ciclo_preparo`; `A usa B, B usa A dá ciclo_preparo`; `A usa B, B usa C é aceito`.
  - `insumo de B não entra em ficha de A` (FK composta, 23503).
- [ ] **Step 2:** `npx vitest run supabase/functions/_shared/db.fin-ficha.test.ts` → FAIL (tabelas não existem).
- [ ] **Step 3:** Escrever a migration.
- [ ] **Step 4:** Mesmo comando → PASS; `npx vitest run` inteiro verde.
- [ ] **Step 5: Commit** `feat(fin-ficha): tabelas de insumos, preparos e fichas`.

### Task 2: Banco — custo, preços das notas e ligações

**Files:**
- Modify: `supabase/migrations/20261211000000_fin_ficha.sql`
- Test: `supabase/functions/_shared/db.fin-ficha.test.ts`

**Interfaces:**
- Consumes: tabelas da Task 1; `fin_nfe` (`emitente_cnpj`, `emitida_em`, `restaurant_id`, `situacao`), `fin_nfe_itens` (`id`, `nfe_id`, `n`, `codigo`, `descricao`, `unidade`, `valor_unit_cents`).
- Produces:
  - `fin_custo_fichas(rid uuid) returns table (tipo text, id uuid, nome text, custo numeric, completo boolean, faltando text[])` — `tipo` `'prato'` (um por `menu_items` com ≥ 1 linha; `custo` em centavos arredondado, inteiro) ou `'preparo'` (`custo` = centavos por unidade base do rendimento, sem arredondar). `faltando` = nomes dos insumos sem preço alcançados (direto ou via preparos), ordenados, sem repetição. Não-admin: nenhuma linha.
  - `fin_insumos_da_nota(p_nfe_id uuid) returns int` (quantos preços gravou) — para cada item da nota cuja ligação (`restaurant_id`, `emitente_cnpj`, `codigo`) tem `insumo_id`, faz upsert em `fin_insumo_precos` (`desde` = `emitida_em`, `origem` = `'nota'`, `preco_cents` = `round(valor_unit_cents / fator)`, `nfe_item_id`); conflito no mesmo dia → atualiza. Itens repetidos na mesma nota: vale o de maior `n`. Só `service_role`.
  - `fin_itens_sem_insumo(rid uuid) returns table (emitente_cnpj text, emitente_nome text, codigo text, descricao text, unidade text, valor_unit_cents bigint, emitida_em date)` — um por (fornecedor, código) das notas `lancada` com `emitida_em` nos últimos 90 dias (no fuso do restaurante), sem ligação (nem ignorada), com os dados da nota mais recente; ordenado por fornecedor e descrição. Só admin.
  - `fin_ligar_item(rid uuid, p_cnpj text, p_codigo text, p_insumo uuid, p_fator numeric) returns void` — upsert em `fin_insumo_ligacoes`; com insumo, aplica o preço da nota mais recente daquele produto (mesma conta de `fin_insumos_da_nota`). Só admin; `p_insumo` nulo = ignorar.
- Custo: insumo `kg`/`L` → preço ÷ 1000 por g/mL; `un` → preço por un. Linha = quantidade × fator_correcao × custo unitário. Preparo = soma ÷ rendimento. Recursão por CTE.

- [ ] **Step 1: Write the failing tests:**
  - `custo de prato com insumo kg em g`: tomate R$ 8,00/kg, 250 g, fator 1,2 → 240 centavos, completo.
  - `L em mL e un`: azeite R$ 40,00/L, 15 mL = 60; ovo R$ 0,90/un, 2 un = 180.
  - `preparo dentro de preparo`: molho (rende 2.000 g) usa 1 kg tomate (R$ 8,00/kg) = 0,4 c/g; lasanha usa 300 g molho → 120.
  - `preparo em un`: massa (rende 10 un) usa 1 kg farinha R$ 5,00 → 50 c/un; pizza usa 1 un → 50.
  - `incompleto lista o que falta` sem repetir, inclusive via preparo; prato sem linhas não aparece.
  - `preço vigente: mais recente; no mesmo dia manual ganha de nota`.
  - `gerente recebe zero linhas de fin_custo_fichas`.
  - `fin_insumos_da_nota grava preço convertido` (CX de 12 a R$ 54,00, fator 12 → 450 c/un) e devolve 1; item sem ligação e ligação ignorada não gravam; item repetido na nota grava o da última linha; `authenticated` não pode executar (42501).
  - `fin_itens_sem_insumo` lista produto sem ligação, esconde ligado e ignorado, esconde nota com mais de 90 dias e nota cancelada.
  - `fin_ligar_item com insumo já grava o preço da nota mais recente`; `fator 0 é recusado`.
- [ ] **Step 2:** FAIL. **Step 3:** Implementar as funções. **Step 4:** PASS + suíte inteira verde.
- [ ] **Step 5: Commit** `feat(fin-ficha): custo das fichas e preço dos insumos pelas notas`.

### Task 3: Importação de notas atualiza os insumos

**Files:**
- Modify: `supabase/functions/_shared/nfe/store.ts` (porta `NfeStore` + `FakeNfeStore`), `supabase/functions/_shared/nfe/supabase-store.ts`, `supabase/functions/_shared/nfe/importar.ts`
- Test: `importar.test.ts`, `supabase-store.test.ts`

**Interfaces:**
- Produces: `NfeStore.precosDosInsumos(nfeId: string): Promise<void>` — real: `rpc('fin_insumos_da_nota', { p_nfe_id })`; erro vira exceção. `FakeNfeStore` registra as chamadas em `precosChamados: string[]`.
- `importarDocumento` chama `precosDosInsumos(nfeId)` logo depois de `gravarItens`, só quando a nota tem itens. Falha nessa chamada **não** impede a importação: é logada (`nfe_precos_falhou`, só ids) e a importação segue. **[decisão: preço de insumo é secundário ao lançamento]**

- [ ] **Step 1: Failing tests:** `importar chama precosDosInsumos com o id da nota`; `falha em precosDosInsumos não impede os lançamentos`; `resumo (sem itens) não chama`; supabase-store: `precosDosInsumos chama a rpc fin_insumos_da_nota`.
- [ ] **Step 2:** FAIL. **Step 3:** Implementar. **Step 4:** `npx vitest run supabase/functions/_shared/nfe` PASS; `npx tsc -p supabase/tsconfig.json --noEmit` e `npx tsc -p supabase/tsconfig.edge.json --noEmit` limpos.
- [ ] **Step 5: Commit** `feat(fin-ficha): nota importada atualiza o preço dos insumos ligados`.

### Task 4: Hub — API e aba Insumos (insumos, itens de notas, preparos)

**Files:**
- Create: `aprile/app/src/fin/apiFicha.ts` (+ `apiFicha.test.ts`), `aprile/app/src/fin/unidades.ts` (+ teste), `aprile/app/src/components/fin/EditorReceita.tsx` (+ teste), `aprile/app/src/pages/fin/Insumos.tsx` (+ `Insumos.test.tsx`)
- Modify: `aprile/app/src/pages/Financeiro.tsx` (aba `{ id: 'insumos', label: 'Insumos' }` logo depois de `cardapio`, só `acesso.admin`), `Financeiro.test.tsx`

**Interfaces:**
- `apiFicha.ts` (mesmo padrão `com()` de `fin/api.ts`): `insumos(rid)` (com `fin_insumo_precos`), `salvarInsumo(rid, {id?, nome, unidade, ativo})`, `salvarPrecoManual(rid, insumoId, desde, precoCents)`, `preparos(rid)` (com linhas), `salvarPreparo(rid, {id?, nome, rendimento, unidadeRendimento})`, `linhas(rid, dono: {menuItemId} | {preparoId})`, `salvarLinhas(rid, dono, linhas: LinhaReceita[])` (substitui as linhas do dono: delete + insert), `custos(rid)` → `rpc('fin_custo_fichas')`, `itensSemInsumo(rid)`, `ligarItem(rid, cnpj, codigo, insumoId | null, fator | null)`.
- `LinhaReceita = { insumoId?: string; preparoId?: string; quantidade: number; fatorCorrecao: number; ordem: number }`.
- `unidades.ts`: `unidadeBase(u: 'kg'|'L'|'un'): 'g'|'mL'|'un'`, `custoUnitarioBase(precoCents: number, u): number`, `precoPorFator(valorUnitCents: number, fator: number): number` (arredonda), `textoConta(unidadeNota: string, fator: number, unidadeInsumo, valorUnitCents): string` → ex. `"1 CX = 12 un → R$ 4,50 por un"`.
- `EditorReceita` props: `{ insumos, preparos, custos, linhas, onSalvar(linhas), excluirPreparoId? }` — linhas com busca (insumos ativos e preparos, sem o próprio preparo), quantidade na unidade base, fator de correção (padrão 1), custo da linha e total; linha sem preço mostra `sem preço`.
- **Insumos.tsx**: seções **Insumos** (lista: nome, unidade, preço vigente `R$ x por kg`, origem `digitado` ou `nota de <fornecedor> em dd/mm`, variação % sobre o preço anterior; novo/editar; registrar preço), **Itens de notas sem insumo** (por fornecedor+código: descrição, unidade da nota, último preço; ações **Ligar** — escolhe insumo com sugestão por nome parecido ou **Criar insumo**, campo fator com `textoConta` ao vivo — e **Ignorar**), **Preparos** (lista com custo por unidade; editor com nome, rendimento e `EditorReceita`).

- [ ] **Step 1: Failing tests:** aba só admin; `unidades` (kg/L/un, arredondamento, texto da conta); lista mostra preço vigente e origem; registrar preço chama upsert com `origem: 'manual'`; Ligar com fator 12 mostra `1 CX = 12 un → R$ 4,50 por un` e chama `fin_ligar_item`; fator 0 bloqueia o botão; Ignorar chama `fin_ligar_item` com nulos; editor soma linhas e marca `sem preço`; editor de preparo não oferece o próprio preparo.
- [ ] **Step 2:** FAIL. **Step 3:** Implementar. **Step 4:** `npx vitest run` e `npm run build` limpos.
- [ ] **Step 5: Commit** `feat(fin-ficha): aba Insumos no Hub`.

### Task 5: Hub — ficha no Cardápio e "Atualizar custo"

**Files:**
- Modify: `aprile/app/src/pages/fin/Cardapio.tsx` (+ `Cardapio.test.tsx`)

**Interfaces:**
- Consumes: `apiFicha` (`custos`, `linhas`, `salvarLinhas`, `insumos`, `preparos`), `EditorReceita`, `salvarPreco` de `fin/api.ts`, `precoVigente` de `fin/cardapio.ts`, `hojeNoFuso`.
- Só para `admin`: na tabela, coluna **Ficha** com o custo pela ficha, a diferença % sobre o custo registrado vigente, `incompleta` (com o que falta no título) ou `sem ficha`; botão **Ficha técnica** abre o `EditorReceita` do prato. Botão **Atualizar custo** só quando a ficha está completa e o custo difere do registrado: grava `salvarPreco(itemId, hoje, precoVigente, custoFicha)` e recarrega. Gerente: nada disso aparece.

- [ ] **Step 1: Failing tests:** admin vê `R$ x,xx` e `+12%`; ficha incompleta não mostra Atualizar custo; Atualizar custo chama `menu_item_prices` upsert com `since` = hoje e `price_cents` vigente; prato sem linhas mostra `sem ficha`; gerente não vê a coluna nem o botão; abrir e salvar ficha chama `salvarLinhas`.
- [ ] **Step 2:** FAIL. **Step 3:** Implementar. **Step 4:** `npx vitest run` e `npm run build` limpos.
- [ ] **Step 5: Commit** `feat(fin-ficha): ficha técnica no Cardápio e atualizar custo`.
