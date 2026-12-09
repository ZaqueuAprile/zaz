import { describe, expect, it } from 'vitest'
import { previsao, saldoCorrido } from './fluxo.ts'

describe('saldoCorrido', () => {
  it('acumula entradas e saídas a partir do saldo inicial', () => {
    expect(
      saldoCorrido(1000, [
        { day: '2026-09-01', in: 500, out: 200 },
        { day: '2026-09-02', in: 0, out: 2000 },
      ]),
    ).toEqual([
      { day: '2026-09-01', saldo: 1300 },
      { day: '2026-09-02', saldo: -700 },
    ])
  })
})

describe('previsao', () => {
  // 2026-09-06 é domingo; o dia 1 da previsão é segunda 07/09.
  const vendas = ['2026-08-10', '2026-08-17', '2026-08-24', '2026-08-31'].map((day) => ({ day, cents: 1000 }))
  const base = { hoje: '2026-09-06', saldoHoje: 5000, vendasUltimas4Semanas: vendas }

  it('projeta saldo e acha o primeiro dia negativo', () => {
    const r = previsao({ ...base, contasAPagar: [{ due_on: '2026-09-09', cents: 30000 }] })
    expect(r.dias).toHaveLength(35)
    expect(r.dias[0]).toEqual({ day: '2026-09-07', vendaPrevista: 1000, pagar: 0, saldo: 6000 })
    expect(r.dias[1].saldo).toBe(6000)
    expect(r.dias[2]).toEqual({ day: '2026-09-09', vendaPrevista: 0, pagar: 30000, saldo: -24000 })
    expect(r.primeiroNegativo).toBe('2026-09-09')
  })

  it('conta vencida cai no primeiro dia', () => {
    const r = previsao({ ...base, contasAPagar: [{ due_on: '2026-08-01', cents: 2500 }, { due_on: '2026-09-06', cents: 500 }], dias: 3 })
    expect(r.dias).toHaveLength(3)
    expect(r.dias[0].pagar).toBe(3000)
    expect(r.dias[0].saldo).toBe(3000)
    expect(r.primeiroNegativo).toBeNull()
  })

  it('média inteira, semanas sem venda contam zero', () => {
    const r = previsao({
      ...base,
      vendasUltimas4Semanas: [{ day: '2026-08-31', cents: 1001 }, { day: '2026-08-31', cents: 1 }],
      contasAPagar: [],
      dias: 1,
    })
    expect(r.dias[0].vendaPrevista).toBe(Math.floor(1002 / 4))
  })

  it('dias +7 e +35 usam só as 4 semanas antes de hoje (sem contar hoje)', () => {
    // hoje 06/09 (domingo); domingos anteriores 09/08..30/08 com 1000; hoje fora da janela carregada.
    const domingos = ['2026-08-09', '2026-08-16', '2026-08-23', '2026-08-30'].map((day) => ({ day, cents: 1000 }))
    const r = previsao({ hoje: '2026-09-06', saldoHoje: 0, vendasUltimas4Semanas: domingos, contasAPagar: [] })
    expect(r.dias[6]).toMatchObject({ day: '2026-09-13', vendaPrevista: 1000 })
    expect(r.dias[13]).toMatchObject({ day: '2026-09-20', vendaPrevista: 1000 })
    expect(r.dias[34]).toMatchObject({ day: '2026-10-11', vendaPrevista: 1000 })
  })
})
