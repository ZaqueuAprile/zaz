# Leitores das planilhas do Saipos Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A dona importa, na tela Vendas, as planilhas do Saipos: vendas por forma de pagamento, vendas por período (pedidos e taxa de serviço) e itens vendidos. O Hub grava vendas do dia, pedidos, taxa de serviço (dedução, conta a pagar) e quantidades por prato.

**Architecture:**
- O xlsx é lido no navegador com exceljs, por leitores puros em `aprile/app/src/fin/saipos/`.
- O app manda um payload jsonb para funções `security definer` atômicas, uma por tipo de arquivo, mais uma de prévia.
- Toda regra de gravação (substituição, repartição por origem, taxa do mês, conflitos) mora no banco e é testada com PGlite.

**Tech Stack:** Postgres/Supabase (PL/pgSQL, RLS), Vite + React 19 + TS, exceljs 4.4.0, Vitest (PGlite via `createTestDb`, Testing Library).

**Spec:** `docs/superpowers/specs/2026-12-12-saipos-planilhas-design.md`

## Global Constraints

- Nenhuma planilha real de cliente entra no repositório. Os testes montam planilhas sintéticas com exceljs.
- Quem importa: dona e suporte (`public.fin_can_admin(rid)`). Gerente: botão oculto, e as funções levantam errcode `42501`.
- Funções novas: `security definer`, `set search_path = ''`, `revoke execute ... from public, anon`, `grant execute ... to authenticated`.
- Tabelas novas: RLS ligada; política de leitura `fin_can_admin(restaurant_id)`; `revoke all ... from anon, authenticated`, depois `grant select` a authenticated. Escrita só pelas funções.
- Dinheiro em centavos inteiros (`bigint`). Cada célula é convertida e arredondada uma vez.
- Formas: Crédito→`credito`, Débito→`debito`, Pix→`pix`, Dinheiro→`dinheiro`, Fiado→`fiado`. Sem acento e sem diferenciar maiúsculas. Qualquer outra forma→`externa`, com aviso.
- Origem pela coluna `Pedido`: Salão e Ficha→`salao`; Delivery, Entrega e Retirada→`delivery`; qualquer outra→`salao`, com aviso.
- Cancelado (`Está cancelado` = `S`) não entra em total, taxa nem pedidos.
- Taxa de serviço: um lançamento `saida` por mês na folha "Serviço 10%".
  - competência = último dia do mês; vencimento = dia 5 do mês seguinte; `paid_on` nulo;
  - descrição exata `Taxa de serviço — Saipos`; origem `importacao`; status `confirmado`.
- Mês fechado (`public.fin_month_closed(rid, d)`) recusa a importação inteira.
- Novos `fin_imports.kind`: `saipos_pagamentos`, `saipos_periodo`, `saipos_itens`.
- Prato criado pela importação: categoria `Saipos`; preço = `round(cents / quantidade)`; `since` = início do período.
- Textos de tela em português do Brasil. A tela cabe em 360px.
- Erros das funções são levantados com `raise exception '<codigo>' using errcode = 'P0001', detail = <json>`. Códigos: `formato_invalido`, `mes_fechado`, `vendas_digitadas`, `periodo_em_conflito`, `conta_servico_ausente`.

## Review Focus

1. **Mesmo arquivo de pagamentos importado duas vezes:** as linhas do período ficam idênticas, sem duplicar (Task 2, teste `reimportar pagamentos não duplica`).
2. **Coluna de dia toda vazia no relatório de pagamentos:** o dia entra no período e as vendas antigas dele são apagadas (Task 2, teste `dia sem vendas no período apaga o antigo`; Task 4, teste `período vai do primeiro ao último Dia - mesmo vazio`).
3. **Célula de data como Date do exceljs, e não texto:** vira a mesma data `aaaa-mm-dd`, sem deslocar por fuso (Task 4, teste `data como Date não desloca o dia`).
4. **Nomes de prato iguais a menos de espaços e maiúsculas no mesmo arquivo:** são somados numa linha só (Task 4, teste `itens com nome igual normalizado são somados`; Task 3, teste `apelido casa nome com acento e espaços`).
5. **Forma com acento ou maiúsculas diferentes** ("CRÉDITO", "Credito", "PIX"): vai para a forma certa, sem aviso (Task 4, teste `formas sem acento e maiúsculas`).

---

### Task 1: Tabelas, pedidos por dia e importação do arquivo de período

**Files:**
- Create: `supabase/migrations/20261212000000_fin_saipos.sql`
- Create: `supabase/functions/_shared/db.fin-saipos.test.ts` (copiar o arranjo `membro`/`U` de `db.fin-ficha.test.ts`)

**Interfaces:**
- Produces (SQL):
  - Tabela `public.fin_saipos_pedidos`: `restaurant_id uuid`, `day date`, `channel text` (mesmo check de `fin_sales_daily.channel`), `total_cents bigint >= 0`, `taxa_cents bigint >= 0`, `pedidos int >= 0`, `import_id uuid`. Unique `(restaurant_id, day, channel)`. FK `(restaurant_id, import_id)` → `fin_imports`, com `on delete set null (import_id)`.
  - Tabela `public.menu_aliases`: `restaurant_id`, `name_norm text`, `item_id uuid`. PK `(restaurant_id, name_norm)`. FK `(restaurant_id, item_id)` → `menu_items (restaurant_id, id)`, com `on delete cascade`.
  - `fin_imports.kind`: check substituído para incluir os 3 kinds novos.
  - `public.fin_norm_nome(text) returns text immutable`: aplica, nesta ordem, `translate` dos acentos pt-BR (áàâãäéèêëíìîïóòôõöúùûüç e maiúsculas) para a letra sem acento, depois `lower`, depois troca `\s+` por um espaço, depois `btrim`.
  - `public.fin_saipos_periodo(rid uuid, p jsonb) returns jsonb`.
    - `p = {arquivo text, inicio date, fim date, linhas_lidas int, dias: [{dia, channel, total_cents, taxa_cents, pedidos}]}`.
    - Retorna `{import_id, dias, taxa: [{mes: 'aaaa-mm-01', cents}]}`.
  - `public.fin_sales_days`: redefinida para somar também os pedidos de `fin_saipos_pedidos`, no dia e na origem.
    - Cada `(day, channel)` de `fin_saipos_pedidos` entra como uma linha `(day, 'nao_informado', channel, 0, pedidos)`.
    - Ela é unida às linhas de vendas e reagrupada.
  - Função interna `public.fin_saipos_refazer_taxa(rid uuid, mes date, import uuid)`: revogada de public/anon/authenticated.

- [ ] **Step 1: Write the failing tests** in `db.fin-saipos.test.ts`:
  - `periodo grava pedidos por dia e origem`: dias `[{dia:'2026-12-03',channel:'salao',total_cents:164340,taxa_cents:14940,pedidos:5}]` → 1 linha em `fin_saipos_pedidos` com esses valores; 1 `fin_imports` com kind `saipos_periodo`, `period_start '2026-12-03'`, `rows_written 1`.
  - `periodo substitui só os dias do período`: importar 02..04; depois importar 03..03 com outros valores → o dia 02 continua, o dia 03 muda, o dia 04 é apagado.
  - `taxa vira conta a pagar do mês em Serviço 10%`: depois de importar, existe 1 `fin_entries` com kind `saida`, `amount_cents` = soma das `taxa_cents`, a conta de nome `Serviço 10%`, `competence_on '2026-12-31'`, `due_on '2027-01-05'`, `paid_on` nulo, `description 'Taxa de serviço — Saipos'`, `origin 'importacao'`.
  - `taxa do mês em duas importações parciais`: importar 01..10 com taxa 100, depois 11..20 com taxa 50 → um só lançamento de 150.
  - `taxa já paga só muda o valor`: marcar `paid_on '2027-01-04'` no lançamento; reimportar com outra taxa → mesmo id, `amount_cents` novo, `paid_on` mantido.
  - `taxa zero apaga o lançamento`.
  - `período em dois meses refaz as duas taxas`: 30/11..01/12 → lançamentos em nov e dez.
  - `mes fechado recusa`: fechar dezembro em `fin_months` (`closed_at`) → erro `mes_fechado` e nada gravado.
  - `gerente e restaurante alheio recusados`: rejeitam com `{ code: '42501' }`.
  - `payload inválido`: channel `'xx'`, dia fora de inicio..fim, dia+channel repetido, total negativo → cada um dá `formato_invalido` e nada é gravado.
  - `sales_days soma pedidos do Saipos`: uma venda digitada no dia 03 (salão, 1000, orders 2) + pedidos do Saipos (dia 03, salão, 5) → `fin_sales_days` dá `orders` 7 no total do dia 03, e os cents do dia continuam 1000.
  - `leitura de fin_saipos_pedidos só admin`: gerente lê 0 linhas.

- [ ] **Step 2:** Run `npx vitest run supabase/functions/_shared/db.fin-saipos.test.ts`. Expected: FAIL (as tabelas não existem).

- [ ] **Step 3: Implement the migration.**
  - Ordem dentro de `fin_saipos_periodo`:
    1. checar `fin_can_admin`;
    2. validar o payload;
    3. checar mês fechado para cada mês de inicio..fim;
    4. inserir `fin_imports` com `rows_read = linhas_lidas`;
    5. apagar de `fin_saipos_pedidos` os dias entre inicio e fim;
    6. inserir os dias;
    7. para cada mês de inicio..fim, chamar `fin_saipos_refazer_taxa`.
  - `fin_saipos_refazer_taxa`:
    - Soma `taxa_cents` de `fin_saipos_pedidos` no mês inteiro.
    - Acha a conta "Serviço 10%": `level = 'folha'`, `name = 'Serviço 10%'` do restaurante. Se não existir, levanta `conta_servico_ausente`.
    - Acha o lançamento do mês pela descrição exata + conta + `origin = 'importacao'` + competência no mês.
    - Se a soma é 0: apaga o lançamento.
    - Se o lançamento existe e está pago: atualiza `amount_cents` e `import_id`.
    - Se existe e não está pago: atualiza valor, `import_id` e datas.
    - Se não existe: insere.

- [ ] **Step 4:** Run the same command. Expected: PASS. Also run `npx vitest run supabase/functions/_shared` and expect all to pass.

- [ ] **Step 5: Commit.** Message: `feat(fin-saipos): pedidos por dia e taxa de serviço do arquivo de período`.

### Task 2: Importação do arquivo de pagamentos

**Files:**
- Modify: `supabase/migrations/20261212000000_fin_saipos.sql`
- Modify: `supabase/functions/_shared/db.fin-saipos.test.ts`

**Interfaces:**
- Consumes: `fin_saipos_pedidos` (Task 1).
- Produces: `public.fin_saipos_pagamentos(rid uuid, p jsonb, substituir_digitadas boolean) returns jsonb`.
  - `p = {arquivo, inicio, fim, linhas_lidas, vendas: [{dia, forma, cents}]}`, com `forma` em `dinheiro|pix|debito|credito|externa|fiado`.
  - Retorna `{import_id, dias, linhas}`.

- [ ] **Step 1: Write the failing tests:**
  - `pagamentos sem pedidos vai tudo para salão`: vendas `[{dia:'2026-12-03',forma:'credito',cents:141020},{dia:'2026-12-03',forma:'debito',cents:23320}]` → 2 linhas, channel `salao`, `orders` nulo, `import_id` preenchido, `fin_imports.kind 'saipos_pagamentos'`.
  - `reparte por origem na proporção do período, total exato`:
    - pedidos do período: salão 2 + delivery 1, em `total_cents`; venda crédito de 1000 num dia.
    - resultado: salão 667 e delivery 333, somando 1000.
    - com 3 formas, cada forma soma exatamente o seu valor.
  - `reimportar pagamentos não duplica`: importar duas vezes o mesmo payload dá o mesmo conjunto de linhas (count e somas).
  - `dia sem vendas no período apaga o antigo`: há venda importada no dia 05; o payload tem inicio 04, fim 06 e nenhuma venda no dia 05 → o dia 05 fica sem linhas.
  - `digitadas bloqueiam sem a caixa`: venda com `import_id` nulo no dia 03 → erro `vendas_digitadas`, com detail contendo `2026-12-03`, e nada muda. Com `substituir_digitadas = true`, grava e a digitada some.
  - `nao_informado do período é substituído`.
  - `mes fechado recusa`, `gerente recusado`, `restaurante alheio recusado`.
  - `forma inválida`, `cents negativo`, `dia+forma repetido` → `formato_invalido`.

- [ ] **Step 2:** Run `npx vitest run supabase/functions/_shared/db.fin-saipos.test.ts`. Expected: FAIL on the new tests.

- [ ] **Step 3: Implement `fin_saipos_pagamentos`.**
  - Pesos `w_c` = soma de `total_cents` de `fin_saipos_pedidos` por channel, em inicio..fim. W = Σw. Se W = 0, tudo vai para `salao`.
  - Para cada venda: `base_c = floor(cents * w_c / W)`. O resto `cents − Σbase` é distribuído de 1 em 1 centavo aos channels com maior `(cents * w_c) mod W`; no empate, vence a ordem alfabética do channel.
  - Partes zero não geram linha.
  - O resto da ordem segue a Task 1: admin → validar → mês fechado → digitadas → `fin_imports` → apagar o período → inserir.

- [ ] **Step 4:** Run the same command. Expected: PASS.

- [ ] **Step 5: Commit.** Message: `feat(fin-saipos): vendas por forma de pagamento com repartição por origem`.

### Task 3: Itens vendidos e prévia

**Files:**
- Modify: `supabase/migrations/20261212000000_fin_saipos.sql`
- Modify: `supabase/functions/_shared/db.fin-saipos.test.ts`

**Interfaces:**
- Produces:
  - `public.fin_saipos_itens(rid uuid, p jsonb) returns jsonb`.
    - `p = {arquivo, inicio, fim, linhas_lidas, itens: [{nome, quantidade, cents, prato_id: uuid|null, criar: boolean}]}`.
    - Retorna `{import_id, pratos, criados}`.
    - Item com `prato_id`: grava o apelido `fin_norm_nome(nome)` → `prato_id` quando `fin_norm_nome(nome) <> fin_norm_nome(prato.name)`. O upsert é pela PK.
    - Item com `criar = true`: cria o `menu_items` (nome = `btrim(nome)`, categoria `Saipos`) e o `menu_item_prices` (`since` = inicio, `price_cents` = `round(cents / quantidade)`, ou 0 se quantidade = 0).
    - Exatamente um de `prato_id` / `criar` deve vir preenchido. O prato tem de ser do `rid`.
  - `public.fin_saipos_previa(rid uuid, p jsonb) returns jsonb`.
    - Entrada `p = {pagamentos?: {inicio, fim}, periodo?: {inicio, fim}, itens?: {inicio, fim, nomes: text[]}}`.
    - Saída: `{digitadas: date[], meses_fechados: date[], servico_outros: [{mes, cents}], taxa_paga: [{mes, cents}], conflitos_itens: [{inicio, fim}], pratos: [{nome, prato_id, prato_nome}]}`.
      - `digitadas` vem do intervalo de pagamentos.
      - `meses_fechados` cobre pagamentos e período.
      - `servico_outros` são os lançamentos na conta "Serviço 10%" nos meses do período que não são o lançamento Saipos.
      - `taxa_paga` é o lançamento Saipos do mês, se pago.
      - `pratos` traz o casamento por apelido, depois por nome único entre os ativos; `prato_id` é nulo quando não casa.

- [ ] **Step 1: Write the failing tests:**
  - `itens gravam menu_sales do período`: prato "Lasagna alla Bolognese" existe; item `{nome:'Lasagna alla Bolognese ', quantidade:10, cents:70000, prato_id, criar:false}` → `menu_sales` com quantity 10 e amount 70000 em 2026-12-01..2026-12-31; `fin_imports.kind 'saipos_itens'`.
  - `criar prato`: `{nome:'Coca cola zero ', quantidade:12, cents:10800, prato_id:null, criar:true}` → `menu_items` com name `Coca cola zero`, category `Saipos`, preço 900 desde 2026-12-01.
  - `apelido casa nome com acento e espaços`: item "Agua  sem GAS" com `prato_id` de "Água sem gás" → nenhum apelido é gravado, porque o nome normalizado é igual. Item "Coca zero" com `prato_id` de "Coca cola zero" → apelido gravado, e a prévia seguinte casa "COCA ZERO" com esse prato.
  - `reimportar período igual substitui`.
  - `período contido substitui, cruzado recusa`: importar 01..31/12; importar 01..15/12 → `periodo_em_conflito`. Importar 01/11..31/12 → substitui o de dezembro.
  - `conflito com histórico`: `menu_sales` de `fin_imports.kind 'historico'` em 01/12..31/12 → importar 01..31/12 dá `periodo_em_conflito`, com detail listando o período.
  - `prato de outro restaurante recusado` (`formato_invalido`); `gerente recusado`.
  - `previa`: com uma venda digitada no dia 03, dezembro fechado, um lançamento manual de "Serviço 10%" em dezembro de 5000, e a taxa Saipos de dezembro paga → a prévia devolve exatamente esses itens.

- [ ] **Step 2:** Run `npx vitest run supabase/functions/_shared/db.fin-saipos.test.ts`. Expected: FAIL on the new tests.

- [ ] **Step 3: Implement both functions.** Conflito: existe `menu_sales` do rid com interseção de período e que não é (de um import `saipos_itens` **e** contido em inicio..fim).

- [ ] **Step 4:** Run the same command, then `npx vitest run supabase/functions/_shared`. Expected: PASS.

- [ ] **Step 5: Commit.** Message: `feat(fin-saipos): itens vendidos com apelidos e prévia da importação`.

### Task 4: Leitores das planilhas

**Files:**
- Modify: `package.json`: mover `exceljs` de devDependencies para dependencies, mesma versão `4.4.0`.
- Create: `aprile/app/src/fin/saipos/ler.ts`
- Test: `aprile/app/src/fin/saipos/ler.test.ts`, com planilhas montadas via `new ExcelJS.Workbook()`.

**Interfaces:**
- Produces (TS):

```ts
export type Origem = 'salao' | 'delivery'
export type Forma = 'dinheiro' | 'pix' | 'debito' | 'credito' | 'externa' | 'fiado'
export interface LeituraPagamentos { tipo: 'pagamentos'; arquivo: string; inicio: string; fim: string; linhasLidas: number; vendas: { dia: string; forma: Forma; cents: number }[]; formasDesconhecidas: string[] }
export interface LeituraPeriodo { tipo: 'periodo'; arquivo: string; inicio: string; fim: string; linhasLidas: number; dias: { dia: string; channel: Origem; total_cents: number; taxa_cents: number; pedidos: number }[]; pedidos: number; cancelados: number; origensDesconhecidas: string[] }
export interface LeituraItens { tipo: 'itens'; arquivo: string; inicio: string; fim: string; linhasLidas: number; itens: { nome: string; quantidade: number; cents: number }[] }
export type Leitura = LeituraPagamentos | LeituraPeriodo | LeituraItens
export class ErroSaipos extends Error { constructor(public codigo: 'formato_desconhecido' | 'arquivo_vazio', public arquivo: string) }
export function normNome(s: string): string            // mesma regra de fin_norm_nome
export function centavos(v: unknown): number | null    // 268.4 | '268.4' | '1.234,56' | '' → 26840 | 26840 | 123456 | null
export function dataIso(v: unknown): string | null     // '02/12/2026' | '02/12/2026 19:59' | '02/12/2026, 19:59:09' | Date → '2026-12-02'
export function lerPlanilha(ws: import('exceljs').Worksheet, arquivo: string): Leitura   // lança ErroSaipos
export async function lerArquivo(dados: ArrayBuffer, arquivo: string): Promise<Leitura>  // import('exceljs') sob demanda, 1ª aba
```

- [ ] **Step 1: Write the failing tests:**
  - `reconhece os três formatos`, e `formato desconhecido lança ErroSaipos`.
  - `pagamentos`: cabeçalho + Crédito com `'268.4'` em 02/12 e `''` em 03/12, Débito `'233.2'` em 03/12 → inicio `2026-12-02`, fim `2026-12-03`, vendas `[{dia:'2026-12-02',forma:'credito',cents:26840},{dia:'2026-12-03',forma:'debito',cents:23320}]`.
  - `período vai do primeiro ao último Dia - mesmo vazio`.
  - `formas sem acento e maiúsculas`: "CRÉDITO", "Credito" e "PIX" vão para as formas certas, com `formasDesconhecidas` vazio. "Vale Refeição" vai para `externa` e aparece em `formasDesconhecidas`.
  - `periodo soma por dia e origem e ignora cancelados`: pedidos Salão 02/12 N total '268.4' taxa '24.4'; Salão 02/12 S; Delivery 02/12 N '100' '0' → dias salão `{26840, 2440, 1}` e delivery `{10000, 0, 1}`, `cancelados: 1`, `pedidos: 2`.
  - `origem desconhecida vai para salão com aviso` ("Balcão").
  - `itens lê só a seção Itens`: datas da linha 2; para na linha em branco antes de `Opções`; "- Nada " não entra.
  - `itens com nome igual normalizado são somados`: "Coca cola zero " 12/108 + "coca  cola zero" 1/9 → um item, quantidade 13, cents 11700, nome `Coca cola zero`.
  - `data como Date não desloca o dia`: célula `new Date(Date.UTC(2026,11,2))` → `2026-12-02`.
  - `centavos` e `normNome`: tabelas de casos, incluindo `normNome(' Água  sem GÁS ') === 'agua sem gas'`.

- [ ] **Step 2:** Run `npx vitest run aprile/app/src/fin/saipos`. Expected: FAIL.

- [ ] **Step 3: Implement `ler.ts`.**
  - Reconhecimento:
    - a célula A1 normalizada `forma de pagamento` → pagamentos;
    - a linha 1 contém `pedido`, `data da venda` e `esta cancelado` → período;
    - a célula A1 `data inicial:` e uma linha com A=`itens` → itens.
  - Colunas são achadas pelo nome normalizado, nunca pela posição.

- [ ] **Step 4:** Run the same command. Expected: PASS. Also run `npm run build`; it must succeed, with exceljs in a separate chunk.

- [ ] **Step 5: Commit.** Message: `feat(fin-saipos): leitores das planilhas do Saipos`.

### Task 5: Importar na tela Vendas

**Files:**
- Create: `aprile/app/src/fin/apiSaipos.ts` and `aprile/app/src/fin/apiSaipos.test.ts`
- Create: `aprile/app/src/components/fin/ImportarSaipos.tsx` and `.test.tsx`
- Modify: `aprile/app/src/pages/fin/Vendas.tsx`: prop `admin?: boolean`; renderiza `<ImportarSaipos>` acima do formulário quando admin; recarrega os dias com `onImportado`. Esconde as linhas de 0 centavos vindas de `fin_sales_days`.
- Modify: `aprile/app/src/pages/Financeiro.tsx:110`: passar `admin={acesso.admin}` ao Vendas.
- Modify: `aprile/app/src/pages/fin/Vendas.test.tsx`

**Interfaces:**
- Consumes: Tasks 1–4.
- Produces (TS, `apiSaipos.ts`, mesmo padrão `com(...)` de `fin/api.ts`):
  - `previaSaipos(rid: string, leituras: Leitura[]): Promise<{ data: PreviaSaipos | null; error }>`, que monta o `p` da `fin_saipos_previa`;
  - `importarPeriodo(rid, l: LeituraPeriodo)`, `importarPagamentos(rid, l: LeituraPagamentos, substituirDigitadas: boolean)`, `importarItens(rid, l: LeituraItens, escolhas: Record<string, { pratoId: string } | { criar: true }>)`;
  - `mensagemSaipos(error): string`, que mapeia os códigos.

  | Código | Mensagem |
  |--------|----------|
  | `mes_fechado` | `Há mês fechado no período: <meses>. Reabra o mês para importar.` |
  | `vendas_digitadas` | `Há vendas digitadas em <dias>. Marque "Substituir as vendas digitadas destes dias".` |
  | `periodo_em_conflito` | `Já há quantidades de pratos em <período> que cruzam este arquivo.` |
  | `conta_servico_ausente` | `Falta a folha "Serviço 10%" no plano de contas.` |
  | `formato_invalido` | `Arquivo com dados inválidos.` |
  | `42501` | `Sem permissão para importar.` |
  | `formato_desconhecido` (ErroSaipos) | `Arquivo não reconhecido: <nome>. Exporte do Saipos "Vendas por forma de pagamento", "Vendas por período" ou "Itens vendidos".` |

- Ordem de gravação: período → pagamentos → itens. Ao falhar, a mensagem diz `Não entrou: <arquivo> — <mensagem>`, e os anteriores ficam gravados.

- [ ] **Step 1: Write the failing tests**, mockando `lerArquivo` e o supabase como nos testes existentes:
  - `prévia mostra restaurante, totais e taxa`: renderiza `grava em: <NOME>` (prop `nomeRestaurante`), o total por forma em BRL e "Taxa de serviço".
  - `digitadas exigem a caixa`: o botão Gravar fica desabilitado até marcar "Substituir as vendas digitadas destes dias".
  - `mês fechado bloqueia gravar e mostra a mensagem`.
  - `prato novo: criar por padrão, ou escolher prato existente`.
  - `grava na ordem período, pagamentos, itens` e chama `onImportado`.
  - `falha no segundo arquivo informa qual não entrou`.
  - `formas desconhecidas e origens desconhecidas viram avisos`.
  - `Vendas não mostra o importador para gerente`.

- [ ] **Step 2:** Run `npx vitest run aprile/app/src/fin/apiSaipos.test.ts aprile/app/src/components/fin/ImportarSaipos.test.tsx aprile/app/src/pages/fin/Vendas.test.tsx`. Expected: FAIL.

- [ ] **Step 3: Implement**, following the spec's screen sketch. `<input type="file" accept=".xlsx" multiple>` com o rótulo `Importar do Saipos`. A prévia é montada com `previaSaipos`. O Financeiro já passa `nomeRestaurante` a outras abas; passe-o também ao Vendas.

- [ ] **Step 4:** Run the same command, then the full `npx vitest run` and `npm run build`. Expected: all pass, build ok.

- [ ] **Step 5: Commit.** Message: `feat(fin-saipos): importar planilhas do Saipos na tela Vendas`.
