import { beforeEach, describe, expect, it } from 'vitest'
import { createTestDb } from './db-test.ts'

type Db = Awaited<ReturnType<typeof createTestDb>>

const U = {
  dona: '00000000-0000-0000-0000-00000000000a',
  gerente: '00000000-0000-0000-0000-00000000000b',
  atendente: '00000000-0000-0000-0000-00000000000c',
}

async function membro(t: Db, rid: string, userId: string, role: string) {
  await t.db.query(`insert into auth.users (id) values ($1) on conflict do nothing`, [userId])
  await t.db.query(`insert into members (restaurant_id, user_id, role, name, pin_hash) values ($1, $2, $3, $3, 'hash')`, [rid, userId, role])
}

async function conta(t: Db, rid: string, name: string, level = 'folha') {
  await t.db.exec('reset role')
  const { rows } = await t.db.query<{ id: string }>(
    `select id from fin_accounts where restaurant_id = $1 and name = $2 and level = $3`, [rid, name, level])
  expect(rows, `${level} ${name}`).toHaveLength(1)
  return rows[0].id
}

const lancar = (t: Db, rid: string, accountId: string, competence: string, amount = 1000, partnerId: string | null = null) =>
  t.db.query<{ id: string }>(
    `insert into fin_entries (restaurant_id, kind, amount_cents, description, account_id, partner_id, competence_on, paid_on)
     values ($1, 'saida', $2, 'teste', $3, $4, $5, $5) returning id`, [rid, amount, accountId, partnerId, competence])

const venda = (t: Db, rid: string, day: string) =>
  t.db.query(`insert into fin_sales_daily (restaurant_id, day, payment_method, channel, amount_cents) values ($1, $2, 'pix', 'salao', 5000)`, [rid, day])

describe('travas do financeiro', () => {
  let t: Db
  let a: string
  let b: string
  let carnes: string
  let pro: string

  beforeEach(async () => {
    t = await createTestDb()
    a = (await t.db.query<{ id: string }>(`insert into restaurants (name, instance, team_phone) values ('A', 'ia', '1') returning id`)).rows[0].id
    b = (await t.db.query<{ id: string }>(`insert into restaurants (name, instance, team_phone) values ('B', 'ib', '2') returning id`)).rows[0].id
    await membro(t, a, U.dona, 'dona')
    await membro(t, a, U.gerente, 'gerente')
    await membro(t, a, U.atendente, 'atendente')
    carnes = await conta(t, a, 'Carnes e frango')
    pro = await conta(t, a, 'Pró-labore')
  })

  it('mês fechado recusa inserir, editar e excluir', async () => {
    await t.as(U.dona)
    const jul = (await lancar(t, a, carnes, '2026-07-10')).rows[0].id
    const jun = (await lancar(t, a, carnes, '2026-06-10')).rows[0].id
    await venda(t, a, '2026-07-03')
    await t.db.query(`select fin_close_month($1, '2026-07-01')`, [a])

    const fin01 = { code: 'FIN01', message: 'mes_fechado' }
    await expect(lancar(t, a, carnes, '2026-07-15')).rejects.toMatchObject(fin01)
    await expect(t.db.query(`update fin_entries set amount_cents = 5 where id = $1`, [jul])).rejects.toMatchObject(fin01)
    await expect(t.db.query(`update fin_entries set competence_on = '2026-07-20' where id = $1`, [jun])).rejects.toMatchObject(fin01)
    await expect(t.db.query(`update fin_entries set competence_on = '2026-06-20' where id = $1`, [jul])).rejects.toMatchObject(fin01)
    await expect(t.db.query(`delete from fin_entries where id = $1`, [jul])).rejects.toMatchObject(fin01)
    await expect(venda(t, a, '2026-07-04')).rejects.toMatchObject(fin01)
    await expect(t.db.query(`update fin_sales_daily set amount_cents = 1 where day = '2026-07-03'`)).rejects.toMatchObject(fin01)
    await expect(t.db.query(`delete from fin_sales_daily where day = '2026-07-03'`)).rejects.toMatchObject(fin01)
    // Outro mês segue livre.
    await lancar(t, a, carnes, '2026-08-10')

    // Nem a service role passa.
    await t.asService()
    await expect(lancar(t, a, carnes, '2026-07-15')).rejects.toMatchObject(fin01)
    await expect(t.db.query(`update fin_entries set amount_cents = 5 where id = $1`, [jul])).rejects.toMatchObject(fin01)
    await expect(t.db.query(`delete from fin_entries where id = $1`, [jul])).rejects.toMatchObject(fin01)
    await expect(venda(t, a, '2026-07-05')).rejects.toMatchObject(fin01)
    await expect(t.db.query(`delete from fin_sales_daily where day = '2026-07-03'`)).rejects.toMatchObject(fin01)

    // Excluir um usuário ou o restaurante não esbarra no mês fechado nem na auditoria.
    await t.db.exec('reset role')
    await t.db.query(`delete from auth.users where id = $1`, [U.dona])
    expect((await t.db.query(`select 1 from fin_entries where restaurant_id = $1 and created_by is null`, [a])).rows.length).toBeGreaterThan(0)
    expect((await t.db.query(`select 1 from fin_audit where restaurant_id = $1`, [a])).rows).toHaveLength(0)
    await t.db.query(`delete from restaurants where id = $1`, [a])
    expect((await t.db.query(`select 1 from fin_entries where restaurant_id = $1`, [a])).rows).toHaveLength(0)
  })

  it('reabrir pede motivo e fica registrado', async () => {
    await t.as(U.dona)
    await t.db.query(`select fin_close_month($1, '2026-07-01')`, [a])
    await expect(t.db.query(`select fin_reopen_month($1, '2026-07-01', '  ')`, [a])).rejects.toThrow()
    await expect(lancar(t, a, carnes, '2026-07-15')).rejects.toMatchObject({ code: 'FIN01' })
    await t.db.query(`select fin_reopen_month($1, '2026-07-01', 'Nota esquecida')`, [a])
    await lancar(t, a, carnes, '2026-07-15')
    const r = await t.db.query<{ by: string; reason: string; month: string }>(
      `select by, reason, month::text from fin_month_reopenings where restaurant_id = $1`, [a])
    expect(r.rows).toEqual([{ by: U.dona, reason: 'Nota esquecida', month: '2026-07-01' }])
  })

  it('gerente liberada não fecha nem reabre mês', async () => {
    await t.as(U.dona)
    await t.db.query(`update fin_settings set gerente_liberada = true where restaurant_id = $1`, [a])
    await t.as(U.gerente)
    await expect(t.db.query(`select fin_close_month($1, '2026-07-01')`, [a])).rejects.toThrow()
    await t.as(U.dona)
    await t.db.query(`select fin_close_month($1, '2026-07-01')`, [a])
    await t.as(U.gerente)
    await expect(t.db.query(`select fin_reopen_month($1, '2026-07-01', 'quero')`, [a])).rejects.toThrow()
    await t.as(U.atendente)
    await expect(t.db.query(`select fin_close_month($1, '2026-08-01')`, [a])).rejects.toThrow()
    await t.db.exec('reset role')
    const m = await t.db.query<{ closed: boolean }>(`select closed_at is not null as closed from fin_months where restaurant_id = $1 and month = '2026-07-01'`, [a])
    expect(m.rows).toEqual([{ closed: true }])
    expect((await t.db.query(`select 1 from fin_month_reopenings`)).rows).toHaveLength(0)
  })

  it('alteração e exclusão gravam auditoria', async () => {
    await t.as(U.dona)
    const id = (await lancar(t, a, carnes, '2026-07-10', 1000)).rows[0].id
    await t.db.query(`update fin_entries set amount_cents = 1500 where id = $1`, [id])
    const up = await t.db.query<{ action: string; before: string; after: string; by: string }>(
      `select action, before->>'amount_cents' as before, after->>'amount_cents' as after, by from fin_audit where entry_id = $1`, [id])
    expect(up.rows).toEqual([{ action: 'update', before: '1000', after: '1500', by: U.dona }])
    await t.db.query(`delete from fin_entries where id = $1`, [id])
    const del = await t.db.query<{ action: string; before: string; after: unknown; by: string }>(
      `select action, before->>'amount_cents' as before, after, by from fin_audit where entry_id = $1 and action = 'delete'`, [id])
    expect(del.rows).toEqual([{ action: 'delete', before: '1500', after: null, by: U.dona }])

    // Service role também audita, sem usuário.
    await t.asService()
    const id2 = (await lancar(t, a, carnes, '2026-07-11', 700)).rows[0].id
    await t.db.query(`update fin_entries set amount_cents = 800 where id = $1`, [id2])
    const s = await t.db.query<{ by: string | null }>(`select by from fin_audit where entry_id = $1`, [id2])
    expect(s.rows).toEqual([{ by: null }])
  })

  it('folha de sócio exige sócio', async () => {
    await t.db.query(`insert into fin_partners (restaurant_id, name) values ($1, 'Marina'), ($2, 'Outro')`, [a, b])
    const socio = (await t.db.query<{ id: string }>(`select id from fin_partners where restaurant_id = $1`, [a])).rows[0].id
    const outro = (await t.db.query<{ id: string }>(`select id from fin_partners where restaurant_id = $1`, [b])).rows[0].id
    await t.as(U.dona)
    await expect(lancar(t, a, pro, '2026-07-10')).rejects.toMatchObject({ code: 'FIN02', message: 'socio_obrigatorio' })
    await expect(lancar(t, a, pro, '2026-07-10', 1000, outro)).rejects.toThrow()
    const ok = (await lancar(t, a, pro, '2026-07-10', 1000, socio)).rows[0].id
    await expect(t.db.query(`update fin_entries set partner_id = null where id = $1`, [ok])).rejects.toMatchObject({ code: 'FIN02' })
    // Sócio em folha que não é de sócio também não.
    await expect(lancar(t, a, carnes, '2026-07-10', 1000, socio)).rejects.toMatchObject({ code: 'FIN02', message: 'socio_indevido' })
    await lancar(t, a, carnes, '2026-07-10')
  })

  it('folha nova no grupo retirada é de sócio mesmo sem partner_kind', async () => {
    await t.db.exec('reset role')
    // Conta e folha novas no grupo retirada, sem partner_kind em nenhuma das duas.
    const contaNova = (await t.db.query<{ id: string }>(
      `insert into fin_accounts (restaurant_id, level, name, dre_group) values ($1, 'conta', 'Retiradas extras', 'retirada') returning id`, [a])).rows[0].id
    const nova = (await t.db.query<{ id: string }>(
      `insert into fin_accounts (restaurant_id, parent_id, level, name, dre_group) values ($1, $2, 'folha', 'Retirada extra', 'retirada') returning id`,
      [a, contaNova])).rows[0].id
    await t.db.query(`insert into fin_partners (restaurant_id, name) values ($1, 'Marina')`, [a])
    const socio = (await t.db.query<{ id: string }>(`select id from fin_partners where restaurant_id = $1`, [a])).rows[0].id
    await t.as(U.dona)
    await expect(lancar(t, a, nova, '2026-07-10')).rejects.toMatchObject({ code: 'FIN02', message: 'socio_obrigatorio' })
    await lancar(t, a, nova, '2026-07-10', 4200, socio)
    await t.db.query(`update fin_settings set gerente_liberada = true where restaurant_id = $1`, [a])
    await t.as(U.gerente)
    expect((await t.db.query(`select 1 from fin_accounts where id in ($1, $2)`, [nova, contaNova])).rows).toHaveLength(0)
    expect((await t.db.query(`select 1 from fin_entries`)).rows).toHaveLength(0)
  })

  it('só a ação de chave estrangeira passa pela trava: anular coluna com a linha viva não', async () => {
    await t.as(U.dona)
    const rec = (await t.db.query<{ id: string }>(
      `insert into fin_recurring (restaurant_id, description, account_id, amount_cents, due_day, starts_on)
       values ($1, 'Carne', $2, 100, 5, '2026-07-01') returning id`, [a, carnes])).rows[0].id
    await t.db.exec('reset role')
    const imp = (await t.db.query<{ id: string }>(
      `insert into fin_imports (restaurant_id, kind, file_name) values ($1, 'historico', 'x.xlsx') returning id`, [a])).rows[0].id
    await t.as(U.dona)
    const julId = (await t.db.query<{ id: string }>(
      `insert into fin_entries (restaurant_id, kind, amount_cents, account_id, competence_on, import_id) values ($1, 'saida', 1, $2, '2026-07-10', $3) returning id`,
      [a, carnes, imp])).rows[0].id
    const agoId = (await t.db.query<{ id: string }>(
      `insert into fin_entries (restaurant_id, kind, amount_cents, account_id, competence_on, recurring_id) values ($1, 'saida', 1, $2, '2026-08-10', $3) returning id`,
      [a, carnes, rec])).rows[0].id
    await t.db.query(`select fin_close_month($1, '2026-07-01')`, [a])
    await expect(t.db.query(`update fin_entries set import_id = null where id = $1`, [julId])).rejects.toMatchObject({ code: 'FIN01' })
    // Mês aberto: anular a recorrência é edição comum e fica na auditoria.
    await t.db.query(`update fin_entries set recurring_id = null where id = $1`, [agoId])
    const au = await t.db.query<{ action: string; by: string }>(`select action, by from fin_audit where entry_id = $1`, [agoId])
    expect(au.rows).toEqual([{ action: 'update', by: U.dona }])
    // Apagar a importação de verdade (ação de chave estrangeira) não esbarra no mês fechado.
    await t.db.exec('reset role')
    await t.db.query(`delete from fin_imports where id = $1`, [imp])
    expect((await t.db.query(`select import_id from fin_entries where id = $1`, [julId])).rows).toEqual([{ import_id: null }])
  })

  it('recorrência de folha de sócio guarda o sócio e o repassa ao lançamento', async () => {
    await t.db.query(`insert into fin_partners (restaurant_id, name) values ($1, 'Marina'), ($2, 'Outro')`, [a, b])
    const socio = (await t.db.query<{ id: string }>(`select id from fin_partners where restaurant_id = $1`, [a])).rows[0].id
    await t.as(U.dona)
    const ins = (acc: string, partner: string | null) => t.db.query(
      `insert into fin_recurring (restaurant_id, description, account_id, amount_cents, due_day, starts_on, partner_id)
       values ($1, 'x', $2, 9000, 5, '2026-07-01', $3)`, [a, acc, partner])
    await expect(ins(pro, null)).rejects.toMatchObject({ code: 'FIN02', message: 'socio_obrigatorio' })
    await expect(ins(carnes, socio)).rejects.toMatchObject({ code: 'FIN02', message: 'socio_indevido' })
    await ins(pro, socio)
    const n = (await t.db.query<{ n: number }>(`select fin_ensure_recurring($1, '2026-08-01') as n`, [a])).rows[0].n
    expect(n).toBe(1)
    const e = await t.db.query<{ partner_id: string }>(`select partner_id from fin_entries where origin = 'recorrencia'`)
    expect(e.rows).toEqual([{ partner_id: socio }])
  })

  it('fechar de novo não muda quem fechou; reabrir mês aberto não vale', async () => {
    await t.as(U.dona)
    await t.db.query(`select fin_close_month($1, '2026-07-01')`, [a])
    await t.db.exec('reset role')
    await t.db.query(`update fin_months set closed_at = '2026-08-01T00:00:00Z', closed_by = null where restaurant_id = $1`, [a])
    await t.as(U.dona)
    await t.db.query(`select fin_close_month($1, '2026-07-01')`, [a])
    const m = await t.db.query<{ at: string; by: string | null }>(`select closed_at::text as at, closed_by as by from fin_months where restaurant_id = $1`, [a])
    expect(m.rows[0].at).toContain('2026-08-01')
    expect(m.rows[0].by).toBeNull()
    await expect(t.db.query(`select fin_reopen_month($1, '2026-09-01', 'motivo')`, [a])).rejects.toThrow()
    await t.db.query(`select fin_reopen_month($1, '2026-07-01', 'motivo')`, [a])
    await expect(t.db.query(`select fin_reopen_month($1, '2026-07-01', 'de novo')`, [a])).rejects.toThrow()
    expect((await t.db.query(`select 1 from fin_month_reopenings`)).rows).toHaveLength(1)
  })

  it('recorrência gera uma vez por mês', async () => {
    await t.as(U.dona)
    const ids = (await t.db.query<{ id: string }>(
      `insert into fin_recurring (restaurant_id, description, account_id, amount_cents, due_day, starts_on, supplier, payment_method)
       values ($1, 'Aluguel', $2, 400000, 10, '2026-07-01', 'Imobiliária', 'boleto'),
              ($1, 'Parada', $2, 100, 5, '2026-07-01', null, null) returning id`, [a, carnes])).rows
    await t.db.query(`update fin_recurring set active = false where id = $1`, [ids[1].id])

    const gera = async (m: string) =>
      (await t.db.query<{ n: number }>(`select fin_ensure_recurring($1, $2) as n`, [a, m])).rows[0].n
    expect(await gera('2026-06-01')).toBe(0)
    expect(await gera('2026-08-01')).toBe(1)
    expect(await gera('2026-08-01')).toBe(0)
    const e = await t.db.query<Record<string, string | null>>(
      `select kind, status, origin, competence_on::text, due_on::text, paid_on::text, created_by, amount_cents::text, description, supplier, payment_method, recurring_id
       from fin_entries where restaurant_id = $1`, [a])
    expect(e.rows).toEqual([{
      kind: 'saida', status: 'confirmado', origin: 'recorrencia', competence_on: '2026-08-01', due_on: '2026-08-10', paid_on: null,
      created_by: null, amount_cents: '400000', description: 'Aluguel', supplier: 'Imobiliária', payment_method: 'boleto', recurring_id: ids[0].id,
    }])
    // Chave única impede duplicar por outro caminho.
    await expect(t.db.query(
      `insert into fin_entries (restaurant_id, kind, amount_cents, account_id, competence_on, recurring_id) values ($1, 'saida', 1, $2, '2026-08-01', $3)`,
      [a, carnes, ids[0].id])).rejects.toThrow()

    // Mês fechado: nada, sem erro.
    await t.db.query(`select fin_close_month($1, '2026-09-01')`, [a])
    expect(await gera('2026-09-01')).toBe(0)
    expect(await gera('2026-10-01')).toBe(1)

    // Gerente liberada pode gerar; sem liberação, não.
    await t.as(U.gerente)
    await expect(t.db.query(`select fin_ensure_recurring($1, '2026-11-01')`, [a])).rejects.toThrow()
    await t.as(U.dona)
    await t.db.query(`update fin_settings set gerente_liberada = true where restaurant_id = $1`, [a])
    await t.as(U.gerente)
    expect(await gera('2026-11-01')).toBe(1)
    await t.as(U.atendente)
    await expect(t.db.query(`select fin_ensure_recurring($1, '2026-12-01')`, [a])).rejects.toThrow()
  })
})
