// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({
  vendas: [] as Record<string, unknown>[],
  upsert: vi.fn(),
  erro: false,
}))

const P = (price: number, cost: number | null) => [{ item_id: 'x', since: '2026-01-01', price_cents: price, cost_cents: cost }]
const ITENS = [
  { id: 'a', name: 'Estrela1', category: 'massas', menu_item_prices: P(5000, 1000) },
  { id: 'b', name: 'Burro1', category: 'massas', menu_item_prices: P(3000, 2000) },
  { id: 'c', name: 'Quebra1', category: 'massas', menu_item_prices: P(6000, 1000) },
  { id: 'd', name: 'Cao1', category: 'massas', menu_item_prices: P(2000, 1500) },
  { id: 'e', name: 'Semcusto1', category: 'massas', menu_item_prices: P(4000, null) },
  { id: 'f', name: 'Suco', category: 'bebidas', menu_item_prices: P(800, 200) },
]

function tabela(t: string) {
  const b: Record<string, unknown> = {}
  for (const m of ['select', 'eq', 'order']) b[m] = () => b
  b.upsert = (v: unknown, o: unknown) => { h.upsert(t, v, o); return Promise.resolve({ data: null, error: null }) }
  b.then = (res: (v: unknown) => unknown, rej: (e: unknown) => unknown) =>
    Promise.resolve(h.erro ? { data: null, error: { message: 'x' } } : { data: t === 'menu_items' ? ITENS : t === 'menu_sales' ? h.vendas : null, error: null }).then(res, rej)
  return b
}
vi.mock('../../lib/supabase', () => ({ getSupabase: () => ({ from: (t: string) => tabela(t) }) }))

import Cardapio from './Cardapio'

const S = (item_id: string, quantity: number, start = '2026-08-01', end = '2026-08-31') => ({ item_id, quantity, amount_cents: 0, period_start: start, period_end: end })

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date('2026-09-15T15:00:00Z'))
  h.erro = false
  h.vendas = [S('a', 100), S('b', 80), S('c', 5), S('d', 5), S('e', 50), S('f', 10), S('a', 1, '2026-07-01', '2026-07-31')]
})
afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.clearAllMocks()
})

describe('Cardapio', () => {
  it('um item em cada quadrante, e o sem custo à parte', async () => {
    render(<Cardapio rid="r1" timezone="America/Bahia" admin={false} />)
    const q = async (n: string) => within(await screen.findByRole('region', { name: n }))
    expect((await q('Estrela')).getByText('Estrela1')).toBeTruthy()
    expect((await q('Burro de carga')).getByText('Burro1')).toBeTruthy()
    expect((await q('Quebra-cabeça')).getByText('Quebra1')).toBeTruthy()
    expect((await q('Cão')).getByText('Cao1')).toBeTruthy()
    expect((await q('Sem custo')).getByText('Semcusto1')).toBeTruthy()
    expect(screen.getByText('Importar produtos do Saipos: em breve')).toBeTruthy()
  })

  it('filtra por categoria', async () => {
    render(<Cardapio rid="r1" timezone="America/Bahia" admin={false} />)
    await screen.findByRole('region', { name: 'Estrela' })
    fireEvent.change(screen.getByLabelText('Categoria'), { target: { value: 'bebidas' } })
    expect(screen.queryByText('Burro1')).toBeNull()
    expect(screen.getAllByText('Suco').length).toBeGreaterThan(0)
  })

  it('gerente não vê botões de edição', async () => {
    render(<Cardapio rid="r1" timezone="America/Bahia" admin={false} />)
    await screen.findByRole('region', { name: 'Estrela' })
    expect(screen.queryByRole('button', { name: /Editar/ })).toBeNull()
  })

  it('admin edita o custo e grava preço com data de hoje', async () => {
    render(<Cardapio rid="r1" timezone="America/Bahia" admin />)
    await screen.findByRole('region', { name: 'Estrela' })
    fireEvent.click(screen.getByRole('button', { name: 'Editar Semcusto1' }))
    fireEvent.change(screen.getByLabelText('Custo de Semcusto1'), { target: { value: '12,34' } })
    fireEvent.click(screen.getByRole('button', { name: 'Salvar Semcusto1' }))
    await waitFor(() => expect(h.upsert).toHaveBeenCalled())
    expect(h.upsert.mock.calls[0][1]).toEqual({ item_id: 'e', since: '2026-09-15', price_cents: 4000, cost_cents: 1234 })
  })

  it('valor inválido bloqueia o salvamento', async () => {
    render(<Cardapio rid="r1" timezone="America/Bahia" admin />)
    await screen.findByRole('region', { name: 'Estrela' })
    fireEvent.click(screen.getByRole('button', { name: 'Editar Estrela1' }))
    fireEvent.change(screen.getByLabelText('Preço de Estrela1'), { target: { value: 'xx' } })
    fireEvent.click(screen.getByRole('button', { name: 'Salvar Estrela1' }))
    expect(await screen.findByText('Informe valores válidos.')).toBeTruthy()
    expect(h.upsert).not.toHaveBeenCalled()
  })

  it('sem vendas mostra o aviso', async () => {
    h.vendas = []
    render(<Cardapio rid="r1" timezone="America/Bahia" admin={false} />)
    expect(await screen.findByText('Ainda não há vendas de produtos. Importar produtos do Saipos: em breve')).toBeTruthy()
  })

  it('falha mostra erro e nenhum número', async () => {
    h.erro = true
    render(<Cardapio rid="r1" timezone="America/Bahia" admin={false} />)
    expect(await screen.findByRole('alert')).toBeTruthy()
    expect(screen.queryByText('Estrela1')).toBeNull()
  })

  it('o período usa o preço que valia nele: edição de hoje não muda a classe de agosto', async () => {
    const precos = ITENS[0].menu_item_prices
    ITENS[0].menu_item_prices = [...precos, { item_id: 'a', since: '2026-09-15', price_cents: 5000, cost_cents: 4900 }]
    try {
      render(<Cardapio rid="r1" timezone="America/Bahia" admin />)
      const estrela = within(await screen.findByRole('region', { name: 'Estrela' }))
      expect(estrela.getByText('Estrela1')).toBeTruthy()
      const linha = screen.getByRole('button', { name: 'Editar Estrela1' }).closest('tr')!
      expect(linha.textContent).toContain('R$ 10,00')
      expect(linha.textContent).toContain('Vale a partir de hoje')
      expect(linha.textContent).toContain('R$ 49,00')
      fireEvent.click(screen.getByRole('button', { name: 'Editar Estrela1' }))
      expect((screen.getByLabelText('Custo de Estrela1') as HTMLInputElement).value).toBe('49,00')
    } finally {
      ITENS[0].menu_item_prices = precos
    }
  })
})
