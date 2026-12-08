import { describe, expect, it } from 'vitest'
import {
  formatLocal, localToInstant, normalizePhone, RESERVATION_TOOLS, ReservationError, runTool, toolOutcome, type ReservationPort,
} from './tools.ts'
import type { Reservation } from './types.ts'

const TZ = 'America/Bahia' // UTC-3, sem horário de verão
const ctx = { rid: 'r1', tz: TZ, phone: '73 99999-0000', conversationId: 'c1' }

function res(over: Partial<Reservation> = {}): Reservation {
  return {
    id: 'res-1', restaurantId: 'r1', conversationId: 'c1', name: 'Ana', phone: '5573999990000', party: 4,
    startsAt: new Date('2026-12-11T23:00:00Z'), status: 'confirmada', source: 'bot', notes: '', reminderSentAt: null,
    ...over,
  }
}

function fakePort(over: Partial<ReservationPort> = {}) {
  const calls: { fn: string; args: unknown[] }[] = []
  const rec = <A extends unknown[], R>(fn: string, impl: (...a: A) => Promise<R>) =>
    async (...a: A) => { calls.push({ fn, args: a }); return impl(...a) }
  const port: ReservationPort = {
    check: rec('check', over.check ?? (async () => ({ ok: true }))),
    book: rec('book', over.book ?? (async () => 'res-new')),
    mine: rec('mine', over.mine ?? (async () => [])),
    change: rec('change', over.change ?? (async () => {})),
    cancel: rec('cancel', over.cancel ?? (async () => {})),
    alternatives: rec('alternatives', over.alternatives ?? (async () => [])),
  }
  return { port, calls, names: () => calls.map((c) => c.fn) }
}

describe('normalizePhone', () => {
  it('aceita os três formatos e devolve o mesmo número', () => {
    for (const raw of ['5573999990000', '73 99999-0000', '+55 (73) 99999-0000']) {
      expect(normalizePhone(raw)).toBe('5573999990000')
    }
  })
  it('prefixa 55 em número de 10 dígitos e mantém os outros', () => {
    expect(normalizePhone('(73) 3333-4444')).toBe('557333334444')
    expect(normalizePhone('5573999990000@s.whatsapp.net')).toBe('5573999990000')
  })
})

describe('hora local do restaurante', () => {
  it('converte YYYY-MM-DDTHH:mm no fuso para o instante certo e volta', () => {
    const d = localToInstant('2026-12-11T20:00', TZ)!
    expect(d.toISOString()).toBe('2026-12-11T23:00:00.000Z')
    expect(formatLocal(d, TZ)).toBe('sexta-feira, 11/12/2026 às 20:00')
    expect(localToInstant('2026-12-11T20:00', 'America/Sao_Paulo')!.toISOString()).toBe('2026-12-11T23:00:00.000Z')
    expect(localToInstant('2026-07-01T12:30', 'Europe/Lisbon')!.toISOString()).toBe('2026-07-01T11:30:00.000Z')
  })
  it('hora que não existe na mudança de horário vira null; hora ambígua pega a primeira', () => {
    expect(localToInstant('2026-03-08T02:30', 'America/New_York')).toBeNull()
    expect(localToInstant('2026-03-08T03:30', 'America/New_York')!.toISOString()).toBe('2026-03-08T07:30:00.000Z')
    expect(localToInstant('2026-11-01T01:30', 'America/New_York')!.toISOString()).toBe('2026-11-01T05:30:00.000Z')
    expect(localToInstant('2026-11-01T02:30', 'America/New_York')!.toISOString()).toBe('2026-11-01T07:30:00.000Z')
  })
  it('recusa formato ou data inválida', () => {
    expect(localToInstant('11/12/2026 20:00', TZ)).toBeNull()
    expect(localToInstant('2026-02-30T20:00', TZ)).toBeNull()
    expect(localToInstant('2026-12-11T25:00', TZ)).toBeNull()
  })
})

describe('RESERVATION_TOOLS', () => {
  it('cinco ferramentas estritas com esquema fechado', () => {
    expect(RESERVATION_TOOLS.map((t) => t.name)).toEqual([
      'consultar_disponibilidade', 'criar_reserva', 'minhas_reservas', 'alterar_reserva', 'cancelar_reserva',
    ])
    for (const t of RESERVATION_TOOLS) {
      expect(t.strict).toBe(true)
      const s = t.input_schema as unknown as { additionalProperties: boolean; required: string[]; properties: object }
      expect(s.additionalProperties).toBe(false)
      expect([...s.required].sort()).toEqual(Object.keys(s.properties).sort())
    }
  })
})

describe('runTool', () => {
  const criar = { data_hora: '2026-12-11T20:00', pessoas: 4, nome: 'Ana', observacao: 'aniversário' }

  it('criar_reserva: cabe → grava com o telefone da conversa e devolve o resumo', async () => {
    const f = fakePort()
    const out = await runTool(f.port, ctx, 'criar_reserva', criar)
    expect(f.names()).toEqual(['check', 'mine', 'book'])
    expect(f.calls[0].args).toEqual(['r1', new Date('2026-12-11T23:00:00Z'), 4])
    expect(f.calls[1].args).toEqual(['r1', '5573999990000'])
    expect(f.calls[2].args).toEqual(['r1', {
      startsAt: new Date('2026-12-11T23:00:00Z'), party: 4, name: 'Ana', phone: '5573999990000', notes: 'aniversário', conversationId: 'c1',
    }])
    expect(out).toContain('Reserva confirmada')
    expect(out).toContain('11/12/2026 às 20:00')
    expect(out).toContain('4 pessoas')
    expect(out).toContain('Ana')
  })

  it('criar_reserva: já existe reserva ativa no mesmo horário para o telefone → não grava de novo', async () => {
    const f = fakePort({ mine: async () => [res({ startsAt: new Date('2026-12-11T23:00:00Z') })] })
    const out = await runTool(f.port, ctx, 'criar_reserva', criar)
    expect(f.names()).toEqual(['check', 'mine'])
    expect(out).toMatch(/já existe/i)
  })

  it('alterar/cancelar só valem para reserva confirmada (não chegou)', async () => {
    const f = fakePort({ mine: async () => [res({ status: 'chegou' })] })
    await runTool(f.port, ctx, 'alterar_reserva', { id: 'res-1', data_hora: '2026-12-11T21:00', pessoas: 4 })
    await runTool(f.port, ctx, 'cancelar_reserva', { id: 'res-1' })
    expect(f.names()).toEqual(['mine', 'mine'])
  })

  it('criar_reserva: lotado → não grava e lista até 3 horários próximos', async () => {
    const slots = ['22:30', '23:30', '00:00', '00:30'].map((h, i) => new Date(`2026-12-1${i < 2 ? 1 : 2}T${h}:00Z`))
    const f = fakePort({ check: async () => ({ ok: false, reason: 'lotado' }), alternatives: async () => slots })
    const out = await runTool(f.port, ctx, 'criar_reserva', criar)
    expect(f.names()).toEqual(['check', 'alternatives'])
    expect(f.calls[1].args).toEqual(['r1', new Date('2026-12-11T23:00:00Z'), 4])
    expect(out).toContain('19:30')
    expect(out).toContain('20:30')
    expect(out).toContain('21:00')
    expect(out).not.toContain('21:30')
  })

  it('criar_reserva: lotado na hora de gravar (corrida) também oferece horários', async () => {
    const f = fakePort({
      book: async () => { throw new ReservationError('lotado') },
      alternatives: async () => [new Date('2026-12-11T22:30:00Z')],
    })
    const out = await runTool(f.port, ctx, 'criar_reserva', criar)
    expect(f.names()).toEqual(['check', 'mine', 'book', 'alternatives'])
    expect(out).toContain('19:30')
  })

  it('criar_reserva: sem horário livre diz que não há', async () => {
    const f = fakePort({ check: async () => ({ ok: false, reason: 'bloqueado' }) })
    const out = await runTool(f.port, ctx, 'criar_reserva', criar)
    expect(f.names()).toEqual(['check', 'alternatives'])
    expect(out).toMatch(/nenhum horário livre/i)
  })

  it('criar_reserva: grupo grande → manda passar para a equipe', async () => {
    const f = fakePort({ check: async () => ({ ok: false, reason: 'grupo_grande' }) })
    const out = await runTool(f.port, ctx, 'criar_reserva', { ...criar, pessoas: 9 })
    expect(f.names()).toEqual(['check'])
    expect(out).toContain('handoff')
    expect(out).toContain('reserva para grupo grande')
  })

  it('toolOutcome marca a passagem só no grupo grande', async () => {
    const big = fakePort({ check: async () => ({ ok: false, reason: 'grupo_grande' }) })
    expect(await toolOutcome(big.port, ctx, 'criar_reserva', { ...criar, pessoas: 9 }))
      .toEqual({ text: expect.stringContaining('equipe'), handoff: 'reserva para grupo grande' })
    expect(await toolOutcome(big.port, ctx, 'consultar_disponibilidade', { data_hora: '2026-12-11T20:00', pessoas: 9 }))
      .toMatchObject({ handoff: 'reserva para grupo grande' })
    const raced = fakePort({ book: async () => { throw new ReservationError('grupo_grande') } })
    expect(await toolOutcome(raced.port, ctx, 'criar_reserva', criar)).toMatchObject({ handoff: 'reserva para grupo grande' })
    const fine = fakePort()
    expect((await toolOutcome(fine.port, ctx, 'criar_reserva', criar)).handoff).toBeUndefined()
  })

  it('criar_reserva: outras razões viram explicação curta', async () => {
    for (const reason of ['fora_da_janela', 'antecedencia']) {
      const f = fakePort({ check: async () => ({ ok: false, reason }) })
      const out = await runTool(f.port, ctx, 'criar_reserva', criar)
      expect(f.names()).toEqual(['check'])
      expect(out.length).toBeGreaterThan(10)
      expect(out).not.toContain(reason)
    }
  })

  it('consultar_disponibilidade: diz se cabe sem gravar', async () => {
    const f = fakePort()
    const out = await runTool(f.port, ctx, 'consultar_disponibilidade', { data_hora: '2026-12-11T20:00', pessoas: 2 })
    expect(f.names()).toEqual(['check'])
    expect(out).toContain('Cabe')
  })

  it('minhas_reservas: lista as do telefone normalizado', async () => {
    const f = fakePort({ mine: async () => [res()] })
    const out = await runTool(f.port, ctx, 'minhas_reservas', {})
    expect(f.calls[0].args).toEqual(['r1', '5573999990000'])
    expect(out).toContain('res-1')
    expect(out).toContain('11/12/2026 às 20:00')
  })

  it('alterar_reserva: id que não está em minhas_reservas → recusa sem chamar change', async () => {
    const f = fakePort({ mine: async () => [res()] })
    const out = await runTool(f.port, ctx, 'alterar_reserva', { id: 'de-outro', data_hora: '2026-12-11T21:00', pessoas: 4 })
    expect(f.names()).toEqual(['mine'])
    expect(out).toMatch(/não/i)
  })

  it('alterar_reserva: id do cliente → muda e confirma', async () => {
    const f = fakePort({ mine: async () => [res()] })
    const out = await runTool(f.port, ctx, 'alterar_reserva', { id: 'res-1', data_hora: '2026-12-11T21:00', pessoas: 5 })
    expect(f.names()).toEqual(['mine', 'change'])
    expect(f.calls[1].args).toEqual(['res-1', new Date('2026-12-12T00:00:00Z'), 5])
    expect(out).toContain('21:00')
  })

  it('alterar_reserva: lotado no novo horário oferece alternativas', async () => {
    const f = fakePort({
      mine: async () => [res()],
      change: async () => { throw new ReservationError('lotado') },
      alternatives: async () => [new Date('2026-12-11T22:00:00Z')],
    })
    const out = await runTool(f.port, ctx, 'alterar_reserva', { id: 'res-1', data_hora: '2026-12-11T21:00', pessoas: 5 })
    expect(f.names()).toEqual(['mine', 'change', 'alternatives'])
    expect(out).toContain('19:00')
  })

  it('cancelar_reserva: só cancela id do cliente', async () => {
    const f = fakePort({ mine: async () => [res()] })
    await runTool(f.port, ctx, 'cancelar_reserva', { id: 'de-outro' })
    expect(f.names()).toEqual(['mine'])
    const out = await runTool(f.port, ctx, 'cancelar_reserva', { id: 'res-1' })
    expect(f.names()).toEqual(['mine', 'mine', 'cancel'])
    expect(f.calls[2].args).toEqual(['res-1'])
    expect(out).toMatch(/cancelada/i)
  })

  it('ferramenta desconhecida ou entrada inválida → texto de erro, sem lançar', async () => {
    const f = fakePort()
    expect(await runTool(f.port, ctx, 'apagar_tudo', {})).toMatch(/desconhecida/i)
    expect(await runTool(f.port, ctx, 'criar_reserva', { ...criar, data_hora: 'amanhã 20h' })).toMatch(/inválid/i)
    expect(await runTool(f.port, ctx, 'criar_reserva', { ...criar, pessoas: 0 })).toMatch(/inválid/i)
    expect(await runTool(f.port, ctx, 'criar_reserva', { ...criar, nome: '  ' })).toMatch(/inválid|nome/i)
    expect(await runTool(f.port, ctx, 'criar_reserva', null)).toMatch(/inválid/i)
    expect(f.calls).toHaveLength(0)
  })
})
