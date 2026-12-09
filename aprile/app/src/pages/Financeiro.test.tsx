// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Role } from '../lib/can'

const h = vi.hoisted(() => ({
  role: 'dona' as Role,
  acesso: { ver: true, admin: false, socios: false },
  rpc: vi.fn(),
  gate: null as Promise<void> | null,
  tabelas: [] as string[],
  pendentes: 0,
}))

function builder(resultado: () => unknown) {
  const b: Record<string, unknown> = {}
  for (const m of ['select', 'eq', 'order']) b[m] = () => b
  b.then = (res: (v: unknown) => unknown, rej: (e: unknown) => unknown) => (h.gate ?? Promise.resolve()).then(() => resultado()).then(res, rej)
  return b
}
const sbFalso = {
  from: (t: string) => builder(() => (t === 'restaurants' ? { data: [{ timezone: 'America/Bahia' }], error: null } : { data: [], count: h.pendentes, error: null })),
  rpc: (...a: unknown[]) => h.rpc(...a),
}
vi.mock('../lib/supabase', () => ({ getSupabase: () => sbFalso }))
vi.mock('../lib/session-context', () => ({
  useSession: () => ({ user: { id: 'u1' }, current: { restaurantId: 'r1', role: h.role } }),
}))

import Financeiro from './Financeiro'
import { useFinAcesso } from '../fin/useFinAcesso'
import { useSession } from '../lib/session-context'

function Com({ aba }: { aba?: string }) {
  const { current } = useSession()
  const acesso = useFinAcesso(current?.restaurantId ?? null, current?.role ?? null)
  return <Financeiro aba={aba} acesso={acesso} />
}

beforeEach(() => {
  h.role = 'dona'
  h.acesso = { ver: true, admin: false, socios: false }
  h.pendentes = 0
  h.rpc.mockImplementation(async (nome: string) =>
    nome === 'fin_access' ? { data: [h.acesso], error: null } : { data: null, error: null })
})
afterEach(() => {
  cleanup()
  vi.clearAllMocks()
})

describe('Financeiro', () => {
  it('a dona vê todas as abas', async () => {
    render(<Com aba="painel" />)
    for (const t of ['Lançar', 'Livro caixa', 'Vendas', 'Painel', 'DRE', 'Fluxo de caixa', 'Sócios', 'Cardápio', 'Configurar'])
      expect(await screen.findByRole('link', { name: t })).toBeTruthy()
  })

  it('a aba Conferir aparece para admin, com o contador', async () => {
    h.acesso = { ver: true, admin: true, socios: true }
    h.pendentes = 3
    render(<Com aba="painel" />)
    expect(await screen.findByRole('link', { name: 'Conferir (3)' })).toBeTruthy()
  })

  it('a aba Conferir fica sem número quando não há pendentes', async () => {
    h.acesso = { ver: true, admin: true, socios: true }
    render(<Com aba="painel" />)
    expect(await screen.findByRole('link', { name: 'Conferir' })).toBeTruthy()
  })

  it('a aba Notas aparece para admin logo depois de Conferir', async () => {
    h.acesso = { ver: true, admin: true, socios: true }
    render(<Com aba="painel" />)
    const links = (await screen.findAllByRole('link')).map((a) => a.textContent)
    expect(links.indexOf('Notas')).toBe(links.indexOf('Conferir') + 1)
    expect(links.indexOf('Notas')).toBeGreaterThan(0)
  })

  it('a aba Insumos aparece para admin logo depois de Cardápio', async () => {
    h.acesso = { ver: true, admin: true, socios: true }
    render(<Com aba="painel" />)
    const links = (await screen.findAllByRole('link')).map((a) => a.textContent)
    expect(links.indexOf('Insumos')).toBe(links.indexOf('Cardápio') + 1)
    expect(links.indexOf('Insumos')).toBeGreaterThan(0)
  })

  it('gerente não vê a aba Insumos', async () => {
    h.role = 'gerente'
    h.acesso = { ver: true, admin: false, socios: false }
    render(<Com />)
    await screen.findByRole('link', { name: 'Painel' })
    expect(screen.queryByRole('link', { name: 'Insumos' })).toBeNull()
  })

  it('gerente não vê a aba Notas', async () => {
    h.role = 'gerente'
    h.acesso = { ver: true, admin: false, socios: false }
    render(<Com />)
    await screen.findByRole('link', { name: 'Painel' })
    expect(screen.queryByRole('link', { name: 'Notas' })).toBeNull()
  })

  it('gerente não vê a aba Conferir', async () => {
    h.role = 'gerente'
    h.acesso = { ver: true, admin: false, socios: false }
    render(<Com />)
    await screen.findByRole('link', { name: 'Painel' })
    expect(screen.queryByRole('link', { name: /Conferir/ })).toBeNull()
  })

  it('gerente não liberada vê o aviso', async () => {
    h.role = 'gerente'
    h.acesso = { ver: false, admin: false, socios: false }
    render(<Com />)
    expect(await screen.findByText('O financeiro não foi liberado para a sua função. Fale com a dona.')).toBeTruthy()
    expect(screen.queryByRole('link', { name: 'Painel' })).toBeNull()
  })

  it('gerente liberada não vê Sócios nem Configurar', async () => {
    h.role = 'gerente'
    h.acesso = { ver: true, admin: false, socios: false }
    render(<Com />)
    await screen.findByRole('link', { name: 'Painel' })
    expect(screen.queryByRole('link', { name: 'Sócios' })).toBeNull()
    expect(screen.queryByRole('link', { name: 'Configurar' })).toBeNull()
  })

  it('chama fin_ensure_recurring uma vez', async () => {
    const { rerender } = render(<Com aba="painel" />)
    await waitFor(() => expect(h.rpc.mock.calls.filter((c) => c[0] === 'fin_ensure_recurring')).toHaveLength(1))
    rerender(<Com aba="dre" />)
    await new Promise((r) => setTimeout(r, 20))
    const c = h.rpc.mock.calls.filter((x) => x[0] === 'fin_ensure_recurring')
    expect(c).toHaveLength(1)
    expect(c[0][1]).toMatchObject({ rid: 'r1' })
    expect(c[0][1].p_month).toMatch(/^\d{4}-\d{2}-01$/)
  })

  it('Lançar só aparece depois do fuso carregar e não reinicia depois', async () => {
    let abrirGate!: () => void
    h.gate = new Promise<void>((r) => { abrirGate = r })
    render(<Com aba="lancar" />)
    expect(await screen.findByText('Carregando...')).toBeTruthy()
    expect(screen.queryByLabelText('Valor')).toBeNull()
    abrirGate()
    const valor = (await screen.findByLabelText('Valor')) as HTMLInputElement
    fireEvent.change(valor, { target: { value: '12' } })
    await new Promise((r) => setTimeout(r, 30))
    expect((screen.getByLabelText('Valor') as HTMLInputElement).value).toBe('12')
    h.gate = null
  })
})
