import { describe, expect, it } from 'vitest'
import { saldoSocio } from './socios.ts'

describe('saldoSocio', () => {
  it('saldo não inclui pró-labore nem distribuição', () => {
    const r = saldoSocio([
      { partner_kind: 'aporte', cents: 1000 },
      { partner_kind: 'emprestimo_socio', cents: 500 },
      { partner_kind: 'devolucao', cents: 200 },
      { partner_kind: 'consumo_socio', cents: 150 },
      { partner_kind: 'pro_labore', cents: 3000 },
      { partner_kind: 'distribuicao', cents: 40 },
      { partner_kind: 'outro', cents: 99999 },
    ])
    expect(r).toEqual({ aportes: 1000, emprestimos: 500, devolucoes: 200, consumo: 150, proLabore: 3000, distribuicao: 40, saldo: 1150 })
  })
  it('vazio', () => {
    expect(saldoSocio([]).saldo).toBe(0)
  })
})
