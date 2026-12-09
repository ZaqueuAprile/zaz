// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({
  moves: [] as { partner_id: string | null; month: string; partner_kind: string; cents: number }[],
  insert: vi.fn(),
  insertErro: null as { code: string } | null,
  erroRpc: false,
}))

const CONTAS = [
  { id: 'c-con', parent_id: null, level: 'conta', name: 'Deduções', dre_group: 'deducoes', partner_kind: null, sort: 1 },
  { id: 'f-con', parent_id: 'c-con', level: 'folha', name: 'Consumo dos sócios', dre_group: 'deducoes', partner_kind: 'consumo_socio', sort: 1 },
  { id: 'c-ven', parent_id: null, level: 'conta', name: 'Vendas', dre_group: 'receita', partner_kind: null, sort: 3 },
  { id: 'f-ven', parent_id: 'c-ven', level: 'folha', name: 'Vendas em dinheiro', dre_group: 'receita', partner_kind: null, sort: 1 },
  { id: 'f-apo', parent_id: 'c-con', level: 'folha', name: 'Aporte', dre_group: 'deducoes', partner_kind: 'aporte', sort: 2 },
]
const SOCIOS = [
  { id: 'p1', restaurant_id: 'r1', name: 'Ana', active: true },
  { id: 'p2', restaurant_id: 'r1', name: 'Beto', active: false },
  { id: 'p3', restaurant_id: 'r1', name: 'Caio', active: false },
]
const LANCS = [
  { id: 'e1', kind: 'entrada', amount_cents: 1000, description: 'Aporte inicial', account_id: 'f-apo', partner_id: 'p1', competence_on: '2026-09-03', status: 'confirmado', paid_on: '2026-09-03' },
  { id: 'e2', kind: 'saida', amount_cents: 700, description: 'Notinha sem dono', account_id: 'f-con', partner_id: null, competence_on: '2026-09-04', status: 'confirmado', paid_on: null },
  { id: 'e3', kind: 'entrada', amount_cents: 99000, description: 'Venda do salão', account_id: 'f-ven', partner_id: null, competence_on: '2026-09-05', status: 'confirmado', paid_on: '2026-09-05' },
]

function tabela(t: string) {
  const b: Record<string, unknown> = {}
  for (const m of ['select', 'eq', 'neq', 'gte', 'lte', 'order']) b[m] = () => b
  b.insert = (v: unknown) => {
    h.insert(t, v)
    const r = { data: null, error: h.insertErro }
    const c: Record<string, unknown> = { select: () => c, single: () => Promise.resolve(r) }
    c.then = (res: (v: unknown) => unknown, rej: (e: unknown) => unknown) => Promise.resolve(r).then(res, rej)
    return c
  }
  b.then = (res: (v: unknown) => unknown, rej: (e: unknown) => unknown) =>
    Promise.resolve({ data: t === 'fin_accounts' ? CONTAS : t === 'fin_partners' ? SOCIOS : t === 'fin_entries' ? LANCS : null, error: null }).then(res, rej)
  return b
}
const sbFalso = {
  from: (t: string) => tabela(t),
  rpc: async (n: string) => {
    if (h.erroRpc) return { data: null, error: { message: 'x' } }
    return n === 'fin_partner_moves' ? { data: h.moves, error: null } : { data: null, error: null }
  },
}
vi.mock('../../lib/supabase', () => ({ getSupabase: () => sbFalso }))

import Socios from './Socios'

const AGORA = new Date('2026-09-15T15:00:00Z')

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(AGORA)
  h.erroRpc = false
  h.insertErro = null
  h.moves = [
    { partner_id: 'p1', month: '2026-09-01', partner_kind: 'aporte', cents: 1000 },
    { partner_id: 'p1', month: '2026-09-01', partner_kind: 'emprestimo_socio', cents: 500 },
    { partner_id: 'p1', month: '2026-09-01', partner_kind: 'devolucao', cents: 200 },
    { partner_id: 'p1', month: '2026-09-01', partner_kind: 'consumo_socio', cents: 150 },
    { partner_id: 'p1', month: '2026-09-01', partner_kind: 'pro_labore', cents: 3000 },
    { partner_id: 'p1', month: '2026-08-01', partner_kind: 'aporte', cents: 2000 },
    { partner_id: 'p2', month: '2026-09-01', partner_kind: 'aporte', cents: 999 },
    { partner_id: null, month: '2026-09-01', partner_kind: 'consumo_socio', cents: 700 },
  ]
})
afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.clearAllMocks()
})

describe('Socios', () => {
  it('card com saldo do mês, acumulado e pró-labore fora do saldo', async () => {
    render(<Socios rid="r1" timezone="America/Bahia" />)
    const card = await screen.findByRole('region', { name: 'Ana' })
    expect(within(card).getByText('Saldo R$ 11,50')).toBeTruthy()
    expect(within(card).getByText('Saldo acumulado R$ 31,50')).toBeTruthy()
    const fora = within(card).getByText('Fora do saldo').parentElement as HTMLElement
    expect(within(fora).getByText(/R\$ 30,00/)).toBeTruthy()
  })

  it('sócio inativo com movimentos aparece marcado como inativo; sem movimentos, não aparece', async () => {
    render(<Socios rid="r1" timezone="America/Bahia" />)
    const beto = await screen.findByRole('region', { name: 'Beto' })
    expect(within(beto).getByText('inativo')).toBeTruthy()
    expect(within(beto).getByText('Saldo R$ 9,99')).toBeTruthy()
    expect(within(screen.getByRole('region', { name: 'Ana' })).queryByText('inativo')).toBeNull()
    expect(screen.queryByRole('region', { name: 'Caio' })).toBeNull()
  })

  it('linhas sem sócio viram o card Sem sócio', async () => {
    render(<Socios rid="r1" timezone="America/Bahia" />)
    const card = await screen.findByRole('region', { name: 'Sem sócio' })
    expect(within(card).getByText('Saldo -R$ 7,00')).toBeTruthy()
  })

  it('o card abre os lançamentos', async () => {
    render(<Socios rid="r1" timezone="America/Bahia" />)
    const card = await screen.findByRole('region', { name: 'Ana' })
    fireEvent.click(within(card).getByRole('button', { name: 'Ver lançamentos' }))
    expect(await within(card).findByText('Aporte inicial')).toBeTruthy()
  })

  it('Sem sócio lista só lançamentos de conta de sócio', async () => {
    render(<Socios rid="r1" timezone="America/Bahia" />)
    const card = await screen.findByRole('region', { name: 'Sem sócio' })
    fireEvent.click(within(card).getByRole('button', { name: 'Ver lançamentos' }))
    expect(await within(card).findByText('Notinha sem dono')).toBeTruthy()
    expect(within(card).queryByText('Venda do salão')).toBeNull()
  })

  it('falha ao carregar não mostra números', async () => {
    h.erroRpc = true
    render(<Socios rid="r1" timezone="America/Bahia" />)
    expect(await screen.findByRole('alert')).toBeTruthy()
    expect(screen.queryByRole('region', { name: 'Ana' })).toBeNull()
  })

  it('Notinha grava saída na folha de consumo com o sócio', async () => {
    render(<Socios rid="r1" timezone="America/Bahia" />)
    await screen.findByRole('region', { name: 'Ana' })
    fireEvent.click(screen.getByRole('button', { name: 'Notinha' }))
    fireEvent.change(screen.getByLabelText('Sócio'), { target: { value: 'p1' } })
    fireEvent.change(screen.getByLabelText('Valor'), { target: { value: '12,50' } })
    fireEvent.click(screen.getByRole('button', { name: 'Salvar notinha' }))
    await waitFor(() => expect(h.insert).toHaveBeenCalled())
    const [tab, v] = h.insert.mock.calls[0]
    expect(tab).toBe('fin_entries')
    expect(v).toMatchObject({
      restaurant_id: 'r1', kind: 'saida', amount_cents: 1250, account_id: 'f-con', partner_id: 'p1',
      competence_on: '2026-09-15', status: 'confirmado', paid_on: null,
    })
  })

  it('Notinha com valor inválido não grava; erro FIN02 mostra mensagem amigável', async () => {
    render(<Socios rid="r1" timezone="America/Bahia" />)
    await screen.findByRole('region', { name: 'Ana' })
    fireEvent.click(screen.getByRole('button', { name: 'Notinha' }))
    fireEvent.change(screen.getByLabelText('Sócio'), { target: { value: 'p1' } })
    fireEvent.change(screen.getByLabelText('Valor'), { target: { value: 'abc' } })
    fireEvent.click(screen.getByRole('button', { name: 'Salvar notinha' }))
    expect(await screen.findByText('Informe um valor válido.')).toBeTruthy()
    expect(h.insert).not.toHaveBeenCalled()
    h.insertErro = { code: 'FIN02' }
    fireEvent.change(screen.getByLabelText('Valor'), { target: { value: '5' } })
    fireEvent.click(screen.getByRole('button', { name: 'Salvar notinha' }))
    expect(await screen.findByText('Escolha o sócio desse lançamento.')).toBeTruthy()
  })
})
