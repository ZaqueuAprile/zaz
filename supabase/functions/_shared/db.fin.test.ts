import { beforeEach, describe, expect, it } from 'vitest'
import { createTestDb } from './db-test.ts'

type Db = Awaited<ReturnType<typeof createTestDb>>

const U = {
  dona: '00000000-0000-0000-0000-00000000000a',
  gerente: '00000000-0000-0000-0000-00000000000b',
  atendente: '00000000-0000-0000-0000-00000000000c',
  cozinha: '00000000-0000-0000-0000-00000000000d',
  suporte: '00000000-0000-0000-0000-00000000000e',
  donaB: '00000000-0000-0000-0000-00000000000f',
}

const TABELAS = [
  'fin_settings', 'fin_accounts', 'fin_partners', 'fin_entries', 'fin_sales_daily', 'fin_aliases', 'fin_recurring',
  'fin_months', 'fin_month_reopenings', 'fin_audit', 'fin_imports', 'menu_items', 'menu_item_prices', 'menu_sales',
]

async function membro(t: Db, rid: string, userId: string, role: string) {
  await t.db.query(`insert into auth.users (id) values ($1) on conflict do nothing`, [userId])
  await t.db.query(`insert into members (restaurant_id, user_id, role, name, pin_hash) values ($1, $2, $3, $3, 'hash')`, [rid, userId, role])
}

// Lê como superusuário (sem RLS) e volta a agir como ninguém; quem chama faz t.as(...) depois.
async function conta(t: Db, rid: string, name: string, level = 'folha') {
  await t.db.exec('reset role')
  const { rows } = await t.db.query<{ id: string }>(
    `select id from fin_accounts where restaurant_id = $1 and name = $2 and level = $3`, [rid, name, level])
  expect(rows, `${level} ${name}`).toHaveLength(1)
  return rows[0].id
}

const lancar = (t: Db, rid: string, accountId: string, amount = 1000, extra: { partnerId?: string; receipt?: string } = {}) =>
  t.db.query<{ id: string }>(
    `insert into fin_entries (restaurant_id, kind, amount_cents, description, account_id, partner_id, competence_on, paid_on, receipt_path)
     values ($1, 'saida', $2, 'teste', $3, $4, '2026-07-10', '2026-07-10', $5) returning id`,
    [rid, amount, accountId, extra.partnerId ?? null, extra.receipt ?? null])

// Um erro na consulta falha o teste (não conta como 0 linhas).
const count = async (t: Db, table: string) => (await t.db.query(`select * from ${table}`)).rows.length

describe('banco do financeiro', () => {
  let t: Db
  let a: string
  let b: string

  beforeEach(async () => {
    t = await createTestDb()
    a = (await t.db.query<{ id: string }>(`insert into restaurants (name, instance, team_phone) values ('A', 'ia', '1') returning id`)).rows[0].id
    b = (await t.db.query<{ id: string }>(`insert into restaurants (name, instance, team_phone) values ('B', 'ib', '2') returning id`)).rows[0].id
    await membro(t, a, U.dona, 'dona')
    await membro(t, a, U.gerente, 'gerente')
    await membro(t, a, U.atendente, 'atendente')
    await membro(t, a, U.cozinha, 'cozinha')
    await membro(t, a, U.suporte, 'suporte')
    await membro(t, b, U.donaB, 'dona')
  })

  it('restaurante novo nasce com plano-padrão e configurações', async () => {
    const s = await t.db.query<{ gerente_liberada: boolean; cmv: unknown; metas: Record<string, unknown> }>(
      `select gerente_liberada, metas->'cmv' as cmv, metas from fin_settings where restaurant_id = $1`, [a])
    expect(s.rows).toHaveLength(1)
    expect(s.rows[0].gerente_liberada).toBe(false)
    expect(s.rows[0].cmv).toEqual([28, 32])
    expect(s.rows[0].metas).toEqual({
      cmv: [28, 32], cmo: [22, 27], aluguel: [5, 8], utilidades: [3, 5], marketing: [1, 5], administrativas: [1, 5],
      manutencao: [1, 3], impostos: [null, 9], tarifas: [null, 3.5], lucro: [10, 15],
    })

    const acc = async (name: string, level = 'folha') => {
      const { rows } = await t.db.query<{ dre_group: string; partner_kind: string | null; affects_cash: boolean; parent_id: string | null }>(
        `select dre_group, partner_kind, affects_cash, parent_id from fin_accounts where restaurant_id = $1 and name = $2 and level = $3`,
        [a, name, level])
      expect(rows, `${level} ${name}`).toHaveLength(1)
      return rows[0]
    }
    expect(await acc('Carnes e frango')).toMatchObject({ dre_group: 'cmv_comida', partner_kind: null, affects_cash: true })
    expect(await acc('Simples Nacional')).toMatchObject({ dre_group: 'impostos' })
    expect(await acc('Aluguel')).toMatchObject({ dre_group: 'ocupacao' })
    expect(await acc('Pró-labore', 'conta')).toMatchObject({ dre_group: 'retirada', partner_kind: 'pro_labore', parent_id: null })
    expect(await acc('Pró-labore')).toMatchObject({ dre_group: 'retirada', partner_kind: 'pro_labore' })
    expect(await acc('Consumo dos sócios')).toMatchObject({ dre_group: 'deducoes', partner_kind: 'consumo_socio', affects_cash: false })
    expect(await acc('Recebimento de fiado')).toMatchObject({ dre_group: 'so_caixa' })
    expect(await acc('Lojinha')).toMatchObject({ dre_group: 'cmv_comida' })
    expect(await acc('Aporte')).toMatchObject({ dre_group: 'nao_operacional', partner_kind: 'aporte' })
    expect(await acc('Empréstimo do sócio')).toMatchObject({ dre_group: 'nao_operacional', partner_kind: 'emprestimo_socio' })
    expect(await acc('Devolução ao sócio')).toMatchObject({ dre_group: 'nao_operacional', partner_kind: 'devolucao' })
    expect(await acc('Distribuição de lucro')).toMatchObject({ dre_group: 'nao_operacional', partner_kind: 'distribuicao' })
    expect(await acc('Juros')).toMatchObject({ dre_group: 'financeiras' })

    // Toda folha fica numa conta do mesmo grupo; nomes de folha não se repetem; B tem a sua cópia.
    const orfas = await t.db.query(
      `select f.name from fin_accounts f left join fin_accounts c on c.id = f.parent_id
       where f.restaurant_id = $1 and f.level = 'folha' and (c.id is null or c.level <> 'conta' or c.dre_group <> f.dre_group)`, [a])
    expect(orfas.rows).toEqual([])
    const repetidas = await t.db.query(
      `select name from fin_accounts where restaurant_id = $1 and level = 'folha' group by name having count(*) > 1`, [a])
    expect(repetidas.rows).toEqual([])
    const grupos = await t.db.query<{ dre_group: string }>(
      `select distinct dre_group from fin_accounts where restaurant_id = $1 order by 1`, [a])
    expect(grupos.rows.map((r) => r.dre_group)).toHaveLength(19)
    const nA = await t.db.query<{ n: number }>(`select count(*)::int as n from fin_accounts where restaurant_id = $1`, [a])
    const nB = await t.db.query<{ n: number }>(`select count(*)::int as n from fin_accounts where restaurant_id = $1`, [b])
    expect(nA.rows[0].n).toBeGreaterThan(80)
    expect(nB.rows[0].n).toBe(nA.rows[0].n)

    // Semear de novo não duplica; só a service role pode chamar.
    await t.asService()
    await t.db.query(`select fin_seed_default_plan($1)`, [a])
    await t.db.exec('reset role')
    const nA2 = await t.db.query<{ n: number }>(`select count(*)::int as n from fin_accounts where restaurant_id = $1`, [a])
    expect(nA2.rows[0].n).toBe(nA.rows[0].n)
    await t.as(U.dona)
    await expect(t.db.query(`select fin_seed_default_plan($1)`, [a])).rejects.toThrow()
  })

  it('dona e suporte leem e gravam; atendente e cozinha não veem nada', async () => {
    const carnes = await conta(t, a, 'Carnes e frango')
    for (const who of [U.dona, U.suporte]) {
      await t.as(who)
      await lancar(t, a, carnes)
      expect(await count(t, 'fin_entries')).toBeGreaterThan(0)
      expect(await count(t, 'fin_accounts')).toBeGreaterThan(80)
      expect(await count(t, 'fin_settings')).toBe(1)
      const { rows } = await t.db.query<{ ok: boolean }>(`select fin_can_admin($1) and fin_can_see_partners($1) as ok`, [a])
      expect(rows[0].ok).toBe(true)
    }
    await t.as(U.dona)
    await t.db.query(`update fin_settings set opening_balance_cents = 5000 where restaurant_id = $1`, [a])
    await t.db.query(`insert into fin_partners (restaurant_id, name) values ($1, 'Marina')`, [a])
    expect(await count(t, 'fin_partners')).toBe(1)

    for (const who of [U.atendente, U.cozinha]) {
      await t.as(who)
      for (const table of ['fin_entries', 'fin_accounts', 'fin_settings', 'fin_partners', 'fin_sales_daily']) {
        expect(await count(t, table), `${who} ${table}`).toBe(0)
      }
      await expect(lancar(t, a, carnes)).rejects.toThrow()
      const { rows } = await t.db.query<{ ok: boolean }>(`select fin_can_see($1) as ok`, [a])
      expect(rows[0].ok).toBe(false)
    }
  })

  it('gerente não vê nada até ser liberada', async () => {
    const carnes = await conta(t, a, 'Carnes e frango')
    const pro = await conta(t, a, 'Pró-labore')
    const consumo = await conta(t, a, 'Consumo dos sócios')
    await t.db.query(`insert into fin_partners (restaurant_id, name) values ($1, 'Marina')`, [a])
    const socio = (await t.db.query<{ id: string }>(`select id from fin_partners where restaurant_id = $1`, [a])).rows[0].id
    await t.as(U.dona)
    await lancar(t, a, carnes, 1000, { receipt: `${a}/2026/07/x-carnes.pdf` })
    await lancar(t, a, pro, 9000, { partnerId: socio, receipt: `${a}/2026/07/y-pro.pdf` })
    await lancar(t, a, consumo, 300, { partnerId: socio })
    await t.db.query(`insert into fin_recurring (restaurant_id, description, account_id, amount_cents, due_day, starts_on, partner_id)
      values ($1, 'Aluguel', $2, 2000, 5, '2026-07-01', null), ($1, 'Pró-labore', $3, 9000, 5, '2026-07-01', $4)`, [a, carnes, pro, socio])
    await t.db.query(`insert into fin_aliases (restaurant_id, text_norm, account_id) values ($1, 'acougue', $2), ($1, 'pro labore', $3)`,
      [a, carnes, pro])

    await t.as(U.gerente)
    for (const table of ['fin_entries', 'fin_accounts', 'fin_settings', 'fin_recurring', 'fin_aliases']) {
      expect(await count(t, table), table).toBe(0)
    }
    await expect(lancar(t, a, carnes)).rejects.toThrow()

    await t.as(U.dona)
    await t.db.query(`update fin_settings set gerente_liberada = true where restaurant_id = $1`, [a])

    await t.as(U.gerente)
    const e = await t.db.query<{ amount_cents: string }>(`select amount_cents from fin_entries`)
    expect(e.rows.map((r) => Number(r.amount_cents))).toEqual([1000])
    const nomes = (await t.db.query<{ name: string }>(`select name from fin_accounts`)).rows.map((r) => r.name)
    expect(nomes).toContain('Carnes e frango')
    expect(nomes).not.toContain('Pró-labore')
    expect(nomes).not.toContain('Consumo dos sócios')
    expect(nomes).not.toContain('Aporte')
    expect(await count(t, 'fin_partners')).toBe(0)
    expect((await t.db.query<{ description: string }>(`select description from fin_recurring`)).rows).toEqual([{ description: 'Aluguel' }])
    expect((await t.db.query<{ text_norm: string }>(`select text_norm from fin_aliases`)).rows).toEqual([{ text_norm: 'acougue' }])
    const rc = await t.db.query<{ carnes: boolean; pro: boolean; outro: boolean }>(
      `select fin_can_see_receipt($1) as carnes, fin_can_see_receipt($2) as pro, fin_can_see_receipt('nada/x.pdf') as outro`,
      [`${a}/2026/07/x-carnes.pdf`, `${a}/2026/07/y-pro.pdf`])
    expect(rc.rows[0]).toEqual({ carnes: true, pro: false, outro: false })

    // Lança em folha comum; não lança em folha de sócio nem muda um lançamento para ela.
    const { rows } = await lancar(t, a, carnes, 700)
    await expect(lancar(t, a, pro, 500, { partnerId: socio })).rejects.toThrow()
    await expect(t.db.query(`update fin_entries set account_id = $1 where id = $2`, [pro, rows[0].id])).rejects.toThrow()
    // Não mexe em lançamentos de sócio (não os vê).
    const del = await t.db.query(`delete from fin_entries where account_id = $1`, [pro])
    expect(del.affectedRows).toBe(0)

    // Não altera configuração nem plano.
    const s = await t.db.query(`update fin_settings set metas = '{}'::jsonb, gerente_liberada = false where restaurant_id = $1`, [a])
    expect(s.affectedRows).toBe(0)
    const c = await t.db.query(`update fin_accounts set name = 'Carnes' where id = $1`, [carnes])
    expect(c.affectedRows).toBe(0)
    await expect(t.db.query(`insert into fin_accounts (restaurant_id, level, name, dre_group) values ($1, 'conta', 'X', 'receita')`, [a]))
      .rejects.toThrow()
    await t.db.exec('reset role')
    const chk = await t.db.query<{ liberada: boolean; name: string; n: number }>(
      `select (select gerente_liberada from fin_settings where restaurant_id = $1) as liberada,
              (select name from fin_accounts where id = $2) as name,
              (select count(*)::int from fin_entries where account_id = $3) as n`, [a, carnes, pro])
    expect(chk.rows[0]).toEqual({ liberada: true, name: 'Carnes e frango', n: 1 })
  })

  it('restaurante B não vê nada de A', async () => {
    const carnes = await conta(t, a, 'Carnes e frango')
    await t.db.query(`insert into fin_partners (restaurant_id, name) values ($1, 'Marina')`, [a])
    const imp = (await t.db.query<{ id: string }>(`insert into fin_imports (restaurant_id, kind, file_name, rows_read, rows_written, rows_pending)
      values ($1, 'vendas', 'x.xlsx', 1, 1, 0) returning id`, [a])).rows[0].id
    const ent = (await lancar(t, a, carnes)).rows[0].id
    await t.db.query(`insert into fin_sales_daily (restaurant_id, day, payment_method, channel, amount_cents, import_id)
      values ($1, '2026-07-10', 'pix', 'salao', 5000, $2)`, [a, imp])
    await t.db.query(`insert into fin_aliases (restaurant_id, text_norm, account_id) values ($1, 'acougue', $2)`, [a, carnes])
    await t.db.query(`insert into fin_recurring (restaurant_id, description, account_id, amount_cents, due_day, starts_on)
      values ($1, 'Carne', $2, 2000, 5, '2026-07-01')`, [a, carnes])
    await t.db.query(`insert into fin_months (restaurant_id, month) values ($1, '2026-07-01')`, [a])
    await t.db.query(`insert into fin_month_reopenings (restaurant_id, month, reason, by) values ($1, '2026-07-01', 'x', $2)`, [a, U.dona])
    await t.db.query(`insert into fin_audit (restaurant_id, entry_id, action, before) values ($1, $2, 'delete', '{}')`, [a, ent])
    const item = (await t.db.query<{ id: string }>(`insert into menu_items (restaurant_id, name, category) values ($1, 'Moqueca', 'Pratos') returning id`, [a])).rows[0].id
    await t.db.query(`insert into menu_item_prices (item_id, since, price_cents, cost_cents) values ($1, '2025-07-01', 9000, 3000)`, [item])
    await t.db.query(`insert into menu_sales (restaurant_id, item_id, period_start, period_end, quantity, amount_cents)
      values ($1, $2, '2025-07-01', '2026-07-01', 10, 90000)`, [a, item])

    await t.as(U.dona)
    for (const table of TABELAS) expect(await count(t, table), `dona A ${table}`).toBeGreaterThan(0)

    await t.as(U.donaB)
    expect((await t.db.query<{ n: number }>(`select count(*)::int as n from fin_settings`)).rows[0].n).toBe(1)
    for (const table of TABELAS) {
      const { rows } = await t.db.query<{ n: number }>(
        table === 'menu_item_prices'
          ? `select count(*)::int as n from menu_item_prices p join menu_items i on i.id = p.item_id where i.restaurant_id = $1`
          : `select count(*)::int as n from ${table} where restaurant_id = $1`, [a])
      expect(rows[0].n, `B lê ${table}`).toBe(0)
    }
    // Nem grava em A.
    await expect(lancar(t, a, carnes)).rejects.toThrow()
    await expect(t.db.query(`insert into fin_sales_daily (restaurant_id, day, payment_method, channel, amount_cents)
      values ($1, '2026-07-11', 'pix', 'salao', 1)`, [a])).rejects.toThrow()
    await expect(t.db.query(`insert into menu_item_prices (item_id, since, price_cents) values ($1, '2026-01-01', 1)`, [item])).rejects.toThrow()
    const up = await t.db.query(`update fin_settings set gerente_liberada = true where restaurant_id = $1`, [a])
    expect(up.affectedRows).toBe(0)
    // Venda de prato de A registrada em B também não passa.
    await expect(t.db.query(`insert into menu_sales (restaurant_id, item_id, period_start, period_end, quantity, amount_cents)
      values ($1, $2, '2026-01-01', '2026-02-01', 1, 1)`, [b, item])).rejects.toThrow()
  })

  it('lançamento só aponta para folha do mesmo restaurante', async () => {
    const contaCmv = await conta(t, a, 'CMV comida', 'conta')
    const carnesB = await conta(t, b, 'Carnes e frango')
    const carnes = await conta(t, a, 'Carnes e frango')
    await t.as(U.dona)
    await expect(lancar(t, a, contaCmv)).rejects.toThrow()
    await expect(lancar(t, a, carnesB)).rejects.toThrow()
    await expect(t.db.query(`insert into fin_recurring (restaurant_id, description, account_id, amount_cents, due_day, starts_on)
      values ($1, 'x', $2, 1, 5, '2026-07-01')`, [a, carnesB])).rejects.toThrow()
    await expect(t.db.query(`insert into fin_aliases (restaurant_id, text_norm, account_id) values ($1, 'x', $2)`, [a, contaCmv]))
      .rejects.toThrow()
    const { rows } = await lancar(t, a, carnes)
    await expect(t.db.query(`update fin_entries set account_id = $1 where id = $2`, [carnesB, rows[0].id])).rejects.toThrow()
    // Também como service role (sem RLS), a trava continua.
    await t.asService()
    await expect(lancar(t, a, carnesB)).rejects.toThrow()
    await expect(lancar(t, a, contaCmv)).rejects.toThrow()
  })
})
