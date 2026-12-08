// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import NovaSenha from './NovaSenha'

const sbFalso = { auth: { updateUser: vi.fn() } }
vi.mock('../lib/supabase', () => ({ getSupabase: () => sbFalso }))

afterEach(() => {
  cleanup()
  vi.clearAllMocks()
})

function preencher(a: string, b: string) {
  fireEvent.change(screen.getByLabelText('Nova senha'), { target: { value: a } })
  fireEvent.change(screen.getByLabelText('Repita a nova senha'), { target: { value: b } })
  fireEvent.click(screen.getByRole('button', { name: 'Salvar senha' }))
}

describe('NovaSenha', () => {
  it('exige 8 caracteres', () => {
    render(<NovaSenha />)
    preencher('curta', 'curta')
    expect(screen.getByRole('alert').textContent).toContain('8 caracteres')
    expect(sbFalso.auth.updateUser).not.toHaveBeenCalled()
  })
  it('exige confirmação igual', () => {
    render(<NovaSenha />)
    preencher('senhaboa123', 'senhaboa124')
    expect(screen.getByRole('alert').textContent).toContain('não são iguais')
  })
  it('salva e vai para o início', async () => {
    sbFalso.auth.updateUser.mockResolvedValue({ error: null })
    render(<NovaSenha />)
    preencher('senhaboa123', 'senhaboa123')
    await waitFor(() => expect(sbFalso.auth.updateUser).toHaveBeenCalledWith({ password: 'senhaboa123' }))
    await waitFor(() => expect(location.hash).toBe('#/inicio'))
  })
})
