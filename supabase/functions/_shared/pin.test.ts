import { describe, expect, it } from 'vitest'
import { hashPin, isValidPin, verifyPin } from './pin.ts'

describe('pin', () => {
  it('verifica PIN correto e rejeita errado', async () => {
    const h = await hashPin('123456')
    expect(h).toMatch(/^pbkdf2\$100000\$[^$]+\$[^$]+$/)
    expect(await verifyPin('123456', h)).toBe(true)
    expect(await verifyPin('123457', h)).toBe(false)
  })
  it('hashes do mesmo PIN diferem (sal)', async () => {
    expect(await hashPin('123456')).not.toBe(await hashPin('123456'))
  })
  it('hash armazenado malformado -> false', async () => {
    expect(await verifyPin('123456', 'lixo')).toBe(false)
  })
  it('isValidPin exige exatamente 6 dígitos', () => {
    expect(isValidPin('123456')).toBe(true)
    expect(isValidPin('12345')).toBe(false)
    expect(isValidPin('1234567')).toBe(false)
    expect(isValidPin('12a456')).toBe(false)
  })
})
