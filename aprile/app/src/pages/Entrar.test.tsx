// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import Entrar from './Entrar'

const sbFalso = {
  auth: { verifyOtp: vi.fn(), signInWithPassword: vi.fn() },
}
vi.mock('../lib/supabase', async (orig) => ({ ...(await orig<typeof import('../lib/supabase')>()), getSupabase: () => sbFalso }))

beforeEach(() => {
  vi.stubEnv('VITE_SUPABASE_URL', 'https://x.supabase.co')
  vi.stubEnv('VITE_SUPABASE_ANON_KEY', 'anon')
})
afterEach(() => {
  cleanup()
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
  vi.clearAllMocks()
})

describe('Entrar', () => {
  it('mostra as duas abas', () => {
    render(<Entrar />)
    expect(screen.getByRole('button', { name: 'E-mail' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Código e PIN' })).toBeTruthy()
  })

  it('lista os nomes depois do código válido', async () => {
    const fetchFalso = vi.fn(async () => Response.json({ members: [{ id: 'm1', name: 'Ana' }, { id: 'm2', name: 'Bia' }] }))
    vi.stubGlobal('fetch', fetchFalso)
    render(<Entrar />)
    fireEvent.click(screen.getByRole('button', { name: 'Código e PIN' }))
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
    fireEvent.click(screen.getByRole('button', { name: 'Código e PIN' }))
    fireEvent.change(screen.getByLabelText('Código do restaurante'), { target: { value: 'X' } })
    fireEvent.click(screen.getByRole('button', { name: 'Continuar' }))
    await waitFor(() => expect(screen.getByRole('alert').textContent).toContain('incorreto'))
  })

  async function ateOPin(resposta: Response) {
    const fetchFalso = vi.fn()
    fetchFalso.mockResolvedValueOnce(Response.json({ members: [{ id: 'm1', name: 'Ana' }] }))
    fetchFalso.mockResolvedValueOnce(resposta)
    vi.stubGlobal('fetch', fetchFalso)
    render(<Entrar />)
    fireEvent.click(screen.getByRole('button', { name: 'Código e PIN' }))
    fireEvent.change(screen.getByLabelText('Código do restaurante'), { target: { value: 'ABC' } })
    fireEvent.click(screen.getByRole('button', { name: 'Continuar' }))
    await waitFor(() => screen.getByRole('option', { name: 'Ana' }))
    fireEvent.change(screen.getByLabelText('PIN de 6 dígitos'), { target: { value: '123456' } })
    fireEvent.click(screen.getByRole('button', { name: 'Entrar' }))
    return fetchFalso
  }

  it('PIN certo troca o token por sessão com verifyOtp', async () => {
    sbFalso.auth.verifyOtp.mockResolvedValue({ error: null })
    const onEntrou = vi.fn()
    const f = await ateOPin(Response.json({ token_hash: 'th' }))
    await waitFor(() => expect(sbFalso.auth.verifyOtp).toHaveBeenCalledWith({ token_hash: 'th', type: 'magiclink' }))
    expect(JSON.parse((f.mock.calls[1] as unknown as [string, RequestInit])[1].body as string)).toEqual({ code: 'ABC', memberId: 'm1', pin: '123456' })
    expect(onEntrou).not.toHaveBeenCalled()
  })

  it('423 locked: bloqueio de 15 minutos do funcionário', async () => {
    await ateOPin(Response.json({ error: 'locked' }, { status: 423 }))
    await waitFor(() => expect(screen.getByRole('alert').textContent).toContain('bloqueado por 15 minutos'))
    expect(sbFalso.auth.verifyOtp).not.toHaveBeenCalled()
  })

  it('423 restaurant_locked: bloqueio do restaurante', async () => {
    await ateOPin(Response.json({ error: 'restaurant_locked' }, { status: 423 }))
    await waitFor(() => expect(screen.getByRole('alert').textContent).toContain('neste restaurante'))
  })

  it('PIN errado (401) mostra erro', async () => {
    await ateOPin(Response.json({ error: 'invalid' }, { status: 401 }))
    await waitFor(() => expect(screen.getByRole('alert').textContent).toContain('incorreto'))
  })

  it('login por e-mail separa credencial errada de falha de rede', async () => {
    render(<Entrar />)
    fireEvent.change(screen.getByLabelText('E-mail'), { target: { value: 'a@b.c' } })
    fireEvent.change(screen.getByLabelText('Senha'), { target: { value: 'x' } })
    sbFalso.auth.signInWithPassword.mockResolvedValueOnce({ error: { code: 'invalid_credentials', status: 400 } })
    fireEvent.click(screen.getByRole('button', { name: 'Entrar' }))
    await waitFor(() => expect(screen.getByRole('alert').textContent).toContain('incorretos'))
    sbFalso.auth.signInWithPassword.mockRejectedValueOnce(new Error('rede'))
    fireEvent.click(screen.getByRole('button', { name: 'Entrar' }))
    await waitFor(() => expect(screen.getByRole('alert').textContent).toContain('conexão'))
  })
})
