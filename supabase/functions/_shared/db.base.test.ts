import { beforeEach, describe, expect, it } from 'vitest'
import { createTestDb } from './db-test.ts'

type Db = Awaited<ReturnType<typeof createTestDb>>

const ALFABETO = /^[ABCDEFGHJKMNPQRSTUVWXYZ23456789]{6}$/
const U = {
  dona: '00000000-0000-0000-0000-00000000000a',
  atendente: '00000000-0000-0000-0000-00000000000b',
  cozinha: '00000000-0000-0000-0000-00000000000c',
  donaB: '00000000-0000-0000-0000-00000000000d',
}

async function restaurante(t: Db, name: string, instance: string): Promise<string> {
  const { rows } = await t.db.query<{ id: string }>(
    `insert into restaurants (name, instance, team_phone) values ($1, $2, '557300000000') returning id`, [name, instance])
  await t.db.query(`insert into restaurant_secrets (restaurant_id, instance_token) values ($1, 'tok-' || $2)`, [rows[0].id, instance])
  return rows[0].id
}

async function membro(t: Db, rid: string, userId: string, role: string, active = true) {
  await t.db.query(`insert into auth.users (id) values ($1) on conflict do nothing`, [userId])
  await t.db.query(`insert into members (restaurant_id, user_id, role, name, active, pin_hash) values ($1, $2, $3, $3, $4, 'hash')`,
    [rid, userId, role, active])
}

describe('banco da base (RLS)', () => {
  let t: Db
  let a: string
  let b: string

  beforeEach(async () => {
    t = await createTestDb()
    a = await restaurante(t, 'A', 'inst-a')
    b = await restaurante(t, 'B', 'inst-b')
    await membro(t, a, U.dona, 'dona')
    await membro(t, a, U.atendente, 'atendente')
    await membro(t, a, U.cozinha, 'cozinha')
    await membro(t, b, U.donaB, 'dona')
    const { rows } = await t.db.query<{ id: string }>(`insert into conversations (restaurant_id, phone) values ($1, '5573999990000') returning id`, [a])
    await t.db.query(`insert into messages (conversation_id, direction, text) values ($1, 'client', 'oi')`, [rows[0].id])
    await t.db.query(`insert into knowledge (restaurant_id, data) values ($1, '{}'), ($2, '{}')`, [a, b])
  })

  it('membro ativo lê o próprio restaurante e não lê o outro', async () => {
    await t.as(U.dona)
    const { rows } = await t.db.query<{ id: string }>('select id from restaurants')
    expect(rows.map((r) => r.id)).toEqual([a])
    const k = await t.db.query<{ restaurant_id: string }>('select restaurant_id from knowledge')
    expect(k.rows.map((r) => r.restaurant_id)).toEqual([a])
  })

  it('members_public não expõe o PIN e mostra só a equipe do mesmo restaurante', async () => {
    await t.as(U.atendente)
    const res = await t.db.query<Record<string, unknown>>('select * from members_public')
    expect(res.fields.map((f) => f.name)).not.toContain('pin_hash')
    expect(res.fields.map((f) => f.name)).not.toContain('pin_failures')
    expect(res.rows).toHaveLength(3)
    expect(res.rows.every((r) => r.restaurant_id === a)).toBe(true)
    const direto = await t.db.query('select * from members').then((r) => r.rows, () => [])
    expect(direto).toHaveLength(0)
  })

  it('atendente lê conversas e mensagens de A; cozinha não lê nenhuma', async () => {
    await t.as(U.atendente)
    expect((await t.db.query('select * from conversations')).rows).toHaveLength(1)
    expect((await t.db.query('select * from messages')).rows).toHaveLength(1)
    await t.as(U.cozinha)
    expect((await t.db.query('select * from conversations')).rows).toHaveLength(0)
    expect((await t.db.query('select * from messages')).rows).toHaveLength(0)
    await t.as(U.donaB)
    expect((await t.db.query('select * from conversations')).rows).toHaveLength(0)
  })

  it('membro desativado deixa de ler o restaurante', async () => {
    await t.db.query(`update members set active = false where user_id = $1`, [U.atendente])
    await t.as(U.atendente)
    expect((await t.db.query('select * from restaurants')).rows).toHaveLength(0)
    expect((await t.db.query('select * from members_public')).rows).toHaveLength(0)
    expect((await t.db.query('select * from conversations')).rows).toHaveLength(0)
  })

  it('ninguém autenticado ou anônimo lê restaurant_secrets', async () => {
    for (const who of [U.dona, null]) {
      await t.as(who)
      const rows = await t.db.query('select * from restaurant_secrets').then((r) => r.rows, () => [])
      expect(rows).toHaveLength(0)
    }
    await t.as(null)
    expect(await t.db.query('select * from restaurants').then((r) => r.rows, () => [])).toHaveLength(0)
  })

  it('restaurants não tem mais instance_token; o token fica em restaurant_secrets', async () => {
    const cols = await t.db.query<{ column_name: string }>(
      `select column_name from information_schema.columns where table_schema = 'public' and table_name = 'restaurants'`)
    expect(cols.rows.map((c) => c.column_name)).not.toContain('instance_token')
    const s = await t.db.query<{ instance_token: string }>('select instance_token from restaurant_secrets where restaurant_id = $1', [a])
    expect(s.rows[0].instance_token).toBe('tok-inst-a')
  })

  it('cada restaurante ganha um código único de 6 caracteres do alfabeto', async () => {
    const { rows } = await t.db.query<{ code: string }>('select code from restaurants')
    expect(rows).toHaveLength(2)
    for (const r of rows) expect(r.code).toMatch(ALFABETO)
    expect(rows[0].code).not.toBe(rows[1].code)
    await expect(t.db.query(`update restaurants set code = 'abc' where id = $1`, [a])).rejects.toThrow()
  })

  it('função do membro só aceita os valores da lista', async () => {
    await expect(membro(t, a, '00000000-0000-0000-0000-0000000000ee', 'chefe')).rejects.toThrow()
  })
})
