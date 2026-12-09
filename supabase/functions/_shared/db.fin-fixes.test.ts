import { beforeEach, describe, expect, it } from 'vitest'
import { createTestDb } from './db-test.ts'

type Db = Awaited<ReturnType<typeof createTestDb>>

const U = {
  dona: '00000000-0000-0000-0000-00000000000a',
  gerente: '00000000-0000-0000-0000-00000000000b',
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

const fin01 = { code: 'FIN01', message: 'mes_fechado' }
const semPermissao = { code: '42501' }

describe('correções do financeiro', () => {
  let t: Db
  let a: string
  let carnes: string

  beforeEach(async () => {
    t = await createTestDb()
    a = (await t.db.query<{ id: string }>(`insert into restaurants (name, instance, team_phone) values ('A', 'ia', '1') returning id`)).rows[0].id
    await membro(t, a, U.dona, 'dona')
    await membro(t, a, U.gerente, 'gerente')
    carnes = await conta(t, a, 'Carnes e frango')
  })

  describe('conta a pagar de mês fechado', () => {
    let aberta: string
    let conferir: string

    beforeEach(async () => {
      await t.as(U.dona)
      aberta = (await t.db.query<{ id: string }>(
        `insert into fin_entries (restaurant_id, kind, amount_cents, description, account_id, competence_on, due_on)
         values ($1, 'saida', 1000, 'Fornecedor', $2, '2026-07-10', '2026-08-05') returning id`, [a, carnes])).rows[0].id
      conferir = (await t.db.query<{ id: string }>(
        `insert into fin_entries (restaurant_id, kind, amount_cents, description, account_id, competence_on, status)
         values ($1, 'saida', 900, 'Nota do bot', $2, '2026-07-12', 'a_conferir') returning id`, [a, carnes])).rows[0].id
      await t.db.query(`select fin_close_month($1, '2026-07-01')`, [a])
    })

    it('pode ser paga (data, forma e comprovante) e fica auditada', async () => {
      await t.db.query(
        `update fin_entries set paid_on = '2026-08-05', payment_method = 'pix', receipt_path = 'x/y.pdf' where id = $1`, [aberta])
      await t.db.exec('reset role')
      const r = await t.db.query<{ paid_on: string }>(`select paid_on::text from fin_entries where id = $1`, [aberta])
      expect(r.rows[0].paid_on).toBe('2026-08-05')
      const audit = await t.db.query<{ after: { paid_on: string } }>(
        `select after from fin_audit where entry_id = $1 and action = 'update'`, [aberta])
      expect(audit.rows).toHaveLength(1)
      expect(audit.rows[0].after.paid_on).toBe('2026-08-05')
    })

    it('a conferir não pode ser aprovado (mudaria o DRE do mês fechado); a data de pagamento muda', async () => {
      await expect(t.db.query(
        `update fin_entries set status = 'confirmado', reviewed_by = $2, reviewed_at = now() where id = $1`, [conferir, U.dona]))
        .rejects.toMatchObject(fin01)
      await expect(t.db.query(`update fin_entries set reviewed_at = now() where id = $1`, [conferir])).rejects.toMatchObject(fin01)
      await t.db.query(`update fin_entries set paid_on = '2026-08-01' where id = $1`, [conferir])
      await t.db.exec('reset role')
      const r = await t.db.query<{ status: string; paid_on: string }>(`select status, paid_on::text from fin_entries where id = $1`, [conferir])
      expect(r.rows[0]).toEqual({ status: 'a_conferir', paid_on: '2026-08-01' })
    })

    it('valor, descrição, conta, competência e descarte seguem travados', async () => {
      await expect(t.db.query(`update fin_entries set amount_cents = 5 where id = $1`, [aberta])).rejects.toMatchObject(fin01)
      await expect(t.db.query(`update fin_entries set paid_on = '2026-08-05', amount_cents = 5 where id = $1`, [aberta]))
        .rejects.toMatchObject(fin01)
      await expect(t.db.query(`update fin_entries set description = 'outra' where id = $1`, [aberta])).rejects.toMatchObject(fin01)
      await expect(t.db.query(`update fin_entries set supplier = 'outro' where id = $1`, [aberta])).rejects.toMatchObject(fin01)
      await expect(t.db.query(`update fin_entries set due_on = '2026-08-20' where id = $1`, [aberta])).rejects.toMatchObject(fin01)
      await expect(t.db.query(`update fin_entries set status = 'descartado' where id = $1`, [aberta])).rejects.toMatchObject(fin01)
      await expect(t.db.query(`update fin_entries set status = 'descartado' where id = $1`, [conferir])).rejects.toMatchObject(fin01)
      await expect(t.db.query(`update fin_entries set competence_on = '2026-08-10' where id = $1`, [aberta])).rejects.toMatchObject(fin01)
      await expect(t.db.query(`delete from fin_entries where id = $1`, [aberta])).rejects.toMatchObject(fin01)
    })
  })

  it('fechar e reabrir mês só pelas funções: sem gravar closed_at direto', async () => {
    await t.as(U.dona)
    await expect(t.db.query(`insert into fin_months (restaurant_id, month, closed_at) values ($1, '2026-07-01', now())`, [a]))
      .rejects.toMatchObject(semPermissao)
    await t.db.query(
      `insert into fin_months (restaurant_id, month, staff_count, orders, ticket_salao_cents, ticket_delivery_cents)
       values ($1, '2026-07-01', 5, 100, 4000, 5000)`, [a])
    await t.db.query(`update fin_months set staff_count = 6, orders = 90, ticket_salao_cents = 1, ticket_delivery_cents = 2
      where restaurant_id = $1`, [a])
    await t.db.query(`select fin_close_month($1, '2026-07-01')`, [a])
    await expect(t.db.query(`update fin_months set closed_at = null where restaurant_id = $1`, [a])).rejects.toMatchObject(semPermissao)
    await expect(t.db.query(`update fin_months set closed_by = null where restaurant_id = $1`, [a])).rejects.toMatchObject(semPermissao)
    await t.db.query(`select fin_reopen_month($1, '2026-07-01', 'erro de digitação')`, [a])
    await expect(t.db.query(`update fin_months set closed_at = now() where restaurant_id = $1`, [a])).rejects.toMatchObject(semPermissao)
    await t.db.exec('reset role')
    const m = await t.db.query<{ staff_count: number; closed_at: string | null }>(`select staff_count, closed_at from fin_months where restaurant_id = $1`, [a])
    expect(m.rows).toEqual([{ staff_count: 6, closed_at: null }])
  })

  it('grupo do DRE e tipo de sócio de uma conta não mudam pelo app', async () => {
    const pro = await conta(t, a, 'Pró-labore')
    await t.as(U.dona)
    await expect(t.db.query(`update fin_accounts set dre_group = 'pessoal' where id = $1`, [carnes])).rejects.toMatchObject(semPermissao)
    await expect(t.db.query(`update fin_accounts set partner_kind = null where id = $1`, [pro])).rejects.toMatchObject(semPermissao)
    await expect(t.db.query(`update fin_accounts set sort = 99 where id = $1`, [carnes])).rejects.toMatchObject(semPermissao)
    await expect(t.db.query(`update fin_accounts set affects_cash = false where id = $1`, [carnes])).rejects.toMatchObject(semPermissao)
    await t.db.query(`update fin_accounts set name = 'Carnes', active = false where id = $1`, [carnes])
    await t.db.exec('reset role')
    expect((await t.db.query<{ name: string }>(`select name from fin_accounts where id = $1`, [carnes])).rows[0].name).toBe('Carnes')
  })

  it('vendas do cardápio: só dona/suporte gravam; gerente liberada só lê', async () => {
    const item = (await t.db.query<{ id: string }>(
      `insert into menu_items (restaurant_id, name, category) values ($1, 'Prato teste', 'Pratos') returning id`, [a])).rows[0].id
    await t.db.query(`update fin_settings set gerente_liberada = true where restaurant_id = $1`, [a])
    await t.db.query(
      `insert into menu_sales (restaurant_id, item_id, period_start, period_end, quantity, amount_cents) values ($1, $2, '2026-06-01', '2026-06-30', 3, 3000)`,
      [a, item])

    await t.as(U.gerente)
    expect((await t.db.query(`select 1 from menu_sales where restaurant_id = $1`, [a])).rows).toHaveLength(1)
    await expect(t.db.query(
      `insert into menu_sales (restaurant_id, item_id, period_start, period_end, quantity, amount_cents) values ($1, $2, '2026-07-01', '2026-07-31', 1, 100)`,
      [a, item])).rejects.toThrow()
    await t.db.query(`update menu_sales set quantity = 99 where restaurant_id = $1`, [a])
    await t.db.query(`delete from menu_sales where restaurant_id = $1`, [a])

    await t.as(U.dona)
    const r = await t.db.query<{ quantity: number }>(`select quantity from menu_sales where restaurant_id = $1`, [a])
    expect(r.rows).toEqual([{ quantity: 3 }])
    await t.db.query(
      `insert into menu_sales (restaurant_id, item_id, period_start, period_end, quantity, amount_cents) values ($1, $2, '2026-07-01', '2026-07-31', 1, 100)`,
      [a, item])
    await t.db.query(`update menu_sales set quantity = 4 where restaurant_id = $1 and period_start = '2026-06-01'`, [a])
    await t.db.query(`delete from menu_sales where restaurant_id = $1 and period_start = '2026-07-01'`, [a])
    expect((await t.db.query(`select quantity from menu_sales where restaurant_id = $1`, [a])).rows).toEqual([{ quantity: 4 }])
  })
})
