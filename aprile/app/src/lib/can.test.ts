import { describe, expect, it } from 'vitest'
import { can } from './can'

describe('can', () => {
  it('cozinha não vê nada', () => {
    expect(can('cozinha', 'ver_reservas')).toBe(false)
    expect(can('cozinha', 'ver_bot')).toBe(false)
  })
  it('atendente vê bot e reservas mas não força nem gere', () => {
    expect(can('atendente', 'ver_bot')).toBe(true)
    expect(can('atendente', 'ver_reservas')).toBe(true)
    expect(can('atendente', 'forcar_reserva')).toBe(false)
    expect(can('atendente', 'reconectar_bot')).toBe(false)
    expect(can('atendente', 'ver_equipe')).toBe(false)
  })
  it('gerente, dona e suporte têm tudo', () => {
    expect(can('gerente', 'reconectar_bot')).toBe(true)
    for (const r of ['dona', 'gerente', 'suporte'] as const) {
      for (const a of ['forcar_reserva', 'configurar_reservas', 'ver_equipe', 'gerir'] as const) expect(can(r, a)).toBe(true)
    }
  })
  it('sem função nada', () => {
    expect(can(null, 'ver_bot')).toBe(false)
  })
})
