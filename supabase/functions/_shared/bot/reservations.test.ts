import type { SupabaseClient } from '@supabase/supabase-js'
import { describe, expect, it } from 'vitest'
import { FakeSupabase } from '../fake-supabase.ts'
import { createReservationPort } from './reservations.ts'
import { ReservationError } from './tools.ts'

const NOW = new Date('2026-12-08T12:00:00Z')
const AT = new Date('2026-12-11T23:00:00Z')
const port = (f: FakeSupabase) => createReservationPort(f as unknown as SupabaseClient, () => NOW)
const rsv = (reason: string) => () => ({ data: null, error: { message: reason, code: 'RSV01' } })

describe('createReservationPort (funções do banco pelo cliente falso)', () => {
  it('check chama check_reservation como bot e lê a linha', async () => {
    const f = new FakeSupabase()
    f.rpcHandlers.check_reservation = () => ({ data: [{ ok: false, reason: 'lotado' }], error: null })
    expect(await port(f).check('r1', AT, 4)).toEqual({ ok: false, reason: 'lotado' })
    expect(f.rpcCalls).toEqual([{ fn: 'check_reservation', args: { rid: 'r1', starts_at: AT.toISOString(), party: 4, source: 'bot' } }])
    f.rpcHandlers.check_reservation = () => ({ data: [{ ok: true, reason: null }], error: null })
    expect(await port(f).check('r1', AT, 4)).toEqual({ ok: true })
  })

  it('book grava como bot com a conversa e devolve o id', async () => {
    const f = new FakeSupabase()
    f.rpcHandlers.book_reservation = () => ({ data: 'res-1', error: null })
    const id = await port(f).book('r1', { startsAt: AT, party: 4, name: 'Ana', phone: '5573999990000', conversationId: 'c1' })
    expect(id).toBe('res-1')
    expect(f.rpcCalls[0]).toEqual({
      fn: 'book_reservation',
      args: { rid: 'r1', starts_at: AT.toISOString(), party: 4, name: 'Ana', phone: '5573999990000', notes: '', source: 'bot', conversation_id: 'c1' },
    })
  })

  it('RSV01 vira ReservationError com a razão; outros erros, Error comum', async () => {
    const f = new FakeSupabase()
    f.rpcHandlers.book_reservation = rsv('lotado')
    f.rpcHandlers.change_reservation = rsv('grupo_grande')
    const p = port(f)
    const e1 = await p.book('r1', { startsAt: AT, party: 4, name: 'Ana', phone: '1', conversationId: 'c1' }).catch((e) => e)
    expect(e1).toBeInstanceOf(ReservationError)
    expect(e1.reason).toBe('lotado')
    const e2 = await p.change('res-1', AT, 12).catch((e) => e)
    expect(e2).toBeInstanceOf(ReservationError)
    expect(e2.reason).toBe('grupo_grande')
    f.rpcHandlers.cancel_reservation = () => ({ data: null, error: { message: 'reserva não encontrada', code: 'P0002' } })
    const e3 = await p.cancel('x').catch((e) => e)
    expect(e3).not.toBeInstanceOf(ReservationError)
    expect(String(e3)).toContain('reserva não encontrada')
  })

  it('change, cancel e alternatives chamam as funções certas', async () => {
    const f = new FakeSupabase()
    f.rpcHandlers.change_reservation = () => ({ data: null, error: null })
    f.rpcHandlers.cancel_reservation = () => ({ data: null, error: null })
    f.rpcHandlers.free_slots_near = () => ({ data: ['2026-12-11T22:30:00+00:00', '2026-12-11T23:30:00+00:00'], error: null })
    const p = port(f)
    await p.change('res-1', AT, 5)
    await p.cancel('res-1')
    expect(await p.alternatives('r1', AT, 4)).toEqual([new Date('2026-12-11T22:30:00Z'), new Date('2026-12-11T23:30:00Z')])
    expect(f.rpcCalls).toEqual([
      { fn: 'change_reservation', args: { id: 'res-1', starts_at: AT.toISOString(), party: 5 } },
      { fn: 'cancel_reservation', args: { id: 'res-1' } },
      { fn: 'free_slots_near', args: { rid: 'r1', starts_at: AT.toISOString(), party: 4, max: 3 } },
    ])
  })

  it('mine devolve só as do bot, ativas, futuras, deste restaurante e telefone normalizado', async () => {
    const f = new FakeSupabase()
    const base = {
      restaurant_id: 'r1', conversation_id: 'c1', name: 'Ana', phone: '5573999990000', party: 4,
      starts_at: '2026-12-11T23:00:00+00:00', status: 'confirmada', source: 'bot', notes: '', reminder_sent_at: null,
    }
    f.tables.reservations = [
      { ...base, id: 'ok-1' },
      { ...base, id: 'ok-2', status: 'chegou', starts_at: '2026-12-10T23:00:00+00:00' },
      { ...base, id: 'manual', source: 'manual' },
      { ...base, id: 'cancelada', status: 'cancelada' },
      { ...base, id: 'passada', starts_at: '2026-12-01T23:00:00+00:00' },
      { ...base, id: 'outro-tel', phone: '5573988887777' },
      { ...base, id: 'outro-rest', restaurant_id: 'r2' },
    ]
    const list = await port(f).mine('r1', '+55 (73) 99999-0000')
    expect(list.map((r) => r.id)).toEqual(['ok-2', 'ok-1'])
    expect(list[1]).toEqual({
      id: 'ok-1', restaurantId: 'r1', conversationId: 'c1', name: 'Ana', phone: '5573999990000', party: 4,
      startsAt: new Date('2026-12-11T23:00:00Z'), status: 'confirmada', source: 'bot', notes: '', reminderSentAt: null,
    })
  })
})
