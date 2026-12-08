// Regras da função staff-admin (com JWT): criar e atualizar membros da equipe.
import type { HttpResult } from './http.ts'
import { hashPin, isValidPin } from './pin.ts'
import { canManage, staffEmail, type Role } from './staff.ts'

export interface AdminMember {
  id: string
  restaurantId: string
  userId: string | null
  role: Role
}

export interface NewMember {
  restaurantId: string
  userId: string | null
  name: string
  phone: string | null
  role: Role
  email: string | null
  pinHash: string | null
}

export type MemberPatch = Partial<{
  userId: string
  role: Role
  name: string
  phone: string | null
  pinHash: string
  pinFailures: number
  pinLockedUntil: null
  active: boolean
}>

export interface StaffAdminOps {
  /** Id do usuário dono do JWT, ou null se o token não vale. */
  userFromJwt(jwt: string): Promise<string | null>
  /** Função do usuário como membro ativo do restaurante, ou null. */
  activeRole(restaurantId: string, userId: string): Promise<Role | null>
  memberById(id: string): Promise<AdminMember | null>
  /** Insere o membro; se o usuário já é membro do restaurante, lança HttpError(409, 'already_member'). */
  insertMember(m: NewMember): Promise<string>
  /** Id do usuário Auth com este e-mail, ou null. */
  userIdByEmail(email: string): Promise<string | null>
  /** O usuário tem linha (ativa ou não) em members neste restaurante? */
  isMember(restaurantId: string, userId: string): Promise<boolean>
  updateMember(id: string, patch: MemberPatch): Promise<void>
  deleteMember(id: string): Promise<void>
  /** Convida por e-mail (auth.admin.inviteUserByEmail) e devolve o id do usuário. */
  inviteUser(email: string): Promise<string>
  /** Cria o usuário Auth (confirmado) de quem entra por PIN e devolve o id. */
  createPinUser(email: string): Promise<string>
}

const ROLES: readonly Role[] = ['dona', 'gerente', 'atendente', 'cozinha', 'suporte']
/** Atendente e cozinha entram por PIN; as demais funções entram por e-mail. */
const PIN_ROLES: readonly Role[] = ['atendente', 'cozinha']
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/
/** Domínio dos e-mails sintéticos de quem entra por PIN (ver staffEmail). */
const SYNTHETIC_DOMAIN = '@hub.aprile.invalid'

const isRole = (v: unknown): v is Role => ROLES.includes(v as Role)
const isPinRole = (r: Role) => PIN_ROLES.includes(r)
const fail = (status: number, error: string): HttpResult => ({ status, body: { error } })
const forbidden = fail(403, 'forbidden')

type Body = Record<string, unknown>

export async function staffAdmin(ops: StaffAdminOps, authorization: string | null, body: unknown): Promise<HttpResult> {
  const jwt = (authorization ?? '').replace(/^Bearer\s+/i, '').trim()
  const caller = jwt ? await ops.userFromJwt(jwt) : null
  if (!caller) return fail(401, 'unauthorized')
  if (!body || typeof body !== 'object') return fail(400, 'invalid_request')
  const b = body as Body
  if (b.action === 'create') return create(ops, caller, b)
  if (b.action === 'update') return update(ops, caller, b)
  return fail(400, 'invalid_action')
}

const validName = (v: unknown) => typeof v === 'string' && v.trim() !== ''
const validPhone = (v: unknown) => v === undefined || v === null || typeof v === 'string'

async function create(ops: StaffAdminOps, caller: string, b: Body): Promise<HttpResult> {
  if (typeof b.restaurantId !== 'string' || !UUID.test(b.restaurantId)) return fail(400, 'invalid_restaurant')
  if (!isRole(b.role)) return fail(400, 'invalid_role')
  if (!validName(b.name)) return fail(400, 'invalid_name')
  if (!validPhone(b.phone)) return fail(400, 'invalid_phone')
  // Nunca ligar um usuário de PIN a uma função de e-mail (nem reaproveitar o domínio sintético).
  if (typeof b.email === 'string' && b.email.trim().toLowerCase().endsWith(SYNTHETIC_DOMAIN)) return fail(400, 'invalid_email')
  const restaurantId = b.restaurantId
  const role = b.role

  const callerRole = await ops.activeRole(restaurantId, caller)
  if (!callerRole || !canManage(callerRole, role)) return forbidden

  const email = typeof b.email === 'string' && EMAIL.test(b.email.trim()) ? b.email.trim().toLowerCase() : null
  let pinHash: string | null = null
  if (isPinRole(role)) {
    if (b.pin === undefined || b.pin === null) return fail(400, 'pin_required')
    if (typeof b.pin !== 'string' || !isValidPin(b.pin)) return fail(400, 'invalid_pin')
    pinHash = await hashPin(b.pin)
  } else {
    if (!email) return fail(400, 'email_required')
    if (b.pin !== undefined && b.pin !== null) return fail(400, 'pin_not_allowed')
  }

  const name = (b.name as string).trim()
  const phone = (b.phone as string | null | undefined) ?? null

  // Pessoa que já tem conta (ex.: de outro restaurante): liga o usuário existente, sem convite.
  if (!isPinRole(role)) {
    const existing = await ops.userIdByEmail(email!)
    if (existing) {
      if (await ops.isMember(restaurantId, existing)) return fail(409, 'already_member')
      const id = await ops.insertMember({ restaurantId, userId: existing, role, email, pinHash, name, phone })
      return { status: 201, body: { id } }
    }
  }

  const id = await ops.insertMember({ restaurantId, userId: null, role, email, pinHash, name, phone })
  // Se o Auth der certo e só o update de user_id falhar, o usuário Auth fica órfão (aceito por ora).
  try {
    const userId = isPinRole(role) ? await ops.createPinUser(staffEmail(id)) : await ops.inviteUser(email!)
    await ops.updateMember(id, { userId })
  } catch (e) {
    await ops.deleteMember(id)
    throw e
  }
  return { status: 201, body: { id } }
}

async function update(ops: StaffAdminOps, caller: string, b: Body): Promise<HttpResult> {
  if (typeof b.memberId !== 'string' || !UUID.test(b.memberId)) return fail(400, 'invalid_member')
  if (b.role !== undefined && !isRole(b.role)) return fail(400, 'invalid_role')
  if (b.name !== undefined && !validName(b.name)) return fail(400, 'invalid_name')
  if (!validPhone(b.phone)) return fail(400, 'invalid_phone')
  if (b.pin !== undefined && (typeof b.pin !== 'string' || !isValidPin(b.pin))) return fail(400, 'invalid_pin')
  if (b.active !== undefined && typeof b.active !== 'boolean') return fail(400, 'invalid_active')
  if (['role', 'name', 'phone', 'pin', 'active'].every((k) => b[k] === undefined)) return fail(400, 'nothing_to_update')

  const target = await ops.memberById(b.memberId)
  if (!target) return fail(404, 'not_found')
  const callerRole = await ops.activeRole(target.restaurantId, caller)
  if (!callerRole || !canManage(callerRole, target.role)) return forbidden

  if (target.userId === caller && b.active === false) return fail(403, 'self_change')
  const newRole = (b.role as Role | undefined) ?? target.role
  if (newRole !== target.role) {
    if (target.userId === caller) return fail(403, 'own_role')
    if (!canManage(callerRole, newRole)) return forbidden
    // Muda o jeito de entrar (PIN x e-mail): exige recriar o membro.
    if (isPinRole(newRole) !== isPinRole(target.role)) return fail(400, 'role_kind_change')
  }
  if (b.pin !== undefined && !isPinRole(newRole)) return fail(400, 'pin_not_allowed')

  const patch: MemberPatch = {}
  if (b.role !== undefined) patch.role = newRole
  if (b.name !== undefined) patch.name = (b.name as string).trim()
  if (b.phone !== undefined) patch.phone = b.phone as string | null
  if (b.active !== undefined) patch.active = b.active as boolean
  if (b.pin !== undefined) {
    // PIN novo recomeça do zero: zera as falhas e tira o bloqueio.
    patch.pinHash = await hashPin(b.pin as string)
    patch.pinFailures = 0
    patch.pinLockedUntil = null
  }
  await ops.updateMember(target.id, patch)
  return { status: 200, body: { ok: true } }
}
