// Lembrete de reserva pelo WhatsApp: lógica pura + adaptador do Supabase. Rodado pelo cron (a cada 15 min).
import type { SupabaseClient } from '@supabase/supabase-js'
import type { Reservation } from './types.ts'
import { createUazapiClient } from './uazapi.ts'

export interface ReminderRestaurant { id: string; timezone: string; reminderMinutes: number }
export interface Candidate { reservation: Reservation; pausedUntil: Date | null }

export interface ReminderDeps {
  now(): Date
  log(event: string, data: Record<string, unknown>): void
  /** Restaurantes ativos, cada um com o seu reminder_minutes (sem linha de configuração: 180). */
  restaurants(): Promise<ReminderRestaurant[]>
  /** Reservas do restaurante que podem estar na janela [from, to] (a regra fina é do dueReminders). */
  candidates(r: ReminderRestaurant, from: Date, to: Date): Promise<Candidate[]>
  /** Reivindica a reserva (reminder_sent_at is null → agora). false se outra execução chegou antes. */
  claim(reservationId: string, at: Date): Promise<boolean>
  send(r: ReminderRestaurant, phone: string, text: string): Promise<void>
  saveBotMessage(conversationId: string, text: string, at: Date): Promise<void>
}

export function dueReminders(list: Reservation[], now: Date, reminderMinutes: number): Reservation[] {
  const from = now.getTime()
  const to = from + reminderMinutes * 60_000
  return list.filter((r) =>
    r.source === 'bot' && r.status === 'confirmada' && !r.reminderSentAt &&
    r.startsAt.getTime() >= from && r.startsAt.getTime() <= to)
}

// "hoje" é fixo no texto. Uma reserva logo após a meia-noite com reminder_minutes grande recebe o
// lembrete na noite anterior, ainda dizendo "hoje" — limitação aceita.
export function reminderText(startsAt: Date, party: number, tz: string): string {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', {
    timeZone: tz, hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  }).formatToParts(startsAt).map((x) => [x.type, x.value]))
  const hour = String(+p.hour).padStart(2, '0')
  const time = p.minute === '00' ? `${hour}h` : `${hour}h${p.minute}`
  return `Te esperamos hoje às ${time}, mesa para ${party}. Se não puder vir, é só avisar aqui.`
}

export async function runReminders(deps: ReminderDeps): Promise<number> {
  const now = deps.now()
  let sent = 0
  let restaurants: ReminderRestaurant[]
  try {
    restaurants = await deps.restaurants()
  } catch (e) {
    deps.log('reminder_restaurants_failed', { error: String(e) })
    return 0
  }
  for (const r of restaurants) {
    try {
      const to = new Date(now.getTime() + r.reminderMinutes * 60_000)
      const cands = await deps.candidates(r, now, to)
      const paused = new Map(cands.map((c) => [c.reservation.id, c.pausedUntil]))
      for (const res of dueReminders(cands.map((c) => c.reservation), now, r.reminderMinutes)) {
        const until = paused.get(res.id)
        if (until && until.getTime() > now.getTime()) continue
        try {
          if (!(await deps.claim(res.id, now))) continue
          // Reivindicada: se o envio falhar, fica marcada (sem repetir a cada 15 minutos).
          const text = reminderText(res.startsAt, res.party, r.timezone)
          try {
            await deps.send(r, res.phone, text)
          } catch (e) {
            deps.log('reminder_failed', { restaurantId: r.id, reservationId: res.id, error: String(e) })
            continue
          }
          sent++
          if (res.conversationId) {
            await deps.saveBotMessage(res.conversationId, text, now).catch((e) =>
              deps.log('reminder_save_failed', { reservationId: res.id, error: String(e) }))
          }
        } catch (e) {
          deps.log('reminder_failed', { restaurantId: r.id, reservationId: res.id, error: String(e) })
        }
      }
    } catch (e) {
      deps.log('reminder_restaurant_failed', { restaurantId: r.id, error: String(e) })
    }
  }
  return sent
}

type DbError = { message: string } | null
const fail = (what: string, e: DbError) => { if (e) throw new Error(`Supabase ${what}: ${e.message}`) }

export function createReminderDeps(
  db: SupabaseClient, uazapiBase: string, log: ReminderDeps['log'], now: () => Date = () => new Date(),
): ReminderDeps {
  const tokens = new Map<string, string>()
  return {
    now,
    log,
    async restaurants() {
      const { data, error } = await db.from('restaurants').select('id, timezone, reservation_settings(reminder_minutes)').eq('active', true)
      fail('restaurants', error)
      return (data ?? []).map((row) => {
        const s = Array.isArray(row.reservation_settings) ? row.reservation_settings[0] : row.reservation_settings
        return { id: row.id as string, timezone: row.timezone as string, reminderMinutes: (s?.reminder_minutes as number | undefined) ?? 180 }
      })
    },
    async candidates(r, from, to) {
      const { data, error } = await db.from('reservations')
        .select('id, restaurant_id, conversation_id, name, phone, party, starts_at, status, source, notes, reminder_sent_at, conversations(paused_until)')
        .eq('restaurant_id', r.id).eq('source', 'bot').eq('status', 'confirmada').is('reminder_sent_at', null)
        .gte('starts_at', from.toISOString()).lte('starts_at', to.toISOString())
      fail('reservations', error)
      return (data ?? []).map((row) => {
        const c = Array.isArray(row.conversations) ? row.conversations[0] : row.conversations
        return {
          reservation: {
            id: row.id, restaurantId: row.restaurant_id, conversationId: row.conversation_id ?? null, name: row.name,
            phone: row.phone, party: row.party, startsAt: new Date(row.starts_at), status: row.status, source: row.source,
            notes: row.notes ?? '', reminderSentAt: row.reminder_sent_at ? new Date(row.reminder_sent_at) : null,
          } as Reservation,
          pausedUntil: c?.paused_until ? new Date(c.paused_until as string) : null,
        }
      })
    },
    async claim(id, at) {
      const { data, error } = await db.from('reservations').update({ reminder_sent_at: at.toISOString() })
        .eq('id', id).is('reminder_sent_at', null).select('id')
      fail('claim', error)
      return (data ?? []).length > 0
    },
    async send(r, phone, text) {
      let token = tokens.get(r.id)
      if (!token) {
        const { data, error } = await db.from('restaurant_secrets').select('instance_token').eq('restaurant_id', r.id).single()
        fail('instanceToken', error)
        token = data!.instance_token as string
        tokens.set(r.id, token)
      }
      await createUazapiClient(uazapiBase, token).sendText(phone, text)
    },
    async saveBotMessage(convId, text, at) {
      const { error } = await db.from('messages').insert({ conversation_id: convId, direction: 'bot', text, created_at: at.toISOString() })
      fail('saveBotMessage', error)
    },
  }
}
