// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import Entrar from './Entrar'

beforeEach(() => {
  vi.stubEnv('VITE_SUPABASE_URL', 'https://x.supabase.co')
  vi.stubEnv('VITE_SUPABASE_ANON_KEY', 'anon')
})
afterEach(() => {
  cleanup()
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
})

describe('Entrar', () => {
  it('mostra as duas abas', () => {
    render(<Entrar />)
    expect(screen.getByRole('tab', { name: 'E-mail' })).toBeTruthy()
    expect(screen.getByRole('tab', { name: 'Código e PIN' })).toBeTruthy()
  })

  it('lista os nomes depois do código válido', async () => {
    const fetchFalso = vi.fn(async () => Response.json({ members: [{ id: 'm1', name: 'Ana' }, { id: 'm2', name: 'Bia' }] }))
    vi.stubGlobal('fetch', fetchFalso)
    render(<Entrar />)
    fireEvent.click(screen.getByRole('tab', { name: 'Código e PIN' }))
    fireEvent.change(screen.getByLabelText('Código do restaurante'), { target: { value: 'ABC' } })
    fireEvent.click(screen.getByRole('button', { name: 'Continuar' }))
    await waitFor(() => expect(screen.getByRole('option', { name: 'Ana' })).toBeTruthy())
    expect(screen.getByRole('option', { name: 'Bia' })).toBeTruthy()
    const [url, init] = fetchFalso.mock.calls[0] as unknown as [string, RequestInit]
    expect(url).toBe('https://x.supabase.co/functions/v1/staff-pin-login')
    expect(JSON.parse(init.body as string)).toEqual({ code: 'ABC', list: true })
  })

  it('código inválido mostra erro', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({ error: 'invalid' }, { status: 401 })))
    render(<Entrar />)
    fireEvent.click(screen.getByRole('tab', { name: 'Código e PIN' }))
    fireEvent.change(screen.getByLabelText('Código do restaurante'), { target: { value: 'X' } })
    fireEvent.click(screen.getByRole('button', { name: 'Continuar' }))
    await waitFor(() => expect(screen.getByRole('alert').textContent).toContain('incorreto'))
  })
})
