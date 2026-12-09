import { describe, expect, it } from 'vitest'
import { HttpError } from './http.ts'
import { verifyPin } from './pin.ts'
import { staffAdmin, type AdminMember, type MemberPatch, type NewMember, type StaffAdminOps } from './staff-admin.ts'
import type { Role } from './staff.ts'

const R1 = '11111111-1111-4111-8111-111111111111'
const R2 = '22222222-2222-4222-8222-222222222222'

type Row = AdminMember & Partial<NewMember> & { active: boolean; pinHash?: string | null; name?: string; phone?: string | null }

function setup(callerRole: Role | null = 'dona') {
  const members: Row[] = []
  let seq = 0
  const calls: string[] = []
  const fail = { invite: null as Error | null, create: null as Error | null }
  const authUsers: Record<string, string> = {}
  const add = (r: Partial<Row> & { role: Role }) => {
    const row: Row = { id: `00000000-0000-4000-8000-${String(++seq).padStart(12, '0')}`, restaurantId: R1, userId: null, active: true, ...r }
    members.push(row)
    return row
  }
  if (callerRole) add({ userId: 'caller', role: callerRole })
  const ops: StaffAdminOps = {
    userFromJwt: async (jwt) => (jwt === 'good' ? 'caller' : null),
    activeRole: async (rid, uid) => members.find((m) => m.restaurantId === rid && m.userId === uid && m.active)?.role ?? null,
    memberById: async (id) => {
      const m = members.find((x) => x.id === id)
      return m ? { id: m.id, restaurantId: m.restaurantId, userId: m.userId, role: m.role } : null
    },
    insertMember: async (n) => add({ ...n }).id,
    userIdByEmail: async (email) => { calls.push(`lookup ${email}`); return authUsers[email] ?? null },
    isMember: async (rid, uid) => members.some((m) => m.restaurantId === rid && m.userId === uid),
    updateMember: async (id, p: MemberPatch) => {
      calls.push(`update ${Object.keys(p).sort().join(',')}`)
      Object.assign(members.find((x) => x.id === id)!, p)
    },
    deleteMember: async (id) => {
      calls.push('delete')
      members.splice(members.findIndex((x) => x.id === id), 1)
    },
    inviteUser: async (email) => {
      calls.push(`invite ${email}`)
      if (fail.invite) throw fail.invite
      return 'u-invited'
    },
    createPinUser: async (email) => {
      calls.push(`createUser ${email}`)
      if (fail.create) throw fail.create
      return 'u-created'
    },
  }
  const run = (body: unknown, auth: string | null = 'Bearer good') => staffAdmin(ops, auth, body)
  return { members, calls, fail, add, ops, run, authUsers }
}

const create = (o: Record<string, unknown> = {}) => ({
  action: 'create', restaurantId: R1, name: 'Ana', phone: '5573999990000', role: 'atendente', pin: '123456', ...o,
})

describe('staffAdmin: autenticação', () => {
  it('sem Authorization ou JWT inválido -> 401', async () => {
    const { run } = setup()
    expect(await run(create(), null)).toEqual({ status: 401, body: { error: 'unauthorized' } })
    expect(await run(create(), 'Bearer bad')).toEqual({ status: 401, body: { error: 'unauthorized' } })
  })
  it('ação desconhecida -> 400', async () => {
    const { run } = setup()
    expect((await run({ action: 'drop' })).status).toBe(400)
    expect((await run(null)).status).toBe(400)
  })
})

describe('staffAdmin: create', () => {
  it('atendente: cria membro com pin_hash, usuário Auth com e-mail sintético e liga user_id', async () => {
    const { run, members, calls } = setup('gerente')
    const res = await run(create())
    expect(res.status).toBe(201)
    const id = (res.body as { id: string }).id
    const m = members.find((x) => x.id === id)!
    expect(m).toMatchObject({ restaurantId: R1, name: 'Ana', phone: '5573999990000', role: 'atendente', userId: 'u-created' })
    expect(await verifyPin('123456', m.pinHash!)).toBe(true)
    expect(calls).toEqual([`createUser staff-${id}@hub.aprile.invalid`, 'update userId'])
  })

  it('gerente: convida por e-mail, sem PIN', async () => {
    const { run, members, calls } = setup('dona')
    const res = await run(create({ role: 'gerente', pin: undefined, email: 'g@x.com' }))
    expect(res.status).toBe(201)
    const m = members.find((x) => x.id === (res.body as { id: string }).id)!
    expect(m).toMatchObject({ role: 'gerente', email: 'g@x.com', pinHash: null, userId: 'u-invited' })
    expect(calls).toEqual(['lookup g@x.com', 'invite g@x.com', 'update userId'])
  })

  it('e-mail que já existe no Auth: liga o usuário existente, sem convite', async () => {
    const s = setup('dona')
    s.authUsers['g@x.com'] = 'u-existing'
    const res = await s.run(create({ role: 'suporte', pin: undefined, email: 'G@x.com' }))
    expect(res.status).toBe(201)
    expect(s.members.find((x) => x.id === (res.body as { id: string }).id)).toMatchObject({ role: 'suporte', userId: 'u-existing' })
    expect(s.calls).toEqual(['lookup g@x.com'])
  })

  it('usuário existente que já é membro do restaurante -> 409 already_member', async () => {
    const s = setup('dona')
    s.authUsers['g@x.com'] = 'u-existing'
    s.add({ role: 'gerente', userId: 'u-existing', active: false })
    expect(await s.run(create({ role: 'gerente', pin: undefined, email: 'g@x.com' }))).toEqual({ status: 409, body: { error: 'already_member' } })
    expect(s.members).toHaveLength(2)
  })

  it('403 quando não pode gerir a função alvo ou não é membro ativo do restaurante', async () => {
    expect((await setup('gerente').run(create({ role: 'gerente', pin: undefined, email: 'g@x.com' }))).status).toBe(403)
    expect((await setup('atendente').run(create())).status).toBe(403)
    expect((await setup('dona').run(create({ restaurantId: R2 }))).status).toBe(403)
    const s = setup('dona')
    s.members[0].active = false
    expect((await s.run(create())).status).toBe(403)
    expect(s.members).toHaveLength(1)
  })

  it('validação: PIN obrigatório e de 6 dígitos para atendente/cozinha; e-mail obrigatório para dona/gerente/suporte', async () => {
    const { run, members } = setup('dona')
    expect(await run(create({ pin: undefined }))).toEqual({ status: 400, body: { error: 'pin_required' } })
    expect(await run(create({ role: 'cozinha', pin: '12345' }))).toEqual({ status: 400, body: { error: 'invalid_pin' } })
    expect(await run(create({ role: 'suporte', pin: undefined }))).toEqual({ status: 400, body: { error: 'email_required' } })
    expect(await run(create({ role: 'dona', pin: undefined, email: 'não é email' }))).toEqual({ status: 400, body: { error: 'email_required' } })
    expect(await run(create({ role: 'gerente', email: 'g@x.com' }))).toEqual({ status: 400, body: { error: 'pin_not_allowed' } })
    expect(await run(create({ role: 'chef' }))).toEqual({ status: 400, body: { error: 'invalid_role' } })
    expect(await run(create({ name: '  ' }))).toEqual({ status: 400, body: { error: 'invalid_name' } })
    expect(await run(create({ restaurantId: 'x' }))).toEqual({ status: 400, body: { error: 'invalid_restaurant' } })
    expect(members).toHaveLength(1)
  })

  it('e-mail do domínio sintético dos PINs -> 400 invalid_email', async () => {
    const s = setup('dona')
    s.authUsers['staff-x@hub.aprile.invalid'] = 'u-pin'
    expect(await s.run(create({ role: 'gerente', pin: undefined, email: 'staff-x@HUB.Aprile.INVALID' })))
      .toEqual({ status: 400, body: { error: 'invalid_email' } })
    expect(await s.run(create({ email: 'staff-x@hub.aprile.invalid' }))).toEqual({ status: 400, body: { error: 'invalid_email' } })
    expect(s.members).toHaveLength(1)
    expect(s.calls).toEqual([])
  })

  it('falha no Auth desfaz o membro criado', async () => {
    const s = setup('dona')
    s.fail.create = new Error('boom')
    await expect(s.run(create())).rejects.toThrow('boom')
    s.fail.invite = new HttpError(409, 'email_exists')
    await expect(s.run(create({ role: 'gerente', pin: undefined, email: 'g@x.com' }))).rejects.toEqual(new HttpError(409, 'email_exists'))
    expect(s.members).toHaveLength(1)
    expect(s.calls.filter((c) => c === 'delete')).toHaveLength(2)
  })
})

describe('staffAdmin: update', () => {
  it('gerente atualiza atendente: nome, telefone, PIN, ativo, e troca para cozinha', async () => {
    const s = setup('gerente')
    const t = s.add({ role: 'atendente', userId: 'u5', pinHash: 'old' })
    const res = await s.run({ action: 'update', memberId: t.id, name: 'Novo', phone: null, pin: '654321', active: false, role: 'cozinha' })
    expect(res).toEqual({ status: 200, body: { ok: true } })
    expect(t).toMatchObject({ name: 'Novo', phone: null, active: false, role: 'cozinha', pinFailures: 0, pinLockedUntil: null })
    expect(await verifyPin('654321', t.pinHash!)).toBe(true)
  })

  it('403 quando a função atual ou a nova não pode ser gerida', async () => {
    const s = setup('gerente')
    const g = s.add({ role: 'gerente', userId: 'u5' })
    const a = s.add({ role: 'atendente', userId: 'u6' })
    expect((await s.run({ action: 'update', memberId: g.id, name: 'x' })).status).toBe(403)
    expect((await s.run({ action: 'update', memberId: a.id, role: 'gerente' })).status).toBe(403)
    expect(a.role).toBe('atendente')
  })

  it('ninguém muda a própria função', async () => {
    const s = setup('dona')
    expect(await s.run({ action: 'update', memberId: s.members[0].id, role: 'suporte' })).toEqual({ status: 403, body: { error: 'own_role' } })
    expect((await s.run({ action: 'update', memberId: s.members[0].id, role: 'dona', name: 'Eu' })).status).toBe(200)
  })

  it('PIN novo zera falhas e destrava; sem PIN novo não mexe', async () => {
    const s = setup('dona')
    const t = s.add({ role: 'cozinha', pinHash: 'old' })
    await s.run({ action: 'update', memberId: t.id, name: 'x' })
    expect(s.calls.at(-1)).toBe('update name')
    await s.run({ action: 'update', memberId: t.id, pin: '111222' })
    expect(s.calls.at(-1)).toBe('update pinFailures,pinHash,pinLockedUntil')
  })

  it('ninguém desativa a si mesmo', async () => {
    const s = setup('dona')
    expect(await s.run({ action: 'update', memberId: s.members[0].id, active: false })).toEqual({ status: 403, body: { error: 'self_change' } })
    expect(s.members[0].active).toBe(true)
    expect((await s.run({ action: 'update', memberId: s.members[0].id, active: true, name: 'Eu' })).status).toBe(200)
  })

  it('membro de outro restaurante -> 403; inexistente -> 404', async () => {
    const s = setup('dona')
    const o = s.add({ role: 'atendente', restaurantId: R2 })
    expect((await s.run({ action: 'update', memberId: o.id, name: 'x' })).status).toBe(403)
    expect((await s.run({ action: 'update', memberId: '99999999-9999-4999-8999-999999999999', name: 'x' })).status).toBe(404)
  })

  it('validação: PIN inválido, PIN para função de e-mail, troca entre PIN e e-mail, nada para mudar', async () => {
    const s = setup('dona')
    const a = s.add({ role: 'atendente' })
    const g = s.add({ role: 'gerente', userId: 'u5' })
    expect(await s.run({ action: 'update', memberId: a.id, pin: 'abc' })).toEqual({ status: 400, body: { error: 'invalid_pin' } })
    expect(await s.run({ action: 'update', memberId: g.id, pin: '123456' })).toEqual({ status: 400, body: { error: 'pin_not_allowed' } })
    expect(await s.run({ action: 'update', memberId: a.id, role: 'gerente' })).toEqual({ status: 400, body: { error: 'role_kind_change' } })
    expect(await s.run({ action: 'update', memberId: a.id })).toEqual({ status: 400, body: { error: 'nothing_to_update' } })
    expect(await s.run({ action: 'update', memberId: a.id, active: 'sim' })).toEqual({ status: 400, body: { error: 'invalid_active' } })
    expect(s.calls).toEqual([])
  })
})
