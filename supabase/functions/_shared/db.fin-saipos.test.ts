import { beforeEach, describe, expect, it } from 'vitest'
import { createTestDb } from './db-test.ts'

type Db = Awaited<ReturnType<typeof createTestDb>>

const U = {
  dona: '00000000-0000-0000-0000-00000000000a',
  gerente: '00000000-0000-0000-0000-00000000000b',
  suporte: '00000000-0000-0000-0000-00000000000c',
  donaB: '00000000-0000-0000-0000-00000000000d',
}

async function membro(t: Db, rid: string, userId: string, role: string) {
  await t.db.query(`insert into auth.users (id) values ($1) on conflict do nothing`, [userId])
  await t.db.query(`insert into members (restaurant_id, user_id, role, name, pin_hash) values ($1, $2, $3, $3, 'hash')`, [rid, userId, role])
}

const priv = { code: '42501' }
const erro = (codigo: string) => ({ code: 'P0001', message: codigo })

type Dia = { dia: string; channel: string; total_cents: number; taxa_cents: number; pedidos: number }

const periodo = (inicio: string, fim: string, dias: Dia[], arquivo = 'vendas-periodo.xlsx') =>
  ({ arquivo, inicio, fim, linhas_lidas: dias.length + 2, dias })

const dia = (d: string, taxa = 0, extra: Partial<Dia> = {}): Dia =>
  ({ dia: d, channel: 'salao', total_cents: 10000, taxa_cents: taxa, pedidos: 1, ...extra })

const DESCRICAO = 'Taxa de serviço — Saipos'

describe('Saipos (banco)', () => {
  let t: Db
  let a: string
  let b: string

  beforeEach(async () => {
    t = await createTestDb()
    a = (await t.db.query<{ id: string }>(`insert into restaurants (name, instance, team_phone) values ('A', 'ia', '1') returning id`)).rows[0].id
    b = (await t.db.query<{ id: string }>(`insert into restaurants (name, instance, team_phone) values ('B', 'ib', '2') returning id`)).rows[0].id
    await membro(t, a, U.dona, 'dona')
    await membro(t, a, U.gerente, 'gerente')
    await membro(t, a, U.suporte, 'suporte')
    await membro(t, b, U.donaB, 'dona')
    await t.db.query(`update fin_settings set gerente_liberada = true where restaurant_id = $1`, [a])
  })

  // Lê como superusuário (sem RLS) e volta para a dona.
  async function semRls<T>(fn: () => Promise<T>): Promise<T> {
    await t.db.exec('reset role')
    try {
      return await fn()
    } finally {
      await t.as(U.dona)
    }
  }
  const contar = (tabela: string) => semRls(async () =>
    Number((await t.db.query<{ n: string }>(`select count(*) as n from ${tabela}`)).rows[0].n))
  const importar = (p: unknown, rid = a) =>
    t.db.query<{ r: { import_id: string; dias: number; taxa: { mes: string; cents: number }[] } }>(
      `select fin_saipos_periodo($1, $2::jsonb) as r`, [rid, JSON.stringify(p)])
  const pedidos = () => semRls(async () => (await t.db.query<{ day: string; channel: string; total_cents: number; taxa_cents: number; pedidos: number }>(
    `select to_char(day, 'YYYY-MM-DD') as day, channel, total_cents::int, taxa_cents::int, pedidos
     from fin_saipos_pedidos where restaurant_id = $1 order by day, channel`, [a])).rows)
  const taxas = () => semRls(async () => (await t.db.query<{
    id: string; kind: string; amount_cents: number; conta: string; competence_on: string; due_on: string
    paid_on: string | null; description: string; origin: string; status: string; import_id: string | null
  }>(
    `select e.id, e.kind, e.amount_cents::int, c.name as conta, to_char(e.competence_on, 'YYYY-MM-DD') as competence_on,
       to_char(e.due_on, 'YYYY-MM-DD') as due_on, to_char(e.paid_on, 'YYYY-MM-DD') as paid_on, e.description, e.origin,
       e.status, e.import_id
     from fin_entries e join fin_accounts c on c.id = e.account_id
     where e.restaurant_id = $1 order by e.competence_on`, [a])).rows)

  describe('fin_norm_nome', () => {
    it('tira acento, baixa a caixa e junta espaços', async () => {
      const r = await t.db.query<{ n: string }>(`select fin_norm_nome($1) as n`, ['  Filé  À   PARMEGIANA\tcom Purê  ÇÃO '])
      expect(r.rows[0].n).toBe('file a parmegiana com pure cao')
    })
  })

  describe('fin_saipos_periodo', () => {
    beforeEach(async () => {
      await t.as(U.dona)
    })

    it('periodo grava pedidos por dia e origem', async () => {
      const r = await importar(periodo('2026-12-03', '2026-12-03',
        [{ dia: '2026-12-03', channel: 'salao', total_cents: 164340, taxa_cents: 14940, pedidos: 5 }]))
      expect(await pedidos()).toEqual([{ day: '2026-12-03', channel: 'salao', total_cents: 164340, taxa_cents: 14940, pedidos: 5 }])
      const imp = await semRls(async () => (await t.db.query<{ id: string; kind: string; file_name: string; period_start: string; period_end: string; rows_read: number; rows_written: number }>(
        `select id, kind, file_name, to_char(period_start, 'YYYY-MM-DD') as period_start, to_char(period_end, 'YYYY-MM-DD') as period_end,
           rows_read, rows_written from fin_imports`)).rows)
      expect(imp).toHaveLength(1)
      expect(imp[0]).toMatchObject({ kind: 'saipos_periodo', file_name: 'vendas-periodo.xlsx', period_start: '2026-12-03', period_end: '2026-12-03', rows_read: 3, rows_written: 1 })
      expect(r.rows[0].r).toEqual({ import_id: imp[0].id, dias: 1, taxa: [{ mes: '2026-12-01', cents: 14940 }] })
      const ped = await semRls(async () => (await t.db.query<{ import_id: string }>(`select import_id from fin_saipos_pedidos`)).rows)
      expect(ped[0].import_id).toBe(imp[0].id)
    })

    it('suporte também importa', async () => {
      await t.as(U.suporte)
      await importar(periodo('2026-12-03', '2026-12-03', [dia('2026-12-03', 10)]))
      expect(await contar('fin_saipos_pedidos')).toBe(1)
    })

    it('periodo substitui só os dias do período', async () => {
      await importar(periodo('2026-12-02', '2026-12-04', [
        dia('2026-12-02', 10, { total_cents: 200 }),
        dia('2026-12-03', 10, { total_cents: 300 }),
        dia('2026-12-04', 10, { total_cents: 400 }),
      ]))
      // Período 03..04 sem pedidos no dia 04: o dia 04 sai; o dia 02, fora do período, fica.
      await importar(periodo('2026-12-03', '2026-12-04', [
        dia('2026-12-03', 20, { total_cents: 333 }),
        dia('2026-12-03', 5, { channel: 'delivery', total_cents: 50 }),
      ]))
      const ps = await pedidos()
      expect(ps.map((p) => [p.day, p.channel, p.total_cents])).toEqual([
        ['2026-12-02', 'salao', 200],
        ['2026-12-03', 'delivery', 50],
        ['2026-12-03', 'salao', 333],
      ])
    })

    it('taxa vira conta a pagar do mês em Serviço 10%', async () => {
      const r = await importar(periodo('2026-12-02', '2026-12-04', [
        dia('2026-12-02', 1000),
        dia('2026-12-03', 2000),
        dia('2026-12-03', 500, { channel: 'delivery' }),
      ]))
      const ts = await taxas()
      expect(ts).toHaveLength(1)
      expect(ts[0]).toMatchObject({
        kind: 'saida', amount_cents: 3500, conta: 'Serviço 10%', competence_on: '2026-12-31', due_on: '2027-01-05',
        paid_on: null, description: DESCRICAO, origin: 'importacao', status: 'confirmado', import_id: r.rows[0].r.import_id,
      })
    })

    it('taxa do mês em duas importações parciais', async () => {
      await importar(periodo('2026-12-01', '2026-12-10', [dia('2026-12-05', 100)]))
      await importar(periodo('2026-12-11', '2026-12-20', [dia('2026-12-15', 50)]))
      const ts = await taxas()
      expect(ts).toHaveLength(1)
      expect(ts[0].amount_cents).toBe(150)
    })

    it('taxa já paga só muda o valor', async () => {
      await importar(periodo('2026-12-01', '2026-12-10', [dia('2026-12-05', 100)]))
      const [antes] = await taxas()
      await semRls(() => t.db.query(`update fin_entries set paid_on = '2027-01-04' where id = $1`, [antes.id]))
      const r = await importar(periodo('2026-12-01', '2026-12-10', [dia('2026-12-05', 180)]))
      const ts = await taxas()
      expect(ts).toHaveLength(1)
      expect(ts[0]).toMatchObject({ id: antes.id, amount_cents: 180, paid_on: '2027-01-04', import_id: r.rows[0].r.import_id })
    })

    it('taxa não paga volta às datas do mês', async () => {
      await importar(periodo('2026-12-01', '2026-12-10', [dia('2026-12-05', 100)]))
      const [antes] = await taxas()
      await semRls(() => t.db.query(`update fin_entries set competence_on = '2026-12-20', due_on = '2027-01-20' where id = $1`, [antes.id]))
      await importar(periodo('2026-12-01', '2026-12-10', [dia('2026-12-05', 120)]))
      const ts = await taxas()
      expect(ts).toHaveLength(1)
      expect(ts[0]).toMatchObject({ id: antes.id, amount_cents: 120, competence_on: '2026-12-31', due_on: '2027-01-05' })
    })

    it('taxa zero apaga o lançamento', async () => {
      await importar(periodo('2026-12-01', '2026-12-10', [dia('2026-12-05', 100)]))
      expect(await taxas()).toHaveLength(1)
      const r = await importar(periodo('2026-12-01', '2026-12-10', [dia('2026-12-05', 0)]))
      expect(await taxas()).toHaveLength(0)
      expect(r.rows[0].r.taxa).toEqual([{ mes: '2026-12-01', cents: 0 }])
    })

    it('taxa zero não apaga lançamento já pago', async () => {
      const r1 = await importar(periodo('2026-12-01', '2026-12-10', [dia('2026-12-05', 100)]))
      const [antes] = await taxas()
      await semRls(() => t.db.query(`update fin_entries set paid_on = '2027-01-04' where id = $1`, [antes.id]))
      await importar(periodo('2026-12-01', '2026-12-10', [dia('2026-12-05', 0)]))
      const ts = await taxas()
      expect(ts).toHaveLength(1)
      expect(ts[0]).toMatchObject({ id: antes.id, amount_cents: 100, paid_on: '2027-01-04', import_id: r1.rows[0].r.import_id })
    })

    it('outros lançamentos de Serviço 10% não são tocados', async () => {
      const conta = await semRls(async () => (await t.db.query<{ id: string }>(
        `select id from fin_accounts where restaurant_id = $1 and level = 'folha' and name = 'Serviço 10%'`, [a])).rows[0].id)
      await semRls(() => t.db.query(
        `insert into fin_entries (restaurant_id, kind, amount_cents, description, account_id, competence_on, origin)
         values ($1, 'saida', 777, 'Serviço manual', $2, '2026-12-10', 'manual')`, [a, conta]))
      await importar(periodo('2026-12-01', '2026-12-10', [dia('2026-12-05', 100)]))
      await importar(periodo('2026-12-01', '2026-12-10', [dia('2026-12-05', 0)]))
      const ts = await taxas()
      expect(ts.map((x) => [x.description, x.amount_cents])).toEqual([['Serviço manual', 777]])
    })

    it('período em dois meses refaz as duas taxas', async () => {
      const r = await importar(periodo('2026-11-30', '2026-12-01', [dia('2026-11-30', 300), dia('2026-12-01', 200)]))
      const ts = await taxas()
      expect(ts.map((x) => [x.competence_on, x.due_on, x.amount_cents])).toEqual([
        ['2026-11-30', '2026-12-05', 300],
        ['2026-12-31', '2027-01-05', 200],
      ])
      expect(r.rows[0].r.taxa).toEqual([{ mes: '2026-11-01', cents: 300 }, { mes: '2026-12-01', cents: 200 }])
    })

    it('sem a folha Serviço 10% dá conta_servico_ausente e nada é gravado', async () => {
      await semRls(() => t.db.query(`update fin_accounts set name = 'Outra' where restaurant_id = $1 and name = 'Serviço 10%'`, [a]))
      await expect(importar(periodo('2026-12-03', '2026-12-03', [dia('2026-12-03', 10)]))).rejects.toMatchObject(erro('conta_servico_ausente'))
      expect(await contar('fin_saipos_pedidos')).toBe(0)
      expect(await contar('fin_imports')).toBe(0)
    })

    it('mes fechado recusa', async () => {
      await semRls(() => t.db.query(`insert into fin_months (restaurant_id, month, closed_at) values ($1, '2026-12-01', now())`, [a]))
      const err = await importar(periodo('2026-11-30', '2026-12-01', [dia('2026-11-30', 300), dia('2026-12-01', 200)]))
        .then(() => null, (e: unknown) => e as { code: string; message: string; detail: string })
      expect(err).toMatchObject(erro('mes_fechado'))
      expect(JSON.parse(err!.detail)).toEqual({ meses: ['2026-12-01'] })
      expect(await contar('fin_saipos_pedidos')).toBe(0)
      expect(await contar('fin_imports')).toBe(0)
      expect(await contar('fin_entries')).toBe(0)
    })

    it('gerente e restaurante alheio recusados', async () => {
      await t.as(U.gerente)
      await expect(importar(periodo('2026-12-03', '2026-12-03', [dia('2026-12-03', 10)]))).rejects.toMatchObject(priv)
      await t.as(U.donaB)
      await expect(importar(periodo('2026-12-03', '2026-12-03', [dia('2026-12-03', 10)]))).rejects.toMatchObject(priv)
      await t.as(U.dona)
      expect(await contar('fin_saipos_pedidos')).toBe(0)
      expect(await contar('fin_imports')).toBe(0)
    })

    it('payload inválido', async () => {
      const casos: unknown[] = [
        periodo('2026-12-03', '2026-12-03', [dia('2026-12-03', 10, { channel: 'xx' })]),
        periodo('2026-12-03', '2026-12-04', [dia('2026-12-05', 10)]),
        periodo('2026-12-03', '2026-12-03', [dia('2026-12-03', 10), dia('2026-12-03', 20)]),
        periodo('2026-12-03', '2026-12-03', [dia('2026-12-03', 10, { total_cents: -1 })]),
        periodo('2026-12-03', '2026-12-03', [dia('2026-12-03', -1)]),
        periodo('2026-12-03', '2026-12-03', [dia('2026-12-03', 10, { pedidos: 1.5 })]),
        periodo('2026-12-03', '2026-12-03', [dia('2026-12-03', 10, { total_cents: '10' as unknown as number })]),
        periodo('2026-12-03', '2026-12-03', [dia('2026-13-03', 10)]),
        periodo('2026-12-04', '2026-12-03', []),
        periodo('2026-12-03', '2026-12-03', [dia('2026-12-03', 10)], ''),
        { ...periodo('2026-12-03', '2026-12-03', [dia('2026-12-03', 10)]), dias: 'x' },
        { ...periodo('2026-12-03', '2026-12-03', [dia('2026-12-03', 10)]), inicio: null },
        { ...periodo('2026-12-03', '2026-12-03', [dia('2026-12-03', 10)]), linhas_lidas: -1 },
      ]
      for (const p of casos) {
        await expect(importar(p), JSON.stringify(p)).rejects.toMatchObject(erro('formato_invalido'))
      }
      expect(await contar('fin_saipos_pedidos')).toBe(0)
      expect(await contar('fin_imports')).toBe(0)
      expect(await contar('fin_entries')).toBe(0)
    })

    it('sales_days soma pedidos do Saipos', async () => {
      await semRls(() => t.db.query(
        `insert into fin_sales_daily (restaurant_id, day, payment_method, channel, amount_cents, orders) values ($1, '2026-12-03', 'pix', 'salao', 1000, 2)`, [a]))
      await importar(periodo('2026-12-03', '2026-12-04', [
        dia('2026-12-03', 10, { pedidos: 5 }),
        dia('2026-12-04', 10, { channel: 'delivery', pedidos: 3 }),
      ]))
      await t.as(U.gerente)
      const r = await t.db.query<{ day: string; channel: string; cents: string; orders: number }>(
        `select to_char(day, 'YYYY-MM-DD') as day, channel, sum(cents)::text as cents, sum(orders)::int as orders
         from fin_sales_days($1, '2026-12-01', '2026-12-31') group by 1, 2 order by 1, 2`, [a])
      expect(r.rows).toEqual([
        { day: '2026-12-03', channel: 'salao', cents: '1000', orders: 7 },
        { day: '2026-12-04', channel: 'delivery', cents: '0', orders: 3 },
      ])
      const dia03 = await t.db.query<{ payment_method: string; cents: string; orders: number }>(
        `select payment_method, cents::text, orders from fin_sales_days($1, '2026-12-03', '2026-12-03') order by payment_method`, [a])
      expect(dia03.rows).toEqual([
        { payment_method: 'nao_informado', cents: '0', orders: 5 },
        { payment_method: 'pix', cents: '1000', orders: 2 },
      ])
    })

    it('leitura de fin_saipos_pedidos só admin', async () => {
      await importar(periodo('2026-12-03', '2026-12-03', [dia('2026-12-03', 10)]))
      await t.as(U.dona)
      expect((await t.db.query(`select * from fin_saipos_pedidos`)).rows).toHaveLength(1)
      await t.as(U.gerente)
      expect((await t.db.query(`select * from fin_saipos_pedidos`)).rows).toHaveLength(0)
      await t.as(U.donaB)
      expect((await t.db.query(`select * from fin_saipos_pedidos`)).rows).toHaveLength(0)
      await t.as(U.dona)
      await expect(t.db.query(`delete from fin_saipos_pedidos`)).rejects.toMatchObject(priv)
      await expect(t.db.query(
        `insert into fin_saipos_pedidos (restaurant_id, day, channel, total_cents, taxa_cents, pedidos) values ($1, '2026-12-05', 'salao', 1, 0, 1)`, [a]))
        .rejects.toMatchObject(priv)
    })

    it('fin_saipos_refazer_taxa não é chamável pelo app', async () => {
      await expect(t.db.query(`select fin_saipos_refazer_taxa($1, '2026-12-01', null)`, [a])).rejects.toMatchObject(priv)
    })
  })

  describe('fin_saipos_pagamentos', () => {
    type Venda = { dia: string; forma: string; cents: number }
    const pagamentos = (inicio: string, fim: string, vendas: Venda[], arquivo = 'pagamentos.xlsx') =>
      ({ arquivo, inicio, fim, linhas_lidas: vendas.length + 3, vendas })
    const gravar = (p: unknown, substituir = false, rid = a) =>
      t.db.query<{ r: { import_id: string; dias: number; linhas: number } }>(
        `select fin_saipos_pagamentos($1, $2::jsonb, $3) as r`, [rid, JSON.stringify(p), substituir])
    const vendas = () => semRls(async () => (await t.db.query<{
      day: string; payment_method: string; channel: string; cents: number; orders: number | null; import_id: string | null
    }>(
      `select to_char(day, 'YYYY-MM-DD') as day, payment_method, channel, amount_cents::int as cents, orders, import_id
       from fin_sales_daily where restaurant_id = $1 order by day, payment_method, channel`, [a])).rows)
    const digitada = (d: string, forma = 'pix', cents = 500) => semRls(() => t.db.query(
      `insert into fin_sales_daily (restaurant_id, day, payment_method, channel, amount_cents, orders) values ($1, $2, $3, 'salao', $4, 2)`,
      [a, d, forma, cents]))

    beforeEach(async () => {
      await t.as(U.dona)
    })

    it('pagamentos sem pedidos vai tudo para salão', async () => {
      const r = await gravar(pagamentos('2026-12-03', '2026-12-03', [
        { dia: '2026-12-03', forma: 'credito', cents: 141020 },
        { dia: '2026-12-03', forma: 'debito', cents: 23320 },
      ]))
      const imp = await semRls(async () => (await t.db.query<{ id: string; kind: string; file_name: string; period_start: string; period_end: string; rows_read: number; rows_written: number }>(
        `select id, kind, file_name, to_char(period_start, 'YYYY-MM-DD') as period_start, to_char(period_end, 'YYYY-MM-DD') as period_end,
           rows_read, rows_written from fin_imports`)).rows)
      expect(imp).toHaveLength(1)
      expect(imp[0]).toMatchObject({ kind: 'saipos_pagamentos', file_name: 'pagamentos.xlsx', period_start: '2026-12-03', period_end: '2026-12-03', rows_read: 5, rows_written: 2 })
      expect(r.rows[0].r).toEqual({ import_id: imp[0].id, dias: 1, linhas: 2 })
      expect(await vendas()).toEqual([
        { day: '2026-12-03', payment_method: 'credito', channel: 'salao', cents: 141020, orders: null, import_id: imp[0].id },
        { day: '2026-12-03', payment_method: 'debito', channel: 'salao', cents: 23320, orders: null, import_id: imp[0].id },
      ])
    })

    it('reparte por origem na proporção do período, total exato', async () => {
      // Pesos do período 01..04: salão 200 + delivery 100 (dias diferentes); fora do período não conta.
      await importar(periodo('2026-11-30', '2026-12-04', [
        dia('2026-11-30', 0, { channel: 'delivery', total_cents: 99999 }),
        dia('2026-12-02', 0, { total_cents: 200 }),
        dia('2026-12-04', 0, { channel: 'delivery', total_cents: 100 }),
      ]))
      await gravar(pagamentos('2026-12-01', '2026-12-04', [{ dia: '2026-12-03', forma: 'credito', cents: 1000 }]))
      expect((await vendas()).map((v) => [v.day, v.payment_method, v.channel, v.cents])).toEqual([
        ['2026-12-03', 'credito', 'delivery', 333],
        ['2026-12-03', 'credito', 'salao', 667],
      ])

      const formas: Venda[] = [
        { dia: '2026-12-01', forma: 'dinheiro', cents: 1 },
        { dia: '2026-12-01', forma: 'pix', cents: 2 },
        { dia: '2026-12-01', forma: 'fiado', cents: 0 },
        { dia: '2026-12-02', forma: 'credito', cents: 12345 },
        { dia: '2026-12-02', forma: 'externa', cents: 7 },
      ]
      const r = await gravar(pagamentos('2026-12-01', '2026-12-04', formas))
      const vs = await vendas()
      for (const f of formas) {
        const soma = vs.filter((v) => v.day === f.dia && v.payment_method === f.forma).reduce((s, v) => s + v.cents, 0)
        expect(soma, `${f.dia} ${f.forma}`).toBe(f.cents)
      }
      // 1 centavo: só o resto, que vai ao salão (200 > 100). 2 centavos: salão 1 de base; o resto vai ao delivery (200 > 100).
      expect(vs.map((v) => [v.day, v.payment_method, v.channel, v.cents])).toEqual([
        ['2026-12-01', 'dinheiro', 'salao', 1],
        ['2026-12-01', 'pix', 'delivery', 1],
        ['2026-12-01', 'pix', 'salao', 1],
        ['2026-12-02', 'credito', 'delivery', 4115],
        ['2026-12-02', 'credito', 'salao', 8230],
        ['2026-12-02', 'externa', 'delivery', 2],
        ['2026-12-02', 'externa', 'salao', 5],
      ])
      expect(vs.every((v) => v.cents > 0)).toBe(true)
      expect(r.rows[0].r).toMatchObject({ dias: 2, linhas: 7 })
    })

    it('empate no resto vai para a origem em ordem alfabética', async () => {
      await importar(periodo('2026-12-01', '2026-12-01', [
        dia('2026-12-01', 0, { total_cents: 100 }),
        dia('2026-12-01', 0, { channel: 'delivery', total_cents: 100 }),
      ]))
      await gravar(pagamentos('2026-12-01', '2026-12-01', [{ dia: '2026-12-01', forma: 'pix', cents: 3 }]))
      expect((await vendas()).map((v) => [v.channel, v.cents])).toEqual([['delivery', 2], ['salao', 1]])
    })

    it('reimportar pagamentos não duplica', async () => {
      await importar(periodo('2026-12-01', '2026-12-04', [
        dia('2026-12-02', 0, { total_cents: 200 }),
        dia('2026-12-02', 0, { channel: 'delivery', total_cents: 100 }),
      ]))
      const p = pagamentos('2026-12-01', '2026-12-04', [
        { dia: '2026-12-02', forma: 'credito', cents: 1000 },
        { dia: '2026-12-03', forma: 'pix', cents: 501 },
      ])
      await gravar(p)
      const antes = (await vendas()).map((v) => [v.day, v.payment_method, v.channel, v.cents])
      await gravar(p)
      const depois = (await vendas()).map((v) => [v.day, v.payment_method, v.channel, v.cents])
      expect(depois).toEqual(antes)
      expect(await contar('fin_sales_daily')).toBe(4)
      expect(await contar('fin_imports')).toBe(3)
    })

    it('dia sem vendas no período apaga o antigo', async () => {
      await gravar(pagamentos('2026-12-04', '2026-12-06', [
        { dia: '2026-12-04', forma: 'pix', cents: 100 },
        { dia: '2026-12-05', forma: 'pix', cents: 200 },
      ]))
      await gravar(pagamentos('2026-12-07', '2026-12-07', [{ dia: '2026-12-07', forma: 'pix', cents: 300 }]))
      await gravar(pagamentos('2026-12-04', '2026-12-06', [{ dia: '2026-12-04', forma: 'debito', cents: 150 }]))
      expect((await vendas()).map((v) => [v.day, v.payment_method, v.cents])).toEqual([
        ['2026-12-04', 'debito', 150],
        ['2026-12-07', 'pix', 300],
      ])
    })

    it('digitadas bloqueiam sem a caixa', async () => {
      await digitada('2026-12-03')
      await digitada('2026-12-08')
      const p = pagamentos('2026-12-02', '2026-12-04', [{ dia: '2026-12-02', forma: 'pix', cents: 900 }])
      const err = await gravar(p).then(() => null, (e: unknown) => e as { code: string; message: string; detail: string })
      expect(err).toMatchObject(erro('vendas_digitadas'))
      expect(JSON.parse(err!.detail)).toEqual({ dias: ['2026-12-03'] })
      expect((await vendas()).map((v) => [v.day, v.cents, v.import_id])).toEqual([['2026-12-03', 500, null], ['2026-12-08', 500, null]])
      expect(await contar('fin_imports')).toBe(0)

      await gravar(p, true)
      expect((await vendas()).map((v) => [v.day, v.payment_method, v.cents, v.import_id === null])).toEqual([
        ['2026-12-02', 'pix', 900, false],
        ['2026-12-08', 'pix', 500, true],
      ])
    })

    it('nao_informado do período é substituído', async () => {
      const antiga = await semRls(async () => (await t.db.query<{ id: string }>(
        `insert into fin_imports (restaurant_id, kind, file_name, period_start, period_end, rows_read, rows_written)
         values ($1, 'vendas', 'antiga.xlsx', '2026-12-01', '2026-12-31', 1, 1) returning id`, [a])).rows[0].id)
      await semRls(() => t.db.query(
        `insert into fin_sales_daily (restaurant_id, day, payment_method, channel, amount_cents, import_id)
         values ($1, '2026-12-03', 'nao_informado', 'delivery', 4000, $2)`, [a, antiga]))
      await gravar(pagamentos('2026-12-03', '2026-12-03', [{ dia: '2026-12-03', forma: 'credito', cents: 4100 }]))
      expect((await vendas()).map((v) => [v.day, v.payment_method, v.channel, v.cents])).toEqual([
        ['2026-12-03', 'credito', 'salao', 4100],
      ])
    })

    it('mes fechado recusa', async () => {
      await semRls(() => t.db.query(`insert into fin_months (restaurant_id, month, closed_at) values ($1, '2026-11-01', now())`, [a]))
      const err = await gravar(pagamentos('2026-11-30', '2026-12-01', [{ dia: '2026-12-01', forma: 'pix', cents: 10 }]))
        .then(() => null, (e: unknown) => e as { code: string; message: string; detail: string })
      expect(err).toMatchObject(erro('mes_fechado'))
      expect(JSON.parse(err!.detail)).toEqual({ meses: ['2026-11-01'] })
      expect(await contar('fin_sales_daily')).toBe(0)
      expect(await contar('fin_imports')).toBe(0)
    })

    it('gerente recusado', async () => {
      await t.as(U.gerente)
      await expect(gravar(pagamentos('2026-12-03', '2026-12-03', [{ dia: '2026-12-03', forma: 'pix', cents: 10 }]))).rejects.toMatchObject(priv)
      await t.as(U.dona)
      expect(await contar('fin_sales_daily')).toBe(0)
      expect(await contar('fin_imports')).toBe(0)
    })

    it('restaurante alheio recusado', async () => {
      await t.as(U.donaB)
      await expect(gravar(pagamentos('2026-12-03', '2026-12-03', [{ dia: '2026-12-03', forma: 'pix', cents: 10 }]))).rejects.toMatchObject(priv)
      await t.as(U.dona)
      expect(await contar('fin_sales_daily')).toBe(0)
      expect(await contar('fin_imports')).toBe(0)
    })

    it('payload inválido', async () => {
      const v = (extra: Partial<Venda> = {}): Venda => ({ dia: '2026-12-03', forma: 'pix', cents: 10, ...extra })
      const casos: unknown[] = [
        pagamentos('2026-12-03', '2026-12-03', [v({ forma: 'nao_informado' })]),
        pagamentos('2026-12-03', '2026-12-03', [v({ forma: 'Pix' })]),
        pagamentos('2026-12-03', '2026-12-03', [v({ cents: -1 })]),
        pagamentos('2026-12-03', '2026-12-03', [v({ cents: 1.5 })]),
        pagamentos('2026-12-03', '2026-12-03', [v({ cents: '10' as unknown as number })]),
        pagamentos('2026-12-03', '2026-12-03', [v(), v({ cents: 20 })]),
        pagamentos('2026-12-03', '2026-12-03', [v({ dia: '2026-12-04' })]),
        pagamentos('2026-12-03', '2026-12-03', [v({ dia: '2026-02-30' })]),
        pagamentos('2026-12-04', '2026-12-03', []),
        pagamentos('2026-12-03', '2026-12-03', [v()], ''),
        { ...pagamentos('2026-12-03', '2026-12-03', [v()]), vendas: 'x' },
        { ...pagamentos('2026-12-03', '2026-12-03', [v()]), fim: null },
        { ...pagamentos('2026-12-03', '2026-12-03', [v()]), linhas_lidas: -1 },
      ]
      for (const p of casos) {
        await expect(gravar(p), JSON.stringify(p)).rejects.toMatchObject(erro('formato_invalido'))
      }
      expect(await contar('fin_sales_daily')).toBe(0)
      expect(await contar('fin_imports')).toBe(0)
    })
  })

  describe('fin_saipos_itens', () => {
    type Item = { nome: string; quantidade: number; cents: number; prato_id: string | null; criar: boolean }
    const itensP = (inicio: string, fim: string, itens: Item[], arquivo = 'itens.xlsx') =>
      ({ arquivo, inicio, fim, linhas_lidas: itens.length + 4, itens })
    const gravarItens = (p: unknown, rid = a) =>
      t.db.query<{ r: { import_id: string; pratos: number; criados: number } }>(
        `select fin_saipos_itens($1, $2::jsonb) as r`, [rid, JSON.stringify(p)])
    const prato = (nome: string, rid = a, active = true) => semRls(async () => (await t.db.query<{ id: string }>(
      `insert into menu_items (restaurant_id, name, category, active) values ($1, $2, 'Pratos', $3) returning id`, [rid, nome, active])).rows[0].id)
    const usar = (nome: string, prato_id: string, quantidade = 1, cents = 1000): Item => ({ nome, quantidade, cents, prato_id, criar: false })
    const vendasMenu = () => semRls(async () => (await t.db.query<{
      item: string; inicio: string; fim: string; quantity: number; cents: number; kind: string | null
    }>(
      `select m.name as item, to_char(s.period_start, 'YYYY-MM-DD') as inicio, to_char(s.period_end, 'YYYY-MM-DD') as fim,
         s.quantity, s.amount_cents::int as cents, i.kind
       from menu_sales s join menu_items m on m.id = s.item_id left join fin_imports i on i.id = s.import_id
       where s.restaurant_id = $1 order by s.period_start, m.name`, [a])).rows)
    const apelidos = () => semRls(async () => (await t.db.query<{ name_norm: string; item_id: string }>(
      `select name_norm, item_id from menu_aliases where restaurant_id = $1 order by name_norm`, [a])).rows)
    const previa = (p: unknown, rid = a) =>
      t.db.query<{ r: Record<string, unknown> }>(`select fin_saipos_previa($1, $2::jsonb) as r`, [rid, JSON.stringify(p)])
    const falha = (pr: Promise<unknown>) => pr.then(() => null, (e: unknown) => e as { code: string; message: string; detail: string })

    beforeEach(async () => {
      await t.as(U.dona)
    })

    it('itens gravam menu_sales do período', async () => {
      const lasanha = await prato('Lasagna alla Bolognese')
      const r = await gravarItens(itensP('2026-12-01', '2026-12-31', [usar('Lasagna alla Bolognese ', lasanha, 10, 70000)]))
      expect(await vendasMenu()).toEqual([
        { item: 'Lasagna alla Bolognese', inicio: '2026-12-01', fim: '2026-12-31', quantity: 10, cents: 70000, kind: 'saipos_itens' },
      ])
      const imp = await semRls(async () => (await t.db.query<{ id: string; kind: string; file_name: string; period_start: string; period_end: string; rows_read: number; rows_written: number }>(
        `select id, kind, file_name, to_char(period_start, 'YYYY-MM-DD') as period_start, to_char(period_end, 'YYYY-MM-DD') as period_end,
           rows_read, rows_written from fin_imports`)).rows)
      expect(imp).toEqual([{ id: r.rows[0].r.import_id, kind: 'saipos_itens', file_name: 'itens.xlsx', period_start: '2026-12-01', period_end: '2026-12-31', rows_read: 5, rows_written: 1 }])
      expect(r.rows[0].r).toEqual({ import_id: imp[0].id, pratos: 1, criados: 0 })
      expect(await apelidos()).toEqual([])
    })

    it('criar prato', async () => {
      const r = await gravarItens(itensP('2026-12-01', '2026-12-31', [{ nome: 'Coca cola zero ', quantidade: 12, cents: 10800, prato_id: null, criar: true }]))
      const ms = await semRls(async () => (await t.db.query<{ id: string; name: string; category: string; active: boolean }>(
        `select id, name, category, active from menu_items where restaurant_id = $1`, [a])).rows)
      expect(ms).toMatchObject([{ name: 'Coca cola zero', category: 'Saipos', active: true }])
      const precos = await semRls(async () => (await t.db.query<{ since: string; price_cents: number; cost_cents: number | null }>(
        `select to_char(since, 'YYYY-MM-DD') as since, price_cents::int, cost_cents from menu_item_prices where item_id = $1`, [ms[0].id])).rows)
      expect(precos).toEqual([{ since: '2026-12-01', price_cents: 900, cost_cents: null }])
      expect(await vendasMenu()).toMatchObject([{ item: 'Coca cola zero', quantity: 12, cents: 10800 }])
      expect(r.rows[0].r).toMatchObject({ pratos: 1, criados: 1 })
    })

    it('criar prato com quantidade zero tem preço zero', async () => {
      await gravarItens(itensP('2026-12-01', '2026-12-31', [{ nome: 'Brinde', quantidade: 0, cents: 0, prato_id: null, criar: true }]))
      const precos = await semRls(async () => (await t.db.query<{ price_cents: number }>(`select price_cents::int from menu_item_prices`)).rows)
      expect(precos).toEqual([{ price_cents: 0 }])
    })

    it('nomes diferentes do mesmo prato são somados', async () => {
      const coca = await prato('Coca cola')
      const r = await gravarItens(itensP('2026-12-01', '2026-12-31', [usar('Coca cola', coca, 2, 1000), usar('Coca lata', coca, 3, 1500)]))
      expect(await vendasMenu()).toMatchObject([{ item: 'Coca cola', quantity: 5, cents: 2500 }])
      expect(r.rows[0].r).toMatchObject({ pratos: 1 })
    })

    it('apelido casa nome com acento e espaços', async () => {
      const agua = await prato('Água sem gás')
      const coca = await prato('Coca cola zero')
      await gravarItens(itensP('2026-12-01', '2026-12-31', [usar('Agua  sem GAS', agua), usar('Coca zero', coca)]))
      expect(await apelidos()).toEqual([{ name_norm: 'coca zero', item_id: coca }])
      const r = await previa({ itens: { inicio: '2027-01-01', fim: '2027-01-31', nomes: ['COCA ZERO', 'água SEM gás', 'Pizza'] } })
      expect(r.rows[0].r.pratos).toEqual([
        { nome: 'COCA ZERO', prato_id: coca, prato_nome: 'Coca cola zero' },
        { nome: 'água SEM gás', prato_id: agua, prato_nome: 'Água sem gás' },
        { nome: 'Pizza', prato_id: null, prato_nome: null },
      ])
    })

    it('nome igual ao do prato escolhido apaga apelido antigo para outro prato', async () => {
      const x = await prato('Coca cola zero')
      const y = await prato('Coca Zero')
      await gravarItens(itensP('2026-11-01', '2026-11-30', [usar('Coca zero', x)]))
      expect(await apelidos()).toEqual([{ name_norm: 'coca zero', item_id: x }])
      await gravarItens(itensP('2026-12-01', '2026-12-31', [usar('COCA ZERO', y)]))
      expect(await apelidos()).toEqual([])
      const r = await previa({ itens: { inicio: '2027-01-01', fim: '2027-01-31', nomes: ['Coca zero'] } })
      expect(r.rows[0].r.pratos).toEqual([{ nome: 'Coca zero', prato_id: y, prato_nome: 'Coca Zero' }])
    })

    it('apelido é regravado pela PK', async () => {
      const x = await prato('Coca cola zero')
      const y = await prato('Coca cola')
      await gravarItens(itensP('2026-11-01', '2026-11-30', [usar('Coca zero', x)]))
      await gravarItens(itensP('2026-12-01', '2026-12-31', [usar('Coca zero', y)]))
      expect(await apelidos()).toEqual([{ name_norm: 'coca zero', item_id: y }])
    })

    it('prévia casa por nome só se único entre os ativos', async () => {
      await prato('Pizza')
      await prato('PIZZA ')
      const ativo = await prato('Risoto')
      await prato('risoto', a, false)
      await prato('Pudim', b)
      const r = await previa({ itens: { inicio: '2026-12-01', fim: '2026-12-31', nomes: ['pizza', 'Risoto', 'Pudim'] } })
      expect(r.rows[0].r.pratos).toEqual([
        { nome: 'pizza', prato_id: null, prato_nome: null },
        { nome: 'Risoto', prato_id: ativo, prato_nome: 'Risoto' },
        { nome: 'Pudim', prato_id: null, prato_nome: null },
      ])
    })

    it('reimportar período igual substitui', async () => {
      const lasanha = await prato('Lasanha')
      const risoto = await prato('Risoto')
      await gravarItens(itensP('2026-12-01', '2026-12-31', [usar('Lasanha', lasanha, 10, 70000), usar('Risoto', risoto, 1, 100)]))
      await gravarItens(itensP('2026-12-01', '2026-12-31', [usar('Lasanha', lasanha, 11, 77000)]))
      expect(await vendasMenu()).toMatchObject([{ item: 'Lasanha', inicio: '2026-12-01', fim: '2026-12-31', quantity: 11, cents: 77000 }])
      expect(await contar('menu_sales')).toBe(1)
    })

    it('período contido substitui, cruzado recusa', async () => {
      const lasanha = await prato('Lasanha')
      await gravarItens(itensP('2026-12-01', '2026-12-31', [usar('Lasanha', lasanha, 10, 70000)]))
      const err = await falha(gravarItens(itensP('2026-12-01', '2026-12-15', [usar('Lasanha', lasanha, 5, 35000)])))
      expect(err).toMatchObject(erro('periodo_em_conflito'))
      expect(JSON.parse(err!.detail)).toEqual({ periodos: [{ inicio: '2026-12-01', fim: '2026-12-31' }] })
      expect(await contar('fin_imports')).toBe(1)
      const pv = await previa({ itens: { inicio: '2026-12-01', fim: '2026-12-15', nomes: [] } })
      expect(pv.rows[0].r.conflitos_itens).toEqual([{ inicio: '2026-12-01', fim: '2026-12-31' }])

      await gravarItens(itensP('2026-11-01', '2026-12-31', [usar('Lasanha', lasanha, 20, 140000)]))
      expect(await vendasMenu()).toMatchObject([{ inicio: '2026-11-01', fim: '2026-12-31', quantity: 20 }])
      expect(await contar('menu_sales')).toBe(1)
    })

    it('conflito com histórico', async () => {
      const lasanha = await prato('Lasanha')
      await semRls(async () => {
        const hist = (await t.db.query<{ id: string }>(
          `insert into fin_imports (restaurant_id, kind, file_name, period_start, period_end) values ($1, 'historico', 'hist.xlsx', '2026-12-01', '2026-12-31') returning id`, [a])).rows[0].id
        await t.db.query(
          `insert into menu_sales (restaurant_id, item_id, period_start, period_end, quantity, amount_cents, import_id) values ($1, $2, '2026-12-01', '2026-12-31', 3, 300, $3)`,
          [a, lasanha, hist])
      })
      const err = await falha(gravarItens(itensP('2026-12-01', '2026-12-31', [usar('Lasanha', lasanha)])))
      expect(err).toMatchObject(erro('periodo_em_conflito'))
      expect(JSON.parse(err!.detail)).toEqual({ periodos: [{ inicio: '2026-12-01', fim: '2026-12-31' }] })
      expect(await vendasMenu()).toMatchObject([{ quantity: 3, kind: 'historico' }])
      expect(await contar('fin_imports')).toBe(1)
    })

    it('conflito com venda digitada', async () => {
      const lasanha = await prato('Lasanha')
      await semRls(() => t.db.query(
        `insert into menu_sales (restaurant_id, item_id, period_start, period_end, quantity, amount_cents) values ($1, $2, '2026-12-10', '2026-12-10', 1, 100)`,
        [a, lasanha]))
      const err = await falha(gravarItens(itensP('2026-12-01', '2026-12-31', [usar('Lasanha', lasanha)])))
      expect(JSON.parse(err!.detail)).toEqual({ periodos: [{ inicio: '2026-12-10', fim: '2026-12-10' }] })
    })

    it('outro restaurante não conflita', async () => {
      const pudim = await prato('Pudim', b)
      await semRls(() => t.db.query(
        `insert into menu_sales (restaurant_id, item_id, period_start, period_end, quantity, amount_cents) values ($1, $2, '2026-12-01', '2026-12-31', 1, 100)`,
        [b, pudim]))
      const lasanha = await prato('Lasanha')
      await gravarItens(itensP('2026-12-01', '2026-12-31', [usar('Lasanha', lasanha)]))
      expect(await contar('menu_sales')).toBe(2)
    })

    it('prato de outro restaurante recusado', async () => {
      const pudim = await prato('Pudim', b)
      await expect(gravarItens(itensP('2026-12-01', '2026-12-31', [usar('Pudim', pudim)]))).rejects.toMatchObject(erro('formato_invalido'))
      expect(await contar('menu_sales')).toBe(0)
      expect(await contar('menu_aliases')).toBe(0)
      expect(await contar('fin_imports')).toBe(0)
    })

    it('gerente recusado', async () => {
      const lasanha = await prato('Lasanha')
      await t.as(U.gerente)
      await expect(gravarItens(itensP('2026-12-01', '2026-12-31', [usar('Lasanha', lasanha)]))).rejects.toMatchObject(priv)
      await expect(previa({})).rejects.toMatchObject(priv)
      await t.as(U.donaB)
      await expect(gravarItens(itensP('2026-12-01', '2026-12-31', [usar('Lasanha', lasanha)]))).rejects.toMatchObject(priv)
      await expect(previa({})).rejects.toMatchObject(priv)
      await t.as(U.dona)
      expect(await contar('menu_sales')).toBe(0)
      expect(await contar('fin_imports')).toBe(0)
    })

    it('payload inválido', async () => {
      const lasanha = await prato('Lasanha')
      const ok = usar('Lasanha', lasanha)
      const casos: unknown[] = [
        itensP('2026-12-01', '2026-12-31', [{ ...ok, criar: true }]),
        itensP('2026-12-01', '2026-12-31', [{ nome: 'Lasanha', quantidade: 1, cents: 1000, criar: false } as unknown as Item]),
        itensP('2026-12-01', '2026-12-31', [{ nome: 'Lasanha', quantidade: 1, cents: 1000 } as unknown as Item]),
        itensP('2026-12-01', '2026-12-31', []),
        itensP('2026-12-01', '2026-12-31', [{ ...ok, prato_id: null }]),
        itensP('2026-12-01', '2026-12-31', [{ ...ok, prato_id: 'x' }]),
        itensP('2026-12-01', '2026-12-31', [{ ...ok, prato_id: '00000000-0000-0000-0000-000000000099' }]),
        itensP('2026-12-01', '2026-12-31', [{ ...ok, criar: 'sim' as unknown as boolean }]),
        itensP('2026-12-01', '2026-12-31', [{ ...ok, nome: '  ' }]),
        itensP('2026-12-01', '2026-12-31', [{ ...ok, quantidade: 1.5 }]),
        itensP('2026-12-01', '2026-12-31', [{ ...ok, quantidade: -1 }]),
        itensP('2026-12-01', '2026-12-31', [{ ...ok, cents: -1 }]),
        itensP('2026-12-01', '2026-12-31', [ok, { ...ok, nome: ' LASANHA' }]),
        itensP('2026-12-01', '2026-12-31', ['x' as unknown as Item]),
        itensP('2026-12-31', '2026-12-01', [ok]),
        itensP('2026-12-01', '2026-12-31', [ok], ''),
        { ...itensP('2026-12-01', '2026-12-31', [ok]), itens: 'x' },
        { ...itensP('2026-12-01', '2026-12-31', [ok]), linhas_lidas: null },
      ]
      for (const p of casos) {
        await expect(gravarItens(p), JSON.stringify(p)).rejects.toMatchObject(erro('formato_invalido'))
      }
      expect(await contar('menu_sales')).toBe(0)
      expect(await contar('menu_items')).toBe(1)
      expect(await contar('fin_imports')).toBe(0)
    })

    it('mês fechado não bloqueia itens', async () => {
      await semRls(() => t.db.query(`insert into fin_months (restaurant_id, month, closed_at) values ($1, '2026-12-01', now())`, [a]))
      const lasanha = await prato('Lasanha')
      await gravarItens(itensP('2026-12-01', '2026-12-31', [usar('Lasanha', lasanha)]))
      expect(await contar('menu_sales')).toBe(1)
    })

    it('previa', async () => {
      // Taxa Saipos de dezembro, paga; um lançamento manual de Serviço 10% em dezembro; uma venda digitada no dia 03.
      await semRls(() => t.db.query(`select fin_saipos_periodo($1, $2::jsonb)`,
        [a, JSON.stringify(periodo('2026-12-01', '2026-12-31', [dia('2026-12-05', 1490)]))]))
      await semRls(async () => {
        const conta = (await t.db.query<{ id: string }>(
          `select id from fin_accounts where restaurant_id = $1 and level = 'folha' and name = 'Serviço 10%'`, [a])).rows[0].id
        await t.db.query(`update fin_entries set paid_on = '2027-01-05' where restaurant_id = $1 and description = $2`, [a, DESCRICAO])
        await t.db.query(
          `insert into fin_entries (restaurant_id, kind, amount_cents, description, account_id, competence_on, origin)
           values ($1, 'saida', 5000, 'Serviço manual', $2, '2026-12-10', 'manual')`, [a, conta])
        // Fora dos meses do período: não aparece.
        await t.db.query(
          `insert into fin_entries (restaurant_id, kind, amount_cents, description, account_id, competence_on, origin)
           values ($1, 'saida', 700, 'Serviço manual', $2, '2026-10-10', 'manual')`, [a, conta])
        await t.db.query(
          `insert into fin_sales_daily (restaurant_id, day, payment_method, channel, amount_cents, orders) values ($1, '2026-12-03', 'pix', 'salao', 500, 1)`, [a])
        await t.db.query(`insert into fin_months (restaurant_id, month, closed_at) values ($1, '2026-12-01', now())`, [a])
      })
      const r = await previa({
        pagamentos: { inicio: '2026-12-01', fim: '2026-12-31' },
        periodo: { inicio: '2026-12-01', fim: '2026-12-31' },
        itens: { inicio: '2026-12-01', fim: '2026-12-31', nomes: [] },
      })
      expect(r.rows[0].r).toEqual({
        digitadas: ['2026-12-03'],
        meses_fechados: ['2026-12-01'],
        servico_outros: [{ mes: '2026-12-01', cents: 5000 }],
        taxa_paga: [{ mes: '2026-12-01', cents: 1490 }],
        conflitos_itens: [],
        pratos: [],
      })
    })

    it('prévia vazia e meses fechados de pagamentos e período', async () => {
      expect((await previa({})).rows[0].r).toEqual({
        digitadas: [], meses_fechados: [], servico_outros: [], taxa_paga: [], conflitos_itens: [], pratos: [],
      })
      await semRls(() => t.db.query(
        `insert into fin_months (restaurant_id, month, closed_at) values ($1, '2026-10-01', now()), ($1, '2026-11-01', now()), ($1, '2027-01-01', now())`, [a]))
      const r = await previa({
        pagamentos: { inicio: '2026-10-15', fim: '2026-10-20' },
        periodo: { inicio: '2026-11-30', fim: '2026-12-02' },
        itens: { inicio: '2027-01-01', fim: '2027-01-31', nomes: [] },
      })
      expect(r.rows[0].r.meses_fechados).toEqual(['2026-10-01', '2026-11-01'])
      // Taxa não paga não aparece.
      await semRls(() => t.db.query(`delete from fin_months where restaurant_id = $1`, [a]))
      await semRls(() => t.db.query(`select fin_saipos_periodo($1, $2::jsonb)`,
        [a, JSON.stringify(periodo('2026-12-01', '2026-12-31', [dia('2026-12-05', 1490)]))]))
      expect((await previa({ periodo: { inicio: '2026-12-01', fim: '2026-12-31' } })).rows[0].r).toMatchObject({ servico_outros: [], taxa_paga: [] })
    })

    it('prévia com payload inválido', async () => {
      const casos: unknown[] = [
        'x',
        { pagamentos: { inicio: '2026-12-31', fim: '2026-12-01' } },
        { periodo: { inicio: 'x', fim: '2026-12-01' } },
        { itens: { inicio: '2026-12-01', fim: '2026-12-31' } },
        { itens: { inicio: '2026-12-01', fim: '2026-12-31', nomes: [1] } },
      ]
      for (const p of casos) {
        await expect(previa(p), JSON.stringify(p)).rejects.toMatchObject(erro('formato_invalido'))
      }
    })

    it('helpers internos não são chamáveis pelo app', async () => {
      await expect(t.db.query(`select fin_saipos_conflitos_itens($1, '2026-12-01', '2026-12-31')`, [a])).rejects.toMatchObject(priv)
      await expect(t.db.query(`select fin_saipos_taxa_do_mes($1, '2026-12-01')`, [a])).rejects.toMatchObject(priv)
      await expect(t.db.query(`select fin_saipos_conta_servico($1)`, [a])).rejects.toMatchObject(priv)
    })
  })

  describe('menu_aliases', () => {
    it('só admin lê; ninguém do app grava; apagar o prato apaga o apelido', async () => {
      const prato = (await t.db.query<{ id: string }>(
        `insert into menu_items (restaurant_id, name, category) values ($1, 'Pizza', 'Pizzas') returning id`, [a])).rows[0].id
      await t.db.query(`insert into menu_aliases (restaurant_id, name_norm, item_id) values ($1, 'pizza grande', $2)`, [a, prato])
      await t.as(U.dona)
      expect((await t.db.query(`select * from menu_aliases`)).rows).toHaveLength(1)
      await t.as(U.gerente)
      expect((await t.db.query(`select * from menu_aliases`)).rows).toHaveLength(0)
      await t.as(U.dona)
      await expect(t.db.query(`insert into menu_aliases (restaurant_id, name_norm, item_id) values ($1, 'outra', $2)`, [a, prato])).rejects.toMatchObject(priv)
      await t.db.exec('reset role')
      await expect(t.db.query(`insert into menu_aliases (restaurant_id, name_norm, item_id) values ($1, 'x', $2)`, [b, prato])).rejects.toMatchObject({ code: '23503' })
      await t.db.query(`delete from menu_items where id = $1`, [prato])
      expect((await t.db.query(`select * from menu_aliases`)).rows).toHaveLength(0)
    })
  })
})
