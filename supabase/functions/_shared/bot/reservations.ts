// ReservationPort real: chama as funções de reserva do banco pela service role (origem 'bot').
import type { SupabaseClient } from '@supabase/supabase-js'
import { normalizePhone, ReservationError, type ReservationPort } from './tools.ts'
import type { Reservation, ReservationStatus } from './types.ts'

type DbError = { message: string; code?: string } | null

function fail(what: string, e: DbError): void {
  if (!e) return
  if (e.code === 'RSV01') throw new ReservationError(e.message)
  throw new Error(`Supabase ${what}: ${e.message}`)
}

const toReservation = (row: Record<string, unknown>): Reservation => ({
  id: row.id as string,
  restaurantId: row.restaurant_id as string,
  conversationId: (row.conversation_id as string | null) ?? null,
  name: row.name as string,
  phone: row.phone as string,
  party: row.party as number,
  startsAt: new Date(row.starts_at as string),
  status: row.status as ReservationStatus,
  source: row.source as 'bot' | 'manual',
  notes: (row.notes as string | null) ?? '',
  reminderSentAt: row.reminder_sent_at ? new Date(row.reminder_sent_at as string) : null,
})

export function createReservationPort(db: SupabaseClient, now: () => Date = () => new Date()): ReservationPort {
  return {
    async check(rid, startsAt, party) {
      const { data, error } = await db.rpc('check_reservation', { rid, starts_at: startsAt.toISOString(), party, source: 'bot' })
      fail('check_reservation', error)
      const row = (Array.isArray(data) ? data[0] : data) as { ok: boolean; reason: string | null } | null
      if (!row) throw new Error('Supabase check_reservation: sem resposta')
      return row.ok ? { ok: true } : { ok: false, reason: row.reason ?? undefined }
    },
    async book(rid, input) {
      const { data, error } = await db.rpc('book_reservation', {
        rid, starts_at: input.startsAt.toISOString(), party: input.party, name: input.name, phone: input.phone,
        notes: input.notes ?? '', source: 'bot', conversation_id: input.conversationId,
      })
      fail('book_reservation', error)
      return data as string
    },
    async mine(rid, phone) {
      const { data, error } = await db.from('reservations')
        .select('id, restaurant_id, conversation_id, name, phone, party, starts_at, status, source, notes, reminder_sent_at')
        .eq('restaurant_id', rid).eq('source', 'bot').eq('phone', normalizePhone(phone))
        .in('status', ['confirmada', 'chegou']).gte('starts_at', now().toISOString())
        .order('starts_at', { ascending: true })
      fail('reservations', error)
      return (data ?? []).map(toReservation)
    },
    async change(id, startsAt, party) {
      const { error } = await db.rpc('change_reservation', { id, starts_at: startsAt.toISOString(), party })
      fail('change_reservation', error)
    },
    async cancel(id) {
      const { error } = await db.rpc('cancel_reservation', { id })
      fail('cancel_reservation', error)
    },
    async alternatives(rid, startsAt, party) {
      const { data, error } = await db.rpc('free_slots_near', { rid, starts_at: startsAt.toISOString(), party, max: 3 })
      fail('free_slots_near', error)
      return ((data ?? []) as string[]).map((s) => new Date(s))
    },
  }
}
