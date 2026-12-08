import { beforeEach, describe, expect, it } from 'vitest'
import { createTestDb } from './db-test.ts'

type Db = Awaited<ReturnType<typeof createTestDb>>

describe('record_pin_failure', () => {
  let t: Db
  let a: string
  let b: string
  let m: string

  beforeEach(async () => {
    t = await createTestDb()
    const ins = async (name: string) => (await t.db.query<{ id: string }>(
      `insert into restaurants (name, instance, team_phone) values ($1, $1, '557300000000') returning id`, [name])).rows[0].id
    a = await ins('A')
    b = await ins('B')
    m = (await t.db.query<{ id: string }>(
      `insert into members (restaurant_id, role, name, pin_hash) values ($1, 'atendente', 'Ana', 'h') returning id`, [a])).rows[0].id
  })

  const call = (rid: string, mid: string) =>
    t.db.query<{ n: number }>('select public.record_pin_failure($1, $2) as n', [rid, mid]).then((r) => r.rows[0].n)

  it('registra a tentativa no restaurante e devolve a contagem incrementada', async () => {
    expect(await call(a, m)).toBe(1)
    expect(await call(a, m)).toBe(2)
    expect((await t.db.query<{ pin_failures: number }>('select pin_failures from members where id = $1', [m])).rows[0].pin_failures).toBe(2)
    expect((await t.db.query('select * from pin_attempts where restaurant_id = $1', [a])).rows).toHaveLength(2)
  })

  it('membro de outro restaurante não é incrementado (conta só a tentativa)', async () => {
    expect(await call(b, m)).toBe(0)
    expect((await t.db.query<{ pin_failures: number }>('select pin_failures from members where id = $1', [m])).rows[0].pin_failures).toBe(0)
    expect((await t.db.query('select * from pin_attempts where restaurant_id = $1', [b])).rows).toHaveLength(1)
  })

  it('anon e authenticated não podem executar', async () => {
    for (const who of ['00000000-0000-0000-0000-00000000000a', null]) {
      await t.as(who)
      await expect(call(a, m)).rejects.toThrow(/permission denied/)
    }
  })
})

describe('auth_user_id_by_email', () => {
  it('acha o usuário pelo e-mail sem diferenciar maiúsculas; senão null; só o servidor executa', async () => {
    const t = await createTestDb()
    const id = '00000000-0000-0000-0000-0000000000e1'
    await t.db.query(`insert into auth.users (id, email) values ($1, 'Ana@X.com')`, [id])
    const find = (e: string) =>
      t.db.query<{ id: string | null }>('select public.auth_user_id_by_email($1) as id', [e]).then((r) => r.rows[0].id)
    expect(await find('ana@x.com')).toBe(id)
    expect(await find('outra@x.com')).toBeNull()
    for (const who of [id, null]) {
      await t.as(who)
      await expect(find('ana@x.com')).rejects.toThrow(/permission denied/)
    }
  })
})

it('service_role tem execute explícito nas duas funções', async () => {
  const t = await createTestDb()
  const { rows } = await t.db.query<{ a: boolean; b: boolean }>(`select
    has_function_privilege('service_role', 'public.record_pin_failure(uuid, uuid)', 'execute') as a,
    has_function_privilege('service_role', 'public.auth_user_id_by_email(text)', 'execute') as b`)
  expect(rows[0]).toEqual({ a: true, b: true })
})

it('o unique (restaurant_id, user_id) de members se chama members_restaurant_id_user_id_key', async () => {
  const t = await createTestDb()
  const { rows } = await t.db.query<{ conname: string }>(
    `select conname from pg_constraint where conrelid = 'public.members'::regclass and contype = 'u'`)
  expect(rows.map((r) => r.conname)).toContain('members_restaurant_id_user_id_key')
})
