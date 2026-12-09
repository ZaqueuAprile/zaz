import type { SupabaseClient } from '@supabase/supabase-js'
import { describe, expect, it } from 'vitest'
import { FakeSupabase } from './fake-supabase.ts'
import { HttpError } from './http.ts'
import { createPinLoginOps, createStaffAdminOps, createStaffStore } from './staff-supabase.ts'

const NOW = new Date('2026-12-08T12:00:00Z')
const R1 = '11111111-1111-4111-8111-111111111111'
const R2 = '22222222-2222-4222-8222-222222222222'
const M1 = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
const M2 = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'
const ago = (min: number) => new Date(NOW.getTime() - min * 60_000).toISOString()
const client = (f: FakeSupabase) => f as unknown as SupabaseClient

function fake() {
  const f = new FakeSupabase()
  f.tables.restaurants = [{ id: R1, code: 'ABC234' }, { id: R2, code: 'XYZ789' }]
  f.tables.members = [
    {
      id: M1, restaurant_id: R1, user_id: 'u1', role: 'atendente', name: 'Ana', active: true,
      pin_hash: 'pbkdf2$1$a$b', pin_failures: 3, pin_locked_until: null,
    },
    {
      id: M2, restaurant_id: R1, user_id: 'u2', role: 'dona', name: 'Bia', active: true,
      pin_hash: null, pin_failures: 0, pin_locked_until: '2026-12-08T12:10:00.000Z',
    },
  ]
  f.tables.pin_attempts = []
  return f
}

describe('createStaffStore (StaffStore real contra cliente falso)', () => {
  it('recentFailures conta só os últimos 15 min do restaurante', async () => {
    const f = fake()
    f.tables.pin_attempts = [
      { id: 1, restaurant_id: R1, at: ago(1) },
      { id: 2, restaurant_id: R1, at: ago(14) },
      { id: 3, restaurant_id: R1, at: ago(16) },
      { id: 4, restaurant_id: R2, at: ago(2) },
    ]
    const store = createStaffStore(client(f), () => NOW)
    expect(await store.recentFailures(R1, 15 * 60_000)).toBe(2)
    expect(await store.recentFailures(R2, 15 * 60_000)).toBe(1)
  })

  it('lock grava pin_locked_until e zera pin_failures', async () => {
    const f = fake()
    const until = new Date('2026-12-08T12:15:00Z')
    await createStaffStore(client(f), () => NOW).lock(M1, until)
    const m = f.tables.members[0]
    expect(m.pin_locked_until).toBe('2026-12-08T12:15:00.000Z')
    expect(m.pin_failures).toBe(0)
    expect(f.tables.members[1].pin_locked_until).toBe('2026-12-08T12:10:00.000Z')
  })

  it('resetFailures zera pin_failures só do membro', async () => {
    const f = fake()
    f.tables.members[1].pin_failures = 2
    await createStaffStore(client(f), () => NOW).resetFailures(M1)
    expect(f.tables.members[0].pin_failures).toBe(0)
    expect(f.tables.members[1].pin_failures).toBe(2)
  })

  it('recordFailure chama record_pin_failure e devolve a nova contagem', async () => {
    const f = fake()
    f.rpcHandlers.record_pin_failure = () => ({ data: 4, error: null })
    expect(await createStaffStore(client(f), () => NOW).recordFailure(R1, M1)).toBe(4)
    expect(f.rpcCalls).toEqual([{ fn: 'record_pin_failure', args: { rid: R1, member_id: M1 } }])
  })

  it('member converte a linha; id desconhecido ou que não é uuid -> null', async () => {
    const f = fake()
    const store = createStaffStore(client(f), () => NOW)
    expect(await store.member(M2)).toEqual({
      id: M2, restaurantId: R1, role: 'dona', active: true, pinHash: null, pinFailures: 0,
      pinLockedUntil: new Date('2026-12-08T12:10:00Z'),
    })
    expect((await store.member(M1))?.pinHash).toBe('pbkdf2$1$a$b')
    expect(await store.member('cccccccc-cccc-4ccc-8ccc-cccccccccccc')).toBeNull()
    const before = f.log.length
    expect(await store.member('nope')).toBeNull()
    expect(f.log.length).toBe(before)
  })

  it('restaurantByCode acha pelo código', async () => {
    const store = createStaffStore(client(fake()), () => NOW)
    expect(await store.restaurantByCode('XYZ789')).toEqual({ id: R2 })
    expect(await store.restaurantByCode('QQQQQQ')).toBeNull()
  })

  it('erro do banco vira exceção', async () => {
    const f = fake()
    await expect(createStaffStore(client(f), () => NOW).recordFailure(R1, M1)).rejects.toThrow(/record_pin_failure/)
  })
})

describe('createPinLoginOps', () => {
  it('pinMembers lista só {id, name} dos ativos com PIN, do restaurante', async () => {
    const f = fake()
    f.tables.members.push(
      { id: 'm3', restaurant_id: R1, role: 'cozinha', name: 'Caio', active: false, pin_hash: 'h' },
      { id: 'm4', restaurant_id: R2, role: 'cozinha', name: 'Duda', active: true, pin_hash: 'h' },
      { id: 'm5', restaurant_id: R1, role: 'cozinha', name: 'Abel', active: true, pin_hash: 'h' },
    )
    expect(await createPinLoginOps(client(f)).pinMembers(R1)).toEqual([{ id: 'm5', name: 'Abel' }, { id: M1, name: 'Ana' }])
  })

  it('magicLinkHash gera magiclink para o e-mail e devolve hashed_token', async () => {
    const f = fake()
    expect(await createPinLoginOps(client(f)).magicLinkHash('staff-x@hub.aprile.invalid')).toBe('hashed-xyz')
    expect(f.authCalls).toEqual([{ fn: 'generateLink', args: [{ type: 'magiclink', email: 'staff-x@hub.aprile.invalid' }] }])
  })
})

describe('createStaffAdminOps', () => {
  it('userFromJwt devolve o id do usuário ou null', async () => {
    const f = fake()
    const ops = createStaffAdminOps(client(f))
    expect(await ops.userFromJwt('bad')).toBeNull()
    f.authResults.getUser = { data: { user: { id: 'u9' } }, error: null }
    expect(await ops.userFromJwt('good')).toBe('u9')
    expect(f.authCalls.map((c) => c.args[0])).toEqual(['bad', 'good'])
  })

  it('activeRole só considera membro ativo daquele restaurante', async () => {
    const f = fake()
    const ops = createStaffAdminOps(client(f))
    expect(await ops.activeRole(R1, 'u2')).toBe('dona')
    expect(await ops.activeRole(R2, 'u2')).toBeNull()
    f.tables.members[1].active = false
    expect(await ops.activeRole(R1, 'u2')).toBeNull()
    expect(await ops.activeRole('nope', 'u2')).toBeNull()
  })

  it('memberById, insertMember, updateMember e deleteMember', async () => {
    const f = fake()
    const ops = createStaffAdminOps(client(f))
    expect(await ops.memberById(M1)).toEqual({ id: M1, restaurantId: R1, userId: 'u1', role: 'atendente' })
    expect(await ops.memberById('nope')).toBeNull()

    const id = await ops.insertMember({ restaurantId: R2, userId: null, name: 'Eva', phone: '5573', role: 'cozinha', email: null, pinHash: 'h' })
    expect(f.tables.members.at(-1)).toEqual({
      id, restaurant_id: R2, user_id: null, name: 'Eva', phone: '5573', role: 'cozinha', email: null, pin_hash: 'h',
    })

    await ops.updateMember(id, { userId: 'u7', role: 'atendente', active: false, pinHash: 'h2', name: 'Eva S', phone: null })
    expect(f.tables.members.at(-1)).toMatchObject({
      user_id: 'u7', role: 'atendente', active: false, pin_hash: 'h2', name: 'Eva S', phone: null,
    })
    await ops.updateMember(id, { pinFailures: 0, pinLockedUntil: null })
    expect(f.log.at(-1)!.payload).toEqual({ pin_failures: 0, pin_locked_until: null })
    await ops.updateMember(id, { name: 'Só nome' })
    expect(f.log.at(-1)!.payload).toEqual({ name: 'Só nome' })

    await ops.deleteMember(id)
    expect(f.tables.members.find((m) => m.id === id)).toBeUndefined()
  })

  it('userIdByEmail chama auth_user_id_by_email e devolve o id ou null', async () => {
    const f = fake()
    f.rpcHandlers.auth_user_id_by_email = (a) => ({ data: a.p_email === 'g@x.com' ? 'u-existing' : null, error: null })
    const ops = createStaffAdminOps(client(f))
    expect(await ops.userIdByEmail('g@x.com')).toBe('u-existing')
    expect(await ops.userIdByEmail('outro@x.com')).toBeNull()
    expect(f.rpcCalls[0]).toEqual({ fn: 'auth_user_id_by_email', args: { p_email: 'g@x.com' } })
  })

  it('isMember vê qualquer linha (ativa ou não) do usuário no restaurante', async () => {
    const f = fake()
    const ops = createStaffAdminOps(client(f))
    f.tables.members[1].active = false
    expect(await ops.isMember(R1, 'u2')).toBe(true)
    expect(await ops.isMember(R2, 'u2')).toBe(false)
  })

  it('insertMember: violação de unique (restaurante, usuário) vira 409 already_member', async () => {
    const f = fake()
    const row = { restaurantId: R1, userId: 'u2', name: 'Bia', phone: null, role: 'gerente' as const, email: 'b@x.com', pinHash: null }
    const ops = createStaffAdminOps(client(f))
    f.failNext = { table: 'members', error: {
      message: 'duplicate key value violates unique constraint "members_restaurant_id_user_id_key"', code: '23505' } }
    await expect(ops.insertMember(row)).rejects.toEqual(new HttpError(409, 'already_member'))
  })

  it('insertMember: outra violação de unique não vira already_member', async () => {
    const f = fake()
    f.failNext = { table: 'members', error: { message: 'duplicate key value violates unique constraint "members_pkey"', code: '23505' } }
    const err = await createStaffAdminOps(client(f)).insertMember({
      restaurantId: R1, userId: 'u2', name: 'Bia', phone: null, role: 'gerente', email: 'b@x.com', pinHash: null,
    }).catch((e: unknown) => e)
    expect(err).not.toBeInstanceOf(HttpError)
    expect(String(err)).toMatch(/members_pkey/)
  })

  it('inviteUser convida por e-mail; e-mail já cadastrado vira 409 email_exists', async () => {
    const f = fake()
    const ops = createStaffAdminOps(client(f))
    expect(await ops.inviteUser('dona@x.com')).toBe('u-invited')
    expect(f.authCalls[0]).toMatchObject({ fn: 'inviteUserByEmail', args: ['dona@x.com', undefined] })
    f.authResults.inviteUserByEmail = { data: { user: null }, error: { message: 'already', code: 'email_exists' } }
    await expect(ops.inviteUser('dona@x.com')).rejects.toEqual(new HttpError(409, 'email_exists'))
  })

  it('createPinUser cria usuário confirmado com o e-mail sintético', async () => {
    const f = fake()
    expect(await createStaffAdminOps(client(f)).createPinUser('staff-1@hub.aprile.invalid')).toBe('u-created')
    expect(f.authCalls).toEqual([{ fn: 'createUser', args: [{ email: 'staff-1@hub.aprile.invalid', email_confirm: true }] }])
  })
})
