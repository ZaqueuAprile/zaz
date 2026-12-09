import { beforeEach, describe, expect, it } from 'vitest'
import { createTestDb } from './db-test.ts'

type Db = Awaited<ReturnType<typeof createTestDb>>

const U = {
  dona: '00000000-0000-0000-0000-00000000000a',
  gerente: '00000000-0000-0000-0000-00000000000b',
  atendente: '00000000-0000-0000-0000-00000000000c',
  estranho: '00000000-0000-0000-0000-00000000000d',
  donaB: '00000000-0000-0000-0000-00000000000e',
}

async function membro(t: Db, rid: string, userId: string, role: string) {
  await t.db.query(`insert into auth.users (id) values ($1) on conflict do nothing`, [userId])
  await t.db.query(`insert into members (restaurant_id, user_id, role, name, pin_hash) values ($1, $2, $3, $3, 'hash')`, [rid, userId, role])
}

async function conta(t: Db, rid: string, name: string) {
  const { rows } = await t.db.query<{ id: string }>(
    `select id from fin_accounts where restaurant_id = $1 and name = $2 and level = 'folha'`, [rid, name])
  expect(rows, name).toHaveLength(1)
  return rows[0].id
}

describe('consultas dos painéis', () => {
  let t: Db
  let a: string
  let carnes: string
  let aluguel: string
  let fiado: string
  let consumo: string
  let ids: Record<string, string> = {}

  const lancar = (kind: string, cents: number, account: string, competence: string, paid: string | null, opts: { due?: string; status?: string; partner?: string } = {}) =>
    t.db.query(
      `insert into fin_entries (restaurant_id, kind, amount_cents, description, account_id, partner_id, competence_on, due_on, paid_on, status)
       values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
      [a, kind, cents, `d${cents}`, account, opts.partner ?? null, competence, opts.due ?? null, paid, opts.status ?? 'confirmado'])

  const q = async <T = Record<string, unknown>>(sql: string) => (await t.db.query<T>(sql, [a])).rows

  beforeEach(async () => {
    t = await createTestDb()
    a = (await t.db.query<{ id: string }>(`insert into restaurants (name, instance, team_phone) values ('A', 'ia', '1') returning id`)).rows[0].id
    await membro(t, a, U.dona, 'dona')
    await membro(t, a, U.gerente, 'gerente')
    await membro(t, a, U.atendente, 'atendente')
    carnes = await conta(t, a, 'Carnes e frango')
    aluguel = await conta(t, a, 'Aluguel')
    fiado = await conta(t, a, 'Recebimento de fiado')
    consumo = await conta(t, a, 'Consumo dos sócios')
    const socio = (await t.db.query<{ id: string }>(`insert into fin_partners (restaurant_id, name) values ($1, 'Sócia') returning id`, [a])).rows[0].id
    await t.db.query(`update fin_settings set opening_balance_cents = 10000, opening_balance_on = '2026-07-01' where restaurant_id = $1`, [a])
    await t.db.query(`insert into fin_sales_daily (restaurant_id, day, payment_method, channel, amount_cents, orders) values ($1, '2026-07-03', 'pix', 'salao', 1000, 4), ($1, '2026-07-03', 'fiado', 'salao', 500, 2)`, [a])
    await lancar('saida', 300, carnes, '2026-07-02', '2026-07-05')
    await lancar('saida', 200, aluguel, '2026-07-01', null, { due: '2026-08-10' })
    await lancar('entrada', 50, fiado, '2026-07-20', '2026-07-20')
    await lancar('saida', 80, consumo, '2026-07-15', '2026-07-15', { partner: socio })
    await lancar('saida', 999, carnes, '2026-07-04', '2026-07-04', { status: 'a_conferir' })
    ids = { socio }
  })

  const iso = (d: Date | string) => (d instanceof Date ? d.toLocaleDateString('sv') : String(d).slice(0, 10))

  const totals = (rows: { month: string | Date; account_id: string; cents: string | number }[]) =>
    Object.fromEntries(rows.map(r => [r.account_id, Number(r.cents)]))

  it('dona vê totais, caixa, saldo, contas a pagar e sócios', async () => {
    await t.as(U.dona)
    const tot = totals(await q(`select * from fin_month_totals($1, '2026-07-01', '2026-07-31')`))
    expect(tot).toEqual({ [carnes]: 300, [aluguel]: 200, [fiado]: 50, [consumo]: 80 })

    const sales = await q<{ day: string | Date; payment_method: string; cents: string | number; orders: number }>(`select * from fin_sales_days($1, '2026-07-01', '2026-07-31') order by payment_method`)
    expect(sales.map(s => [s.payment_method, Number(s.cents), s.orders])).toEqual([['fiado', 500, 2], ['pix', 1000, 4]])

    const days = await q<{ day: Date | string; in_cents: string | number; out_cents: string | number }>(`select * from fin_cash_days($1, '2026-07-01', '2026-07-31') order by day`)
    expect(days.map(d => [iso(d.day), Number(d.in_cents), Number(d.out_cents)])).toEqual([
      ['2026-07-03', 1000, 0], ['2026-07-05', 0, 300], ['2026-07-20', 50, 0],
    ])

    expect(Number((await q<{ s: string }>(`select fin_cash_balance($1, '2026-07-31') as s`))[0].s)).toBe(10750)

    const pay = await q<{ cents: string | number; due_on: Date | string; account_id: string }>(`select * from fin_open_payables($1)`)
    expect(pay).toHaveLength(1)
    expect(Number(pay[0].cents)).toBe(200)
    expect(iso(pay[0].due_on)).toBe('2026-08-10')
    expect(pay[0].account_id).toBe(aluguel)

    const moves = await q<{ partner_id: string; partner_kind: string; cents: string | number }>(`select * from fin_partner_moves($1, '2026-07-01', '2026-07-31')`)
    expect(moves.map(m => [m.partner_id, m.partner_kind, Number(m.cents)])).toEqual([[ids.socio, 'consumo_socio', 80]])

    expect(await q(`select * from fin_access($1)`)).toEqual([{ ver: true, admin: true, socios: true }])
  })

  it('gerente liberada não vê sócios', async () => {
    await t.db.query(`update fin_settings set gerente_liberada = true where restaurant_id = $1`, [a])
    await t.as(U.gerente)
    const tot = totals(await q(`select * from fin_month_totals($1, '2026-07-01', '2026-07-31')`))
    expect(tot).toEqual({ [carnes]: 300, [aluguel]: 200, [fiado]: 50 })
    expect(await q(`select * from fin_access($1)`)).toEqual([{ ver: true, admin: false, socios: false }])
    await expect(q(`select * from fin_partner_moves($1, '2026-07-01', '2026-07-31')`)).rejects.toMatchObject({ code: '42501' })
  })

  it('gerente não liberada e atendente são barrados', async () => {
    for (const u of [U.gerente, U.atendente, U.estranho]) {
      await t.as(u)
      for (const sql of [
        `select * from fin_month_totals($1, '2026-07-01', '2026-07-31')`,
        `select * from fin_sales_days($1, '2026-07-01', '2026-07-31')`,
        `select * from fin_cash_days($1, '2026-07-01', '2026-07-31')`,
        `select fin_cash_balance($1, '2026-07-31')`,
        `select * from fin_open_payables($1)`,
        `select * from fin_partner_moves($1, '2026-07-01', '2026-07-31')`,
      ]) {
        await expect(q(sql), sql).rejects.toMatchObject({ code: '42501' })
      }
      expect(await q(`select * from fin_access($1)`)).toEqual([{ ver: false, admin: false, socios: false }])
    }
  })

  const proLabore = async () => {
    const pro = await conta(t, a, 'Pró-labore')
    await lancar('saida', 700, pro, '2026-07-10', '2026-07-10', { partner: ids.socio })
    await lancar('saida', 400, pro, '2026-07-10', null, { due: '2026-08-05', partner: ids.socio })
    return pro
  }

  it('pró-labore: dona vê no caixa e nas contas a pagar', async () => {
    await proLabore()
    await t.as(U.dona)
    const days = await q<{ out_cents: string | number }>(`select * from fin_cash_days($1, '2026-07-10', '2026-07-10')`)
    expect(days.map(d => Number(d.out_cents))).toEqual([700])
    expect(Number((await q<{ s: string }>(`select fin_cash_balance($1, '2026-07-31') as s`))[0].s)).toBe(10050)
    const pay = await q<{ cents: string | number }>(`select * from fin_open_payables($1)`)
    expect(pay.map(p => Number(p.cents))).toEqual([400, 200])
  })

  it('pró-labore: gerente liberada não vê no caixa nem nas contas a pagar', async () => {
    await proLabore()
    await t.db.query(`update fin_settings set gerente_liberada = true where restaurant_id = $1`, [a])
    await t.as(U.gerente)
    expect(await q(`select * from fin_cash_days($1, '2026-07-10', '2026-07-10')`)).toEqual([])
    expect(Number((await q<{ s: string }>(`select fin_cash_balance($1, '2026-07-31') as s`))[0].s)).toBe(10750)
    const pay = await q<{ cents: string | number }>(`select * from fin_open_payables($1)`)
    expect(pay.map(p => Number(p.cents))).toEqual([200])
  })

  it('outro restaurante não aparece, e a dona dele não lê este', async () => {
    const b = (await t.db.query<{ id: string }>(`insert into restaurants (name, instance, team_phone) values ('B', 'ib', '2') returning id`)).rows[0].id
    await membro(t, b, U.donaB, 'dona')
    const carnesB = await conta(t, b, 'Carnes e frango')
    await t.db.query(`insert into fin_sales_daily (restaurant_id, day, payment_method, channel, amount_cents, orders) values ($1, '2026-07-03', 'pix', 'salao', 7777, 9)`, [b])
    await t.db.query(
      `insert into fin_entries (restaurant_id, kind, amount_cents, description, account_id, competence_on, due_on, paid_on) values
       ($1, 'saida', 5555, 'b', $2, '2026-07-06', null, '2026-07-06'), ($1, 'saida', 4444, 'b', $2, '2026-07-07', '2026-07-30', null)`, [b, carnesB])
    await t.as(U.dona)
    expect(totals(await q(`select * from fin_month_totals($1, '2026-07-01', '2026-07-31')`))).toEqual({ [carnes]: 300, [aluguel]: 200, [fiado]: 50, [consumo]: 80 })
    const sales = await q<{ cents: string | number }>(`select * from fin_sales_days($1, '2026-07-01', '2026-07-31')`)
    expect(sales.map(x => Number(x.cents)).sort()).toEqual([1000, 500])
    const days = await q<{ in_cents: string | number; out_cents: string | number }>(`select * from fin_cash_days($1, '2026-07-01', '2026-07-31')`)
    expect(days.reduce((n, d) => n + Number(d.in_cents) + Number(d.out_cents), 0)).toBe(1350)
    expect(Number((await q<{ s: string }>(`select fin_cash_balance($1, '2026-07-31') as s`))[0].s)).toBe(10750)
    expect((await q(`select * from fin_open_payables($1)`)).length).toBe(1)
    expect((await q(`select * from fin_partner_moves($1, '2026-07-01', '2026-07-31')`)).length).toBe(1)

    await t.as(U.donaB)
    for (const sql of [
      `select * from fin_month_totals($1, '2026-07-01', '2026-07-31')`,
      `select * from fin_sales_days($1, '2026-07-01', '2026-07-31')`,
      `select * from fin_cash_days($1, '2026-07-01', '2026-07-31')`,
      `select fin_cash_balance($1, '2026-07-31')`,
      `select * from fin_open_payables($1)`,
      `select * from fin_partner_moves($1, '2026-07-01', '2026-07-31')`,
    ]) {
      await expect(q(sql), sql).rejects.toMatchObject({ code: '42501' })
    }
    expect(await q(`select * from fin_access($1)`)).toEqual([{ ver: false, admin: false, socios: false }])
  })

  it('anônimo não executa', async () => {
    await t.as(null)
    await expect(q(`select * from fin_open_payables($1)`)).rejects.toThrow()
  })
})
