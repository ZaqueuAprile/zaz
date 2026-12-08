// Acesso ao Supabase (service role) para as funções de equipe: StaffStore do login por PIN,
// operações do staff-admin e da listagem/magiclink do staff-pin-login.
// Lê `members` direto: a view members_public não devolve linhas para a service role.
import type { SupabaseClient } from '@supabase/supabase-js'
import { HttpError } from './http.ts'
import type { AdminMember, MemberPatch, StaffAdminOps } from './staff-admin.ts'
import type { PinLoginOps } from './staff-pin-login.ts'
import type { Member, Role, StaffStore } from './staff.ts'

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const isUuid = (s: string) => UUID.test(s)
/** Nome (padrão do Postgres) do unique (restaurant_id, user_id) de members, da migração 20261208000000_hub_base. */
const MEMBER_USER_UNIQUE = 'members_restaurant_id_user_id_key'

function check(what: string, error: { message: string } | null): void {
  if (error) throw new Error(`Supabase ${what}: ${error.message}`)
}

type MemberRow = {
  id: string
  restaurant_id: string
  user_id: string | null
  role: Role
  active: boolean
  pin_hash: string | null
  pin_failures: number
  pin_locked_until: string | null
}

export function createStaffStore(db: SupabaseClient, now: () => Date = () => new Date()): StaffStore {
  return {
    async member(id) {
      if (!isUuid(id)) return null
      const { data, error } = await db.from('members')
        .select('id, restaurant_id, role, active, pin_hash, pin_failures, pin_locked_until')
        .eq('id', id).maybeSingle()
      check('members', error)
      if (!data) return null
      const r = data as MemberRow
      return {
        id: r.id,
        restaurantId: r.restaurant_id,
        role: r.role,
        active: r.active,
        pinHash: r.pin_hash,
        pinFailures: r.pin_failures,
        pinLockedUntil: r.pin_locked_until ? new Date(r.pin_locked_until) : null,
      } satisfies Member
    },
    async restaurantByCode(code) {
      const { data, error } = await db.from('restaurants').select('id').eq('code', code).maybeSingle()
      check('restaurants', error)
      return data ? { id: (data as { id: string }).id } : null
    },
    async recentFailures(rid, sinceMs) {
      const since = new Date(now().getTime() - sinceMs).toISOString()
      const { count, error } = await db.from('pin_attempts')
        .select('id', { count: 'exact', head: true })
        .eq('restaurant_id', rid).gte('at', since)
      check('pin_attempts', error)
      return count ?? 0
    },
    async recordFailure(rid, memberId) {
      const { data, error } = await db.rpc('record_pin_failure', { rid, member_id: memberId })
      check('record_pin_failure', error)
      return Number(data)
    },
    async resetFailures(memberId) {
      const { error } = await db.from('members').update({ pin_failures: 0 }).eq('id', memberId)
      check('members', error)
    },
    async lock(memberId, until) {
      const { error } = await db.from('members')
        .update({ pin_locked_until: until.toISOString(), pin_failures: 0 }).eq('id', memberId)
      check('members', error)
    },
  }
}

export function createPinLoginOps(db: SupabaseClient): PinLoginOps {
  return {
    async pinMembers(restaurantId) {
      const { data, error } = await db.from('members').select('id, name')
        .eq('restaurant_id', restaurantId).eq('active', true).not('pin_hash', 'is', null)
        .order('name')
      check('members', error)
      return (data ?? []) as Array<{ id: string; name: string }>
    },
    async magicLinkHash(email) {
      const { data, error } = await db.auth.admin.generateLink({ type: 'magiclink', email })
      check('generateLink', error)
      return data.properties!.hashed_token
    },
  }
}

export function createStaffAdminOps(db: SupabaseClient): StaffAdminOps {
  return {
    async userFromJwt(jwt) {
      const { data, error } = await db.auth.getUser(jwt)
      return error || !data.user ? null : data.user.id
    },
    async activeRole(restaurantId, userId) {
      if (!isUuid(restaurantId)) return null
      const { data, error } = await db.from('members').select('role')
        .eq('restaurant_id', restaurantId).eq('user_id', userId).eq('active', true).maybeSingle()
      check('members', error)
      return data ? (data as { role: Role }).role : null
    },
    async memberById(id) {
      if (!isUuid(id)) return null
      const { data, error } = await db.from('members').select('id, restaurant_id, user_id, role').eq('id', id).maybeSingle()
      check('members', error)
      if (!data) return null
      const r = data as MemberRow
      return { id: r.id, restaurantId: r.restaurant_id, userId: r.user_id, role: r.role } satisfies AdminMember
    },
    async insertMember(m) {
      const { data, error } = await db.from('members').insert({
        restaurant_id: m.restaurantId, user_id: m.userId, name: m.name, phone: m.phone, role: m.role, email: m.email,
        pin_hash: m.pinHash,
      }).select('id').single()
      if (error && (error as { code?: string }).code === '23505' && error.message.includes(MEMBER_USER_UNIQUE)) {
        throw new HttpError(409, 'already_member')
      }
      check('members', error)
      return (data as { id: string }).id
    },
    async userIdByEmail(email) {
      const { data, error } = await db.rpc('auth_user_id_by_email', { p_email: email })
      check('auth_user_id_by_email', error)
      return (data as string | null) ?? null
    },
    async isMember(restaurantId, userId) {
      const { count, error } = await db.from('members').select('id', { count: 'exact', head: true })
        .eq('restaurant_id', restaurantId).eq('user_id', userId)
      check('members', error)
      return (count ?? 0) > 0
    },
    async updateMember(id, patch: MemberPatch) {
      const row: Record<string, unknown> = {}
      if (patch.userId !== undefined) row.user_id = patch.userId
      if (patch.role !== undefined) row.role = patch.role
      if (patch.name !== undefined) row.name = patch.name
      if (patch.phone !== undefined) row.phone = patch.phone
      if (patch.pinHash !== undefined) row.pin_hash = patch.pinHash
      if (patch.pinFailures !== undefined) row.pin_failures = patch.pinFailures
      if (patch.pinLockedUntil !== undefined) row.pin_locked_until = patch.pinLockedUntil
      if (patch.active !== undefined) row.active = patch.active
      const { error } = await db.from('members').update(row).eq('id', id)
      check('members', error)
    },
    async deleteMember(id) {
      const { error } = await db.from('members').delete().eq('id', id)
      check('members', error)
    },
    async inviteUser(email) {
      const { data, error } = await db.auth.admin.inviteUserByEmail(email)
      if (error && (error as { code?: string }).code === 'email_exists') throw new HttpError(409, 'email_exists')
      check('inviteUserByEmail', error)
      return data.user!.id
    },
    async createPinUser(email) {
      const { data, error } = await db.auth.admin.createUser({ email, email_confirm: true })
      check('createUser', error)
      return data.user!.id
    },
  }
}
