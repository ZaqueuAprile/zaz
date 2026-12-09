import { describe, expect, it } from 'vitest'
import { dueReminders, reminderText, runReminders, type ReminderDeps, type ReminderRestaurant } from './reminders.ts'
import type { Reservation } from './types.ts'

const NOW = new Date('2026-12-08T20:00:00Z') // 17:00 em America/Bahia (UTC-3)
const rsv = (o: Partial<Reservation> = {}): Reservation => ({
  id: 'x1', restaurantId: 'r1', conversationId: 'c1', name: 'Ana', phone: '5573999990000', party: 4,
  startsAt: new Date('2026-12-08T23:00:00Z'), status: 'confirmada', source: 'bot', notes: '', reminderSentAt: null, ...o,
})

describe('dueReminders', () => {
  it('20:00 com now 17:00 e janela de 180 min entra', () => {
    expect(dueReminders([rsv()], NOW, 180)).toHaveLength(1)
  })
  it('20:00 com now 16:30 entra com janela de 240 min, não com 180', () => {
    const at1630 = new Date('2026-12-08T19:30:00Z')
    expect(dueReminders([rsv()], at1630, 240)).toHaveLength(1)
    expect(dueReminders([rsv()], at1630, 180)).toEqual([])
  })
  it('reserva manual não entra', () => {
    expect(dueReminders([rsv({ source: 'manual' })], NOW, 180)).toEqual([])
  })
  it('já lembrada não entra', () => {
    expect(dueReminders([rsv({ reminderSentAt: new Date() })], NOW, 180)).toEqual([])
  })
  it('só confirmada entra', () => {
    expect(dueReminders([rsv({ status: 'cancelada' }), rsv({ status: 'chegou' })], NOW, 180)).toEqual([])
  })
  it('fora da janela (já passou ou longe demais) não entra', () => {
    expect(dueReminders([rsv({ startsAt: new Date('2026-12-08T19:59:00Z') })], NOW, 180)).toEqual([])
    expect(dueReminders([rsv({ startsAt: new Date('2026-12-09T02:00:00Z') })], NOW, 180)).toEqual([])
  })
  it('os limites entram (agora e agora + janela)', () => {
    expect(dueReminders([rsv({ startsAt: NOW }), rsv({ startsAt: new Date(NOW.getTime() + 180 * 60_000) })], NOW, 180)).toHaveLength(2)
  })
})

describe('reminderText', () => {
  it('20h sem minutos', () => {
    expect(reminderText(new Date('2026-12-08T23:00:00Z'), 4, 'America/Bahia'))
      .toBe('Te esperamos hoje às 20h, mesa para 4. Se não puder vir, é só avisar aqui.')
  })
  it('19h30 com minutos', () => {
    expect(reminderText(new Date('2026-12-08T22:30:00Z'), 2, 'America/Bahia'))
      .toBe('Te esperamos hoje às 19h30, mesa para 2. Se não puder vir, é só avisar aqui.')
  })
  it('usa o fuso do restaurante', () => {
    expect(reminderText(new Date('2026-12-08T23:00:00Z'), 2, 'America/Sao_Paulo')).toContain('às 20h,')
    expect(reminderText(new Date('2026-12-08T23:00:00Z'), 2, 'America/Manaus')).toContain('às 19h,')
  })
})

function setup(opts: { restaurants?: ReminderRestaurant[]; paused?: Record<string, Date | null> } = {}) {
  const sent: { rid: string; phone: string; text: string }[] = []
  const saved: { convId: string; text: string }[] = []
  const claimed = new Set<string>()
  const logs: string[] = []
  const all: Record<string, Reservation[]> = {
    r1: [rsv()],
    r2: [rsv({ id: 'x2', restaurantId: 'r2', conversationId: 'c2', phone: '5573888880000' })],
  }
  const deps: ReminderDeps = {
    now: () => NOW,
    log: (e) => { logs.push(e) },
    restaurants: async () => opts.restaurants ?? [
      { id: 'r1', timezone: 'America/Bahia', reminderMinutes: 180 },
      { id: 'r2', timezone: 'America/Bahia', reminderMinutes: 180 },
    ],
    candidates: async (r) => (all[r.id] ?? []).map((reservation) => ({
      reservation, pausedUntil: reservation.conversationId ? opts.paused?.[reservation.conversationId] ?? null : null,
    })),
    claim: async (id) => (claimed.has(id) ? false : (claimed.add(id), true)),
    send: async (r, phone, text) => { sent.push({ rid: r.id, phone, text }) },
    saveBotMessage: async (convId, text) => { saved.push({ convId, text }) },
  }
  return { deps, sent, saved, claimed, logs, all }
}

describe('runReminders', () => {
  it('envia, grava a mensagem do bot e devolve a contagem', async () => {
    const s = setup()
    expect(await runReminders(s.deps)).toBe(2)
    expect(s.sent.map((x) => x.phone)).toEqual(['5573999990000', '5573888880000'])
    expect(s.sent[0].text).toBe('Te esperamos hoje às 20h, mesa para 4. Se não puder vir, é só avisar aqui.')
    expect(s.saved.map((x) => x.convId)).toEqual(['c1', 'c2'])
  })
  it('conversa pausada não recebe (e não é reivindicada)', async () => {
    const s = setup({ paused: { c1: new Date(NOW.getTime() + 60_000) } })
    expect(await runReminders(s.deps)).toBe(1)
    expect(s.sent.map((x) => x.rid)).toEqual(['r2'])
    expect(s.claimed.has('x1')).toBe(false)
  })
  it('pausa vencida não impede', async () => {
    const s = setup({ paused: { c1: new Date(NOW.getTime() - 1000) } })
    expect(await runReminders(s.deps)).toBe(2)
  })
  it('usa o reminder_minutes de cada restaurante', async () => {
    const s = setup({ restaurants: [
      { id: 'r1', timezone: 'America/Bahia', reminderMinutes: 60 },
      { id: 'r2', timezone: 'America/Bahia', reminderMinutes: 180 },
    ] })
    expect(await runReminders(s.deps)).toBe(1)
    expect(s.sent[0].rid).toBe('r2')
  })
  it('não envia se outra execução já reivindicou', async () => {
    const s = setup()
    s.claimed.add('x1')
    expect(await runReminders(s.deps)).toBe(1)
    expect(s.sent.map((x) => x.rid)).toEqual(['r2'])
  })
  it('falha no envio fica registrada, mantém a reivindicação e não conta', async () => {
    const s = setup()
    s.deps.send = async (r) => { if (r.id === 'r1') throw new Error('uazapi 500'); s.sent.push({ rid: r.id, phone: '', text: '' }) }
    expect(await runReminders(s.deps)).toBe(1)
    expect(s.claimed.has('x1')).toBe(true)
    expect(s.logs).toContain('reminder_failed')
  })
  it('um restaurante falhando não para os outros', async () => {
    const s = setup()
    const orig = s.deps.candidates
    s.deps.candidates = async (r) => { if (r.id === 'r1') throw new Error('db'); return orig(r, NOW, NOW) }
    expect(await runReminders(s.deps)).toBe(1)
    expect(s.logs).toContain('reminder_restaurant_failed')
  })
  it('reserva sem conversa envia sem gravar mensagem', async () => {
    const s = setup()
    s.all.r1 = [rsv({ conversationId: null })]
    expect(await runReminders(s.deps)).toBe(2)
    expect(s.saved.map((x) => x.convId)).toEqual(['c2'])
  })
})
