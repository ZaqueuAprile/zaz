import { describe, expect, it } from 'vitest'
import { hashPin } from './pin.ts'
import { canManage, pinLogin, type Member, type StaffStore } from './staff.ts'

describe('canManage', () => {
  it('regras por papel', () => {
    expect(canManage('gerente', 'gerente')).toBe(false)
    expect(canManage('gerente', 'atendente')).toBe(true)
    expect(canManage('gerente', 'cozinha')).toBe(true)
    expect(canManage('gerente', 'dona')).toBe(false)
    expect(canManage('suporte', 'dona')).toBe(true)
    expect(canManage('dona', 'gerente')).toBe(true)
    expect(canManage('atendente', 'cozinha')).toBe(false)
    expect(canManage('cozinha', 'atendente')).toBe(false)
  })
})

const NOW = new Date('2026-12-08T12:00:00Z')

async function setup(over: Partial<Member> = {}, restaurantFailures = 0) {
  const m: Member = {
    id: 'm1', restaurantId: 'r1', role: 'atendente', active: true,
    pinHash: await hashPin('123456'), pinFailures: 0, pinLockedUntil: null, ...over,
  }
  const calls = { locks: [] as Array<[string, Date]>, resets: [] as string[], failures: 0 }
  let rf = restaurantFailures
  const store: StaffStore = {
    member: async (id) => (id === m.id ? m : null),
    restaurantByCode: async (c) => (c === 'ABC' ? { id: 'r1' } : null),
    recentFailures: async () => rf,
    recordFailure: async () => { calls.failures++; rf++; return ++m.pinFailures },
    resetFailures: async (id) => { calls.resets.push(id); m.pinFailures = 0 },
    lock: async (id, until) => { calls.locks.push([id, until]); m.pinLockedUntil = until; m.pinFailures = 0 },
  }
  return { m, store, calls }
}
const login = (store: StaffStore, pin: string, now = NOW) =>
  pinLogin(store, { code: 'ABC', memberId: 'm1', pin }, now)

describe('pinLogin', () => {
  it('PIN certo -> ok e zera falhas', async () => {
    const { store, calls } = await setup({ pinFailures: 3 })
    expect(await login(store, '123456')).toEqual({ ok: true, memberId: 'm1' })
    expect(calls.resets).toEqual(['m1'])
  })
  it('5º erro seguido trava por 15 min e próxima tentativa é locked', async () => {
    const { store, calls } = await setup()
    for (let i = 0; i < 4; i++) {
      expect(await login(store, '000000')).toEqual({ ok: false, reason: 'invalid' })
    }
    expect(calls.locks).toHaveLength(0)
    expect(await login(store, '000000')).toEqual({ ok: false, reason: 'invalid' })
    expect(calls.locks).toEqual([['m1', new Date(NOW.getTime() + 15 * 60_000)]])
    expect(await login(store, '123456')).toEqual({ ok: false, reason: 'locked' })
  })
  it('decide o bloqueio pela contagem que o banco devolve (palpites em paralelo)', async () => {
    const { store, calls } = await setup()
    // O membro lido está desatualizado (0 falhas), mas outros palpites em paralelo já somaram 4 no banco.
    const stale = { ...(await store.member('m1'))! }
    const s: StaffStore = { ...store, member: async () => stale, recordFailure: async () => 5 }
    expect(await login(s, '000000')).toEqual({ ok: false, reason: 'invalid' })
    expect(calls.locks).toEqual([['m1', new Date(NOW.getTime() + 15 * 60_000)]])
  })
  it('após o prazo do bloqueio volta a aceitar', async () => {
    const { store } = await setup({ pinLockedUntil: new Date(NOW.getTime() - 1) })
    expect((await login(store, '123456')).ok).toBe(true)
  })
  it('mais de 20 falhas no restaurante -> restaurant_locked', async () => {
    const { store } = await setup({}, 21)
    expect(await login(store, '123456')).toEqual({ ok: false, reason: 'restaurant_locked' })
  })
  it('20 falhas ainda não bloqueia', async () => {
    const { store } = await setup({}, 20)
    expect((await login(store, '123456')).ok).toBe(true)
  })
  it('código desconhecido, outro restaurante, inativo, sem hash -> invalid', async () => {
    const a = await setup()
    expect(await pinLogin(a.store, { code: 'XXX', memberId: 'm1', pin: '123456' }, NOW)).toEqual({ ok: false, reason: 'invalid' })
    const b = await setup({ restaurantId: 'r2' })
    expect(await login(b.store, '123456')).toEqual({ ok: false, reason: 'invalid' })
    const c = await setup({ active: false })
    expect(await login(c.store, '123456')).toEqual({ ok: false, reason: 'invalid' })
    const d = await setup({ pinHash: null })
    expect(await login(d.store, '123456')).toEqual({ ok: false, reason: 'invalid' })
    const e = await setup()
    expect(await pinLogin(e.store, { code: 'ABC', memberId: 'nope', pin: '123456' }, NOW)).toEqual({ ok: false, reason: 'invalid' })
  })
})
