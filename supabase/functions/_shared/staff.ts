import { verifyPin } from './pin.ts'

export type Role = 'dona' | 'gerente' | 'atendente' | 'cozinha' | 'suporte'

export interface Member {
  id: string
  restaurantId: string
  role: Role
  active: boolean
  pinHash: string | null
  pinFailures: number
  pinLockedUntil: Date | null
}

export function canManage(actor: Role, target: Role): boolean {
  if (actor === 'dona' || actor === 'suporte') return true
  if (actor === 'gerente') return target === 'atendente' || target === 'cozinha'
  return false
}

export interface StaffStore {
  member(id: string): Promise<Member | null>
  restaurantByCode(code: string): Promise<{ id: string } | null>
  recentFailures(rid: string, sinceMs: number): Promise<number>
  /** Registra uma tentativa falha no restaurante e incrementa a contagem do membro. */
  recordFailure(rid: string, memberId: string): Promise<void>
  resetFailures(memberId: string): Promise<void>
  lock(memberId: string, until: Date): Promise<void>
}

export type PinLoginResult =
  | { ok: true; memberId: string }
  | { ok: false; reason: 'invalid' | 'locked' | 'restaurant_locked' }

const WINDOW_MS = 15 * 60_000
const MEMBER_MAX_FAILURES = 5
const RESTAURANT_MAX_FAILURES = 20

export async function pinLogin(
  store: StaffStore,
  input: { code: string; memberId: string; pin: string },
  now: Date,
): Promise<PinLoginResult> {
  const invalid = { ok: false, reason: 'invalid' } as const
  const restaurant = await store.restaurantByCode(input.code)
  if (!restaurant) return invalid
  const member = await store.member(input.memberId)
  if (!member || !member.active || member.restaurantId !== restaurant.id) return invalid

  const failures = await store.recentFailures(restaurant.id, WINDOW_MS)
  if (failures > RESTAURANT_MAX_FAILURES) return { ok: false, reason: 'restaurant_locked' }
  if (member.pinLockedUntil && member.pinLockedUntil.getTime() > now.getTime()) {
    return { ok: false, reason: 'locked' }
  }
  if (!member.pinHash) return invalid

  if (await verifyPin(input.pin, member.pinHash)) {
    await store.resetFailures(member.id)
    return { ok: true, memberId: member.id }
  }
  const consecutive = member.pinFailures + 1
  await store.recordFailure(restaurant.id, member.id)
  if (consecutive >= MEMBER_MAX_FAILURES) {
    await store.lock(member.id, new Date(now.getTime() + WINDOW_MS))
  }
  return invalid
}
