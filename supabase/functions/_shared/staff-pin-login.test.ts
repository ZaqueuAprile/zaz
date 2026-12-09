import { describe, expect, it } from 'vitest'
import { hashPin } from './pin.ts'
import type { Member, StaffStore } from './staff.ts'
import { staffPinLogin, type PinLoginOps } from './staff-pin-login.ts'

const NOW = new Date('2026-12-08T12:00:00Z')

async function setup(over: Partial<Member> = {}, restaurantFailures = 0) {
  const m: Member = {
    id: 'm1', restaurantId: 'r1', role: 'atendente', active: true,
    pinHash: await hashPin('123456'), pinFailures: 0, pinLockedUntil: null, ...over,
  }
  const store: StaffStore = {
    member: async (id) => (id === m.id ? m : null),
    restaurantByCode: async (c) => (c === 'ABC234' ? { id: 'r1' } : null),
    recentFailures: async () => restaurantFailures,
    recordFailure: async () => ++m.pinFailures,
    resetFailures: async () => { m.pinFailures = 0 },
    lock: async (_id, until) => { m.pinLockedUntil = until; m.pinFailures = 0 },
  }
  const links: string[] = []
  const ops: PinLoginOps = {
    pinMembers: async (rid) => (rid === 'r1' ? [{ id: 'm1', name: 'Ana' }] : []),
    magicLinkHash: async (email) => { links.push(email); return 'th-1' },
  }
  return { m, links, run: (body: unknown) => staffPinLogin(store, ops, body, NOW) }
}

describe('staffPinLogin', () => {
  it('lista {id, name} com {code, list:true} ou {code, memberId}; código normalizado', async () => {
    const { run } = await setup()
    const ok = { status: 200, body: { members: [{ id: 'm1', name: 'Ana' }] } }
    expect(await run({ code: 'ABC234', list: true })).toEqual(ok)
    expect(await run({ code: ' abc234 ', memberId: 'm1' })).toEqual(ok)
    expect(await run({ code: 'NOPE00', list: true })).toEqual({ status: 401, body: { error: 'invalid' } })
  })

  it('PIN certo -> token_hash do magiclink do e-mail sintético', async () => {
    const { run, links } = await setup()
    expect(await run({ code: 'ABC234', memberId: 'm1', pin: '123456' })).toEqual({ status: 200, body: { token_hash: 'th-1' } })
    expect(links).toEqual(['staff-m1@hub.aprile.invalid'])
  })

  it('PIN errado -> 401 invalid; travado -> 423 locked; restaurante -> 423 restaurant_locked', async () => {
    const a = await setup()
    expect(await a.run({ code: 'ABC234', memberId: 'm1', pin: '000000' })).toEqual({ status: 401, body: { error: 'invalid' } })
    const b = await setup({ pinLockedUntil: new Date(NOW.getTime() + 1) })
    expect(await b.run({ code: 'ABC234', memberId: 'm1', pin: '123456' })).toEqual({ status: 423, body: { error: 'locked' } })
    const c = await setup({}, 21)
    expect(await c.run({ code: 'ABC234', memberId: 'm1', pin: '123456' })).toEqual({ status: 423, body: { error: 'restaurant_locked' } })
    expect(a.links).toEqual([])
  })

  it('corpo inválido -> 400', async () => {
    const { run } = await setup()
    expect(await run(null)).toEqual({ status: 400, body: { error: 'invalid_request' } })
    expect(await run({ list: true })).toEqual({ status: 400, body: { error: 'invalid_request' } })
    expect(await run({ code: 'ABC234', memberId: 1, pin: '123456' })).toEqual({ status: 400, body: { error: 'invalid_request' } })
    expect(await run({ code: 'ABC234', pin: '123456' })).toEqual({ status: 400, body: { error: 'invalid_request' } })
  })
})
