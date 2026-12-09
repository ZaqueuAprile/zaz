import { describe, expect, it } from 'vitest'
import { mapaDoMes } from './mapa.ts'

describe('mapaDoMes', () => {
  const m = mapaDoMes('2026-09-01', [
    { day: '2026-09-01', cents: 100 },
    { day: '2026-09-01', cents: 50 },
    { day: '2026-09-07', cents: 300 },
    { day: '2026-09-30', cents: 700 },
    { day: '2026-08-31', cents: 9999 },
  ])
  it('semana 1 começa na segunda que contém o dia 1', () => {
    expect(m.semanas[0][0]).toBeNull()
    expect(m.semanas[0][1]).toBe(150)
    expect(m.semanas[1][0]).toBe(300)
    expect(m.semanas).toHaveLength(5)
    expect(m.semanas[4][2]).toBe(700)
    expect(m.semanas[4][3]).toBeNull()
  })
  it('totais', () => {
    expect(m.totalSemana).toEqual([150, 300, 0, 0, 700])
    expect(m.totalDia).toEqual([300, 150, 700, 0, 0, 0, 0])
    expect(m.total).toBe(1150)
  })
})
