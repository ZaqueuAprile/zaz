// @vitest-environment jsdom
import { act, render, screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { criarSalvamento } from '../lib/salvamento'
import IndicadorSalvo from './IndicadorSalvo'

describe('IndicadorSalvo', () => {
  it('não aparece antes de qualquer gravação; depois mostra salvando, salvo com a hora e falha', () => {
    const s = criarSalvamento(() => new Date(2026, 11, 10, 14, 32))
    const { container } = render(<IndicadorSalvo salvamento={s} />)
    expect(container.textContent).toBe('')
    let fim = () => {}
    act(() => { const f = s.iniciar(); fim = () => f(true) })
    expect(screen.getByRole('status').textContent).toContain('Salvando')
    act(() => fim())
    expect(screen.getByRole('status').textContent).toContain('Salvo às 14:32')
    act(() => s.iniciar()(false))
    expect(screen.getByRole('status').textContent).toContain('Não foi salvo')
  })
})
