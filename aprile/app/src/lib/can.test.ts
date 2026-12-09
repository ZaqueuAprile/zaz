import { describe, expect, it } from 'vitest'
import { can, type Action, type Role } from './can'

const ACOES: Action[] = ['ver_bot', 'reconectar_bot', 'ver_reservas', 'forcar_reserva', 'configurar_reservas', 'ver_equipe', 'gerir', 'ver_financeiro']
const TUDO = ACOES
const ESPERADO: Record<Role, Action[]> = {
  dona: TUDO,
  suporte: TUDO,
  gerente: TUDO,
  atendente: ['ver_bot', 'ver_reservas'],
  cozinha: [],
}

describe('can (matriz função x ação)', () => {
  const casos = (Object.keys(ESPERADO) as Role[]).flatMap((r) => ACOES.map((a) => [r, a, ESPERADO[r].includes(a)] as const))
  it.each(casos)('%s / %s -> %s', (role, acao, esperado) => {
    expect(can(role, acao)).toBe(esperado)
  })
  it('sem função nada', () => {
    for (const a of ACOES) expect(can(null, a)).toBe(false)
  })
})
