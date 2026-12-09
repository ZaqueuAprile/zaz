import { describe, expect, it } from 'vitest'
import { METAS_PADRAO, statusMeta } from './metas.ts'

describe('statusMeta', () => {
  it('custos', () => {
    expect(statusMeta('cmv', 0.31, [28, 32])).toBe('verde')
    expect(statusMeta('cmv', 0.335, [28, 32])).toBe('amarelo')
    expect(statusMeta('cmv', 0.36, [28, 32])).toBe('vermelho')
  })
  it('lucro', () => {
    expect(statusMeta('lucro', 0.12, [10, 15])).toBe('verde')
    expect(statusMeta('lucro', 0.09, [10, 15])).toBe('amarelo')
    expect(statusMeta('lucro', 0.05, [10, 15])).toBe('vermelho')
  })
  it('lado nulo e pct nulo', () => {
    expect(statusMeta('impostos', 0.08, [null, 9])).toBe('verde')
    expect(statusMeta('impostos', 0.08, [null, null])).toBe('verde')
    expect(statusMeta('cmv', null, [28, 32])).toBeNull()
  })
  it('padrão', () => {
    expect(METAS_PADRAO.cmv).toEqual([28, 32])
    expect(METAS_PADRAO.impostos).toEqual([null, 9])
    expect(METAS_PADRAO.tarifas).toEqual([null, 3.5])
  })
})
