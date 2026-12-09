// @vitest-environment jsdom
import { cleanup, render } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import Barras from './Barras'

afterEach(cleanup)

describe('Barras', () => {
  it('valores positivos crescem a partir da linha de base', () => {
    const { container } = render(<Barras dados={[{ rotulo: 'a', valor: 100 }, { rotulo: 'b', valor: 50 }]} />)
    const r = [...container.querySelectorAll('rect')]
    expect(r).toHaveLength(2)
    expect(r[0].getAttribute('fill')).toBe('var(--gold)')
    expect(Number(r[0].getAttribute('height'))).toBeGreaterThan(Number(r[1].getAttribute('height')))
    expect(Number(r[0].getAttribute('y')) + Number(r[0].getAttribute('height'))).toBeCloseTo(142)
  })

  it('valor negativo desce abaixo do zero, em vermelho', () => {
    const { container } = render(<Barras dados={[{ rotulo: 'a', valor: 100 }, { rotulo: 'b', valor: -100 }]} />)
    const [pos, neg] = [...container.querySelectorAll('rect')]
    const zero = Number(pos.getAttribute('y')) + Number(pos.getAttribute('height'))
    expect(Number(neg.getAttribute('y'))).toBeCloseTo(zero)
    expect(Number(neg.getAttribute('height'))).toBeGreaterThan(0)
    expect(neg.getAttribute('fill')).toBe('var(--bad)')
  })

  it('aceita um título próprio', () => {
    const { getByRole } = render(<Barras titulo="Saldo previsto" dados={[{ rotulo: 'a', valor: 1 }]} />)
    expect(getByRole('img').getAttribute('aria-label')).toBe('Saldo previsto')
  })
})
