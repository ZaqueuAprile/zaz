// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

type Cb = (evento: string, session: unknown) => void
const h = vi.hoisted(() => ({ cb: null as null | ((e: string, s: unknown) => void), members: null as null | (() => Promise<unknown>), calls: 0 }))

function builder(resultado: () => Promise<unknown>) {
  const b: Record<string, unknown> = {}
  for (const m of ['select', 'eq', 'in']) b[m] = () => b
  b.then = (res: (v: unknown) => unknown, rej: (e: unknown) => unknown) => resultado().then(res, rej)
  return b
}

const sbFalso = {
  auth: {
    onAuthStateChange: (cb: Cb) => {
      h.cb = cb
      return { data: { subscription: { unsubscribe() {} } } }
    },
    signOut: vi.fn(async () => {}),
    updateUser: vi.fn(),
  },
  rpc: vi.fn(async () => ({ data: [{ ver: true, admin: false, socios: false }], error: null })),
  from: (tabela: string) =>
    builder(() => {
      if (tabela === 'members_public') {
        h.calls++
        return h.members!()
      }
      return Promise.resolve({ data: [{ id: 'r1', name: 'Aprile Centro' }], error: null })
    }),
}
vi.mock('./lib/supabase', () => ({ getSupabase: () => sbFalso, supabaseConfig: () => ({ url: 'u', anonKey: 'k' }) }))

import App from './App'

const USER = { id: 'u1' }
const linha = { data: [{ restaurant_id: 'r1', role: 'gerente', active: true }], error: null }
const comRole = (role: string) => ({ data: [{ restaurant_id: 'r1', role, active: true }], error: null })
const entrar = () => act(() => h.cb!('SIGNED_IN', { user: USER }))

beforeEach(() => {
  h.calls = 0
  location.hash = '#/inicio'
})
afterEach(() => cleanup())

describe('App', () => {
  it('não mostra "Sem acesso" enquanto os vínculos carregam', async () => {
    let liberar: (v: unknown) => void = () => {}
    h.members = () => new Promise((r) => (liberar = r))
    render(<App />)
    await act(() => h.cb!('INITIAL_SESSION', null))
    await entrar()
    expect(screen.queryByText('Sem acesso')).toBeNull()
    expect(screen.getByText('Carregando')).toBeTruthy()
    await act(async () => liberar(linha))
    await waitFor(() => expect(screen.getByText(/Aprile Centro/)).toBeTruthy())
  })

  it('erro na busca mostra "Tentar de novo" e recupera', async () => {
    h.members = vi.fn().mockResolvedValueOnce({ data: null, error: { message: 'x' } }).mockResolvedValue(linha)
    render(<App />)
    await entrar()
    const botao = await screen.findByRole('button', { name: 'Tentar de novo' })
    expect(screen.queryByText('Sem acesso')).toBeNull()
    fireEvent.click(botao)
    await waitFor(() => expect(screen.getByText(/Aprile Centro/)).toBeTruthy())
  })

  it('promessa rejeitada também encerra o carregamento', async () => {
    h.members = vi.fn().mockRejectedValueOnce(new Error('rede')).mockResolvedValue(linha)
    render(<App />)
    await entrar()
    expect(await screen.findByRole('button', { name: 'Tentar de novo' })).toBeTruthy()
  })

  it('refaz a busca no foco e perde a UI se o vínculo foi desativado', async () => {
    h.members = vi.fn().mockResolvedValueOnce(linha).mockResolvedValue({ data: [], error: null })
    render(<App />)
    await entrar()
    await screen.findByText(/Aprile Centro/)
    await act(async () => {
      window.dispatchEvent(new Event('focus'))
    })
    await waitFor(() => expect(screen.getByText('Sem acesso')).toBeTruthy())
    expect(h.calls).toBe(2)
  })

  it('refaz a busca em TOKEN_REFRESHED', async () => {
    h.members = vi.fn().mockResolvedValue(linha)
    render(<App />)
    await entrar()
    await screen.findByText(/Aprile Centro/)
    await act(async () => h.cb!('TOKEN_REFRESHED', { user: USER }))
    await waitFor(() => expect(h.calls).toBe(2))
  })

  it('com convite pendente, mudar o hash não tira a tela de nova senha até salvar', async () => {
    h.members = vi.fn().mockResolvedValue(linha)
    render(<App />)
    await act(() => h.cb!('PASSWORD_RECOVERY', { user: USER }))
    await screen.findByRole('button', { name: 'Salvar senha' })
    await act(async () => {
      location.hash = '#/inicio'
      window.dispatchEvent(new HashChangeEvent('hashchange'))
    })
    await new Promise((r) => setTimeout(r, 20))
    expect(screen.getByRole('button', { name: 'Salvar senha' })).toBeTruthy()
    expect(screen.queryByText(/Aprile Centro/)).toBeNull()
    sbFalso.auth.updateUser.mockResolvedValue({ error: null })
    fireEvent.change(screen.getByLabelText('Nova senha'), { target: { value: 'senhaboa123' } })
    fireEvent.change(screen.getByLabelText('Repita a nova senha'), { target: { value: 'senhaboa123' } })
    fireEvent.click(screen.getByRole('button', { name: 'Salvar senha' }))
    await waitFor(() => expect(screen.getByText(/Aprile Centro/)).toBeTruthy())
  })

  it('PASSWORD_RECOVERY leva à tela de nova senha', async () => {
    h.members = vi.fn().mockResolvedValue(linha)
    render(<App />)
    await act(() => h.cb!('PASSWORD_RECOVERY', { user: USER }))
    await waitFor(() => expect(screen.getByRole('button', { name: 'Salvar senha' })).toBeTruthy())
    expect(location.hash).toBe('#/nova-senha')
  })

  it('sair zera a exigência de nova senha: o próximo login normal não cai nela', async () => {
    h.members = vi.fn().mockResolvedValue(linha)
    render(<App />)
    await act(() => h.cb!('PASSWORD_RECOVERY', { user: USER }))
    await screen.findByRole('button', { name: 'Salvar senha' })
    await act(() => h.cb!('SIGNED_OUT', null))
    await entrar()
    await waitFor(() => expect(screen.getByText(/Aprile Centro/)).toBeTruthy())
    expect(screen.queryByRole('button', { name: 'Salvar senha' })).toBeNull()
  })

  it('menu mostra Financeiro para a dona e não para a atendente', async () => {
    h.members = vi.fn().mockResolvedValue(comRole('dona'))
    const { unmount } = render(<App />)
    await entrar()
    await screen.findAllByText(/Aprile Centro/)
    expect(screen.getAllByText('Financeiro').length).toBeGreaterThan(0)
    unmount()
    cleanup()
    h.members = vi.fn().mockResolvedValue(comRole('atendente'))
    render(<App />)
    await act(() => h.cb!('SIGNED_IN', { user: { id: 'u2' } }))
    await screen.findAllByText(/Aprile Centro/)
    await waitFor(() => expect(screen.queryByText('Financeiro')).toBeNull())
  })
})
