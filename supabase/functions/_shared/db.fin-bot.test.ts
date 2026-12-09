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

const finb1 = { code: 'FINB1' }
const finb2 = { code: 'FINB2' }
const priv = { code: '42501' }
const naoDispensavel = { code: '22023' }

describe('bot de comprovantes (banco)', () => {
  let t: Db
  let a: string
  let b: string
  let carnes: string
  let sem: string // a_conferir sem conta

  beforeEach(async () => {
    t = await createTestDb()
    a = (await t.db.query<{ id: string }>(`insert into restaurants (name, instance, team_phone) values ('A', 'ia', '1') returning id`)).rows[0].id
    b = (await t.db.query<{ id: string }>(`insert into restaurants (name, instance, team_phone) values ('B', 'ib', '2') returning id`)).rows[0].id
    await membro(t, a, U.dona, 'dona')
    await membro(t, a, U.gerente, 'gerente')
    await membro(t, a, U.suporte, 'suporte')
    await membro(t, b, U.donaB, 'dona')
    await t.db.query(`update fin_settings set gerente_liberada = true where restaurant_id = $1`, [a])
    carnes = (await t.db.query<{ id: string }>(
      `select id from fin_accounts where restaurant_id = $1 and name = 'Carnes e frango' and level = 'folha'`, [a])).rows[0].id
    await t.asService()
    sem = (await t.db.query<{ id: string }>(
      `insert into fin_entries (restaurant_id, kind, amount_cents, description, competence_on, status, origin)
       values ($1, 'saida', 5000, 'Nota do bot', '2026-07-12', 'a_conferir', 'bot') returning id`, [a])).rows[0].id
  })

  describe('lançamento sem conta até aprovar', () => {
    it('service role insere a_conferir com account_id nulo', async () => {
      await t.asService()
      const r = await t.db.query<{ account_id: string | null }>(`select account_id from fin_entries where id = $1`, [sem])
      expect(r.rows[0].account_id).toBeNull()
    })

    it('confirmado sem conta falha (check)', async () => {
      await t.asService()
      await expect(t.db.query(
        `insert into fin_entries (restaurant_id, kind, amount_cents, competence_on, status) values ($1, 'saida', 100, '2026-07-12', 'confirmado')`, [a]))
        .rejects.toMatchObject({ code: '23514' })
    })

    it('dona aprova a_conferir com conta', async () => {
      await t.as(U.dona)
      await t.db.query(
        `update fin_entries set account_id = $2, status = 'confirmado', reviewed_by = $3, reviewed_at = now() where id = $1`, [sem, carnes, U.dona])
      const r = await t.db.query<{ status: string }>(`select status from fin_entries where id = $1`, [sem])
      expect(r.rows[0].status).toBe('confirmado')
    })

    it('gerente liberada não aprova o do bot (não o vê: nenhuma linha muda)', async () => {
      await t.as(U.gerente)
      const r = await t.db.query(
        `update fin_entries set account_id = $2, status = 'confirmado', reviewed_by = $3, reviewed_at = now() where id = $1`, [sem, carnes, U.gerente])
      expect(r.affectedRows).toBe(0)
      const d = await t.db.query(`update fin_entries set status = 'descartado' where id = $1`, [sem])
      expect(d.affectedRows).toBe(0)
      await t.asService()
      expect((await t.db.query<{ status: string }>(`select status from fin_entries where id = $1`, [sem])).rows[0].status).toBe('a_conferir')
    })

    it('gerente liberada não aprova a_conferir de outra origem (FINB2), nem passando por descartado', async () => {
      await t.asService()
      const manual = (await t.db.query<{ id: string }>(
        `insert into fin_entries (restaurant_id, kind, amount_cents, description, competence_on, status)
         values ($1, 'saida', 300, 'Nota', '2026-07-12', 'a_conferir') returning id`, [a])).rows[0].id
      await t.as(U.gerente)
      await expect(t.db.query(
        `update fin_entries set account_id = $2, status = 'confirmado', reviewed_by = $3, reviewed_at = now() where id = $1`, [manual, carnes, U.gerente]))
        .rejects.toMatchObject(finb2)
      await t.db.query(`update fin_entries set status = 'descartado' where id = $1`, [manual])
      await expect(t.db.query(
        `update fin_entries set account_id = $2, status = 'confirmado' where id = $1`, [manual, carnes]))
        .rejects.toMatchObject(finb2)
    })

    it('gerente liberada não insere lançamento do bot a conferir', async () => {
      await t.as(U.gerente)
      await expect(t.db.query(
        `insert into fin_entries (restaurant_id, kind, amount_cents, competence_on, status, origin) values ($1, 'saida', 100, '2026-07-12', 'a_conferir', 'bot')`, [a]))
        .rejects.toMatchObject(priv)
    })

    it('suporte aprova; service role não é barrada pelo gatilho', async () => {
      await t.as(U.suporte)
      await t.db.query(`update fin_entries set account_id = $2, status = 'confirmado' where id = $1`, [sem, carnes])
      await t.asService()
      const outro = (await t.db.query<{ id: string }>(
        `insert into fin_entries (restaurant_id, kind, amount_cents, competence_on, status) values ($1, 'saida', 100, '2026-07-12', 'a_conferir') returning id`, [a])).rows[0].id
      await t.db.query(`update fin_entries set account_id = $2, status = 'confirmado' where id = $1`, [outro, carnes])
    })

    it('aprovar sem conta falha', async () => {
      await t.as(U.dona)
      await expect(t.db.query(
        `update fin_entries set status = 'confirmado', reviewed_by = $2, reviewed_at = now() where id = $1`, [sem, U.dona]))
        .rejects.toMatchObject({ code: '23514' })
    })

    it('fin_is_partner_account(null) é falso; gerente só vê o do bot depois que a dona aprova', async () => {
      await t.as(U.gerente)
      const f = await t.db.query<{ r: boolean }>(`select fin_is_partner_account(null) as r`)
      expect(f.rows[0].r).toBe(false)
      expect((await t.db.query(`select id from fin_entries where id = $1`, [sem])).rows).toHaveLength(0)
      await t.as(U.dona)
      expect((await t.db.query(`select id from fin_entries where id = $1`, [sem])).rows).toHaveLength(1)
      await t.db.query(`update fin_entries set account_id = $2, status = 'confirmado' where id = $1`, [sem, carnes])
      await t.as(U.gerente)
      expect((await t.db.query(`select id from fin_entries where id = $1`, [sem])).rows).toHaveLength(1)
    })

    it('fin_open_payables e fin_month_totals não contam a_conferir', async () => {
      await t.as(U.dona)
      const antesP = (await t.db.query(`select * from fin_open_payables($1)`, [a])).rows
      const antesT = (await t.db.query(`select * from fin_month_totals($1, '2026-01-01', '2026-12-31')`, [a])).rows
      await t.asService()
      await t.db.query(
        `insert into fin_entries (restaurant_id, kind, amount_cents, account_id, competence_on, due_on, status) values ($1, 'saida', 777, $2, '2026-07-13', '2026-07-20', 'a_conferir')`, [a, carnes])
      await t.as(U.dona)
      expect((await t.db.query(`select * from fin_open_payables($1)`, [a])).rows).toEqual(antesP)
      expect((await t.db.query(`select * from fin_month_totals($1, '2026-01-01', '2026-12-31')`, [a])).rows).toEqual(antesT)
    })

    it('descartar a_conferir sem conta funciona (auditoria e mês aberto)', async () => {
      await t.as(U.dona)
      await t.db.query(`update fin_entries set status = 'descartado' where id = $1`, [sem])
      await t.db.exec('reset role')
      const audit = await t.db.query(`select 1 from fin_audit where entry_id = $1`, [sem])
      expect(audit.rows).toHaveLength(1)
    })
  })

  describe('fin_bot_groups', () => {
    beforeEach(async () => {
      await t.asService()
      await t.db.query(`insert into fin_bot_groups (group_jid, name) values ('g1@g.us', 'Grupo 1'), ('g2@g.us', 'Grupo 2')`)
    })

    it('suporte vê grupo sem restaurante e liga; dona não vê grupo sem restaurante nem liga', async () => {
      await t.as(U.dona)
      expect((await t.db.query(`select 1 from fin_bot_groups`)).rows).toHaveLength(0)
      await expect(t.db.query(`select fin_bot_link_group('g1@g.us', $1)`, [a])).rejects.toMatchObject({ code: '42501' })

      await t.as(U.suporte)
      expect((await t.db.query(`select 1 from fin_bot_groups`)).rows).toHaveLength(2)
      await t.db.query(`select fin_bot_link_group('g1@g.us', $1)`, [a])
      const g = await t.db.query<{ restaurant_id: string; linked_at: string | null; active: boolean }>(
        `select restaurant_id, linked_at, active from fin_bot_groups where group_jid = 'g1@g.us'`)
      expect(g.rows[0].restaurant_id).toBe(a)
      expect(g.rows[0].linked_at).not.toBeNull()
      expect(g.rows[0].active).toBe(true)

      await t.as(U.dona)
      expect((await t.db.query(`select 1 from fin_bot_groups`)).rows).toHaveLength(0)
    })

    it('ligar grupo de outro restaurante dá FINB1; desligar volta restaurant_id nulo', async () => {
      await t.asService()
      await t.db.query(`update fin_bot_groups set restaurant_id = $1 where group_jid = 'g2@g.us'`, [b])
      await t.as(U.suporte)
      await expect(t.db.query(`select fin_bot_link_group('g2@g.us', $1)`, [a])).rejects.toMatchObject(finb1)
      // religar no mesmo restaurante é permitido
      await t.db.query(`select fin_bot_link_group('g1@g.us', $1)`, [a])
      await t.db.query(`select fin_bot_unlink_group('g1@g.us')`)
      const g = await t.db.query<{ restaurant_id: string | null; linked_at: string | null }>(
        `select restaurant_id, linked_at from fin_bot_groups where group_jid = 'g1@g.us'`)
      expect(g.rows[0]).toEqual({ restaurant_id: null, linked_at: null })
      // suporte de A não desliga grupo de B
      await expect(t.db.query(`select fin_bot_unlink_group('g2@g.us')`)).rejects.toMatchObject({ code: '42501' })
    })

    it('dona e gerente não desligam o grupo; religar no mesmo restaurante mantém linked_at', async () => {
      await t.as(U.suporte)
      await t.db.query(`select fin_bot_link_group('g1@g.us', $1)`, [a])
      const q = `select linked_at::text as l from fin_bot_groups where group_jid = 'g1@g.us'`
      const antes = (await t.db.query<{ l: string }>(q)).rows[0].l
      await t.db.query(`select fin_bot_link_group('g1@g.us', $1)`, [a])
      expect((await t.db.query<{ l: string }>(q)).rows[0].l).toBe(antes)
      for (const u of [U.dona, U.gerente]) {
        await t.as(u)
        await expect(t.db.query(`select fin_bot_unlink_group('g1@g.us')`)).rejects.toMatchObject(priv)
      }
      await t.asService()
      expect((await t.db.query<{ restaurant_id: string }>(`select restaurant_id from fin_bot_groups where group_jid = 'g1@g.us'`)).rows[0].restaurant_id).toBe(a)
    })

    it('ninguém do app escreve direto', async () => {
      await t.as(U.suporte)
      await expect(t.db.query(`insert into fin_bot_groups (group_jid) values ('g9@g.us')`)).rejects.toMatchObject(priv)
      await expect(t.db.query(`update fin_bot_groups set name = 'x'`)).rejects.toMatchObject(priv)
      await expect(t.db.query(`delete from fin_bot_groups`)).rejects.toMatchObject(priv)
    })
  })

  describe('fin_bot_messages', () => {
    let erro: string
    let lancada: string
    let recente: string
    let antiga: string

    beforeEach(async () => {
      await t.asService()
      await t.db.query(`insert into fin_bot_groups (group_jid, restaurant_id) values ('g1@g.us', $1)`, [a])
      const ins = async (ext: string, status: string, created = 'now()') =>
        (await t.db.query<{ id: string }>(
          `insert into fin_bot_messages (external_id, group_jid, restaurant_id, kind, status, created_at)
           values ($1, 'g1@g.us', $2, 'imagem', $3, ${created}) returning id`, [ext, a, status])).rows[0].id
      erro = await ins('m1', 'erro')
      lancada = await ins('m2', 'lancada')
      recente = await ins('m3', 'recebida')
      antiga = await ins('m4', 'recebida', `now() - interval '11 minutes'`)
    })

    it('dona e suporte veem as do restaurante; gerente liberada e outro restaurante não', async () => {
      for (const u of [U.dona, U.suporte]) {
        await t.as(u)
        expect((await t.db.query(`select 1 from fin_bot_messages`)).rows).toHaveLength(4)
      }
      await t.as(U.gerente)
      expect((await t.db.query(`select 1 from fin_bot_messages`)).rows).toHaveLength(0)
      await t.as(U.donaB)
      expect((await t.db.query(`select 1 from fin_bot_messages`)).rows).toHaveLength(0)
    })

    it('ninguém do app insere ou atualiza direto', async () => {
      await t.as(U.dona)
      await expect(t.db.query(
        `insert into fin_bot_messages (external_id, group_jid, restaurant_id, kind) values ('x', 'g1@g.us', $1, 'texto')`, [a])).rejects.toMatchObject(priv)
      await expect(t.db.query(`update fin_bot_messages set status = 'ignorada' where id = $1`, [erro])).rejects.toMatchObject(priv)
      await expect(t.db.query(`delete from fin_bot_messages where id = $1`, [erro])).rejects.toMatchObject(priv)
    })

    it('fin_bot_dismiss passa erro e recebida antiga para ignorada e recusa lancada e recebida recente', async () => {
      await t.as(U.dona)
      await t.db.query(`select fin_bot_dismiss($1)`, [erro])
      await t.db.query(`select fin_bot_dismiss($1)`, [antiga])
      await expect(t.db.query(`select fin_bot_dismiss($1)`, [lancada])).rejects.toMatchObject(naoDispensavel)
      await expect(t.db.query(`select fin_bot_dismiss($1)`, [recente])).rejects.toMatchObject(naoDispensavel)
      const r = await t.db.query<{ id: string; status: string }>(`select id, status from fin_bot_messages`)
      const st = Object.fromEntries(r.rows.map((x) => [x.id, x.status]))
      expect(st[erro]).toBe('ignorada')
      expect(st[antiga]).toBe('ignorada')
      expect(st[lancada]).toBe('lancada')
      expect(st[recente]).toBe('recebida')
    })

    it('gerente liberada e outro restaurante não dispensam', async () => {
      await t.as(U.gerente)
      await expect(t.db.query(`select fin_bot_dismiss($1)`, [erro])).rejects.toMatchObject({ code: '42501' })
      await t.as(U.donaB)
      await expect(t.db.query(`select fin_bot_dismiss($1)`, [erro])).rejects.toMatchObject({ code: '42501' })
    })
  })

  describe('comprovantes do bot no storage', () => {
    const pode = async (path: string) => (await t.db.query<{ ler: boolean; gravar: boolean }>(
      `select fin_can_see_receipt($1) as ler, fin_can_write_receipt($1) as gravar`, [path])).rows[0]

    it('gerente liberada só lê o arquivo do bot de lançamento confirmado; ninguém do app grava em bot/', async () => {
      const arq = `${a}/bot/2026/07/m1.jpg`
      const solto = `${a}/bot/2026/07/m2.jpg`
      const comum = `${a}/2026/07/x-nota.pdf`
      await t.asService()
      await t.db.query(`update fin_entries set receipt_path = $2 where id = $1`, [sem, arq])

      await t.as(U.gerente)
      expect(await pode(arq)).toEqual({ ler: false, gravar: false })
      expect(await pode(solto)).toEqual({ ler: false, gravar: false })
      expect(await pode(comum)).toEqual({ ler: true, gravar: true })

      for (const u of [U.dona, U.suporte]) {
        await t.as(u)
        expect(await pode(arq)).toEqual({ ler: true, gravar: false })
        expect(await pode(solto)).toEqual({ ler: true, gravar: false })
        expect(await pode(comum)).toEqual({ ler: true, gravar: true })
      }

      await t.as(U.dona)
      await t.db.query(`update fin_entries set account_id = $2, status = 'confirmado' where id = $1`, [sem, carnes])
      await t.as(U.gerente)
      expect(await pode(arq)).toEqual({ ler: true, gravar: false })
      expect(await pode(solto)).toEqual({ ler: false, gravar: false })

      await t.as(U.donaB)
      expect(await pode(arq)).toEqual({ ler: false, gravar: false })
    })
  })
})
