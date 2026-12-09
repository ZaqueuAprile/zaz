import { describe, expect, it } from 'vitest'
import { formatBRL, formatPct, parseBRL } from './money.ts'

describe('formatBRL', () => {
  it('formata centavos em reais', () => {
    expect(formatBRL(123456)).toBe('R$ 1.234,56')
    expect(formatBRL(-5)).toBe('-R$ 0,05')
    expect(formatBRL(0)).toBe('R$ 0,00')
    expect(formatBRL(100)).toBe('R$ 1,00')
    expect(formatBRL(123456789)).toBe('R$ 1.234.567,89')
    expect(formatBRL(-123456)).toBe('-R$ 1.234,56')
  })
})

describe('parseBRL', () => {
  it('lê os formatos aceitos', () => {
    expect(parseBRL('1.234,56')).toBe(123456)
    expect(parseBRL('1234,5')).toBe(123450)
    expect(parseBRL('R$ 12')).toBe(1200)
    expect(parseBRL('12.5')).toBe(1250)
    expect(parseBRL('R$ 1.234.567,89')).toBe(123456789)
    expect(parseBRL('-R$ 3,10')).toBe(-310)
    expect(parseBRL(' 0,07 ')).toBe(7)
    expect(parseBRL('1.234')).toBe(123400)
    expect(parseBRL('0,50')).toBe(50)
    expect(parseBRL('0.5')).toBe(50)
  })
  it('recusa texto que não é valor', () => {
    expect(parseBRL('')).toBeNull()
    expect(parseBRL('   ')).toBeNull()
    expect(parseBRL('abc')).toBeNull()
    expect(parseBRL('#REF!')).toBeNull()
    expect(parseBRL('12,34,5')).toBeNull()
    expect(parseBRL('R$')).toBeNull()
    expect(parseBRL('0.123')).toBeNull()
    expect(parseBRL('0.123,45')).toBeNull()
  })
})

describe('formatPct', () => {
  it('formata fração como porcentagem', () => {
    expect(formatPct(0.3125)).toBe('31,3%')
    expect(formatPct(null)).toBe('—')
    expect(formatPct(0)).toBe('0,0%')
    expect(formatPct(-0.05)).toBe('-5,0%')
  })
})
