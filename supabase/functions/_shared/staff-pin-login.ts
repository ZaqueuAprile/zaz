// Regras da função staff-pin-login (sem JWT): lista quem entra por PIN e troca PIN certo por um magiclink.
import type { HttpResult } from './http.ts'
import { pinLogin, staffEmail, type StaffStore } from './staff.ts'

export interface PinLoginOps {
  /** {id, name} dos membros ativos do restaurante que têm PIN. */
  pinMembers(restaurantId: string): Promise<Array<{ id: string; name: string }>>
  /** hashed_token de auth.admin.generateLink({type: 'magiclink', email}). */
  magicLinkHash(email: string): Promise<string>
}

const badRequest: HttpResult = { status: 400, body: { error: 'invalid_request' } }

/**
 * `{code, list: true}` ou `{code, memberId}` (sem pin) -> `{members: [{id, name}]}`.
 * `{code, memberId, pin}` -> `{token_hash}`; o app troca por sessão com verifyOtp({token_hash, type: 'magiclink'}).
 * Erros: 401 invalid, 423 locked / restaurant_locked.
 */
export async function staffPinLogin(store: StaffStore, ops: PinLoginOps, body: unknown, now: Date): Promise<HttpResult> {
  if (!body || typeof body !== 'object') return badRequest
  const b = body as Record<string, unknown>
  const code = typeof b.code === 'string' ? b.code.trim().toUpperCase() : ''
  if (!code) return badRequest

  if (b.pin === undefined) {
    if (b.list !== true && typeof b.memberId !== 'string') return badRequest
    const restaurant = await store.restaurantByCode(code)
    if (!restaurant) return { status: 401, body: { error: 'invalid' } }
    return { status: 200, body: { members: await ops.pinMembers(restaurant.id) } }
  }

  if (typeof b.memberId !== 'string' || typeof b.pin !== 'string') return badRequest
  const result = await pinLogin(store, { code, memberId: b.memberId, pin: b.pin }, now)
  if (!result.ok) return { status: result.reason === 'invalid' ? 401 : 423, body: { error: result.reason } }
  return { status: 200, body: { token_hash: await ops.magicLinkHash(staffEmail(result.memberId)) } }
}
