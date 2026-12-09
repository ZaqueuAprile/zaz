// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({
  rpc: vi.fn(),
  meses: [] as Array<Record<string, unknown>>,
  entradas: [] as Array<Record<string, unknown>>,
}))

// Mesmo plano e valores do fixture da Task 4 (dre.test.ts): receita líquida 1.050,00 e resultado 160,00.
const GRUPOS = [
  'receita', 'deducoes', 'cmv_comida', 'cmv_bebidas', 'cmv_embalagens', 'cmo_eventual', 'tarifas', 'impostos',
  'ocupacao', 'utilidades', 'administrativas', 'marketing', 'manutencao', 'terceirizados', 'pessoal', 'retirada',
  'financeiras', 'nao_operacional', 'so_caixa',
]
const VALORES: Record<string, number> = {
  receita: 10000, deducoes: 5000, cmv_comida: 20000, cmv_bebidas: 8000, cmv_embalagens: 2000, cmo_eventual: 1000,
  tarifas: 3000, impostos: 6000, ocupacao: 8000, utilidades: 3000, administrativas: 2000, marketing: 1000,
  manutencao: 1000, terceirizados: 1500, pessoal: 22000, retirada: 10000, financeiras: 500, nao_operacional: 4000, so_caixa: 777,
}
const CONTAS = GRUPOS.flatMap((g, i) => [
  { id: `c-${g}`, parent_id: null, level: 'conta', name: `Conta ${g}`, dre_group: g, partner_kind: null, sort: i },
  { id: `f-${g}`, parent_id: `c-${g}`, level: 'folha', name: `Folha ${g}`, dre_group: g, partner_kind: g === 'retirada' ? 'pro_labore' : null, sort: 1 },
])
const TOTAIS = Object.entries(VALORES).map(([g, cents]) => ({ month: '2026-08-01', account_id: `f-${g}`, cents }))
const VENDAS = [
  { day: '2026-08-03', payment_method: 'pix', channel: 'salao', cents: 60000, orders: 0 },
  { day: '2026-08-04', payment_method: 'credito', channel: 'delivery', cents: 40000, orders: 0 },
]

function builder(t: string) {
  const b: Record<string, unknown> = {}
  for (const m of ['select', 'eq', 'gte', 'lte', 'order', 'maybeSingle']) b[m] = () => b
  b.then = (res: (v: unknown) => unknown, rej: (e: unknown) => unknown) => {
    const data = t === 'fin_accounts' ? CONTAS : t === 'fin_months' ? h.meses : t === 'fin_entries' ? h.entradas : null
    return Promise.resolve({ data, error: null }).then(res, rej)
  }
  return b
}
const sbFalso = { from: (t: string) => builder(t), rpc: (...a: unknown[]) => h.rpc(...a) }
vi.mock('../../lib/supabase', () => ({ getSupabase: () => sbFalso }))

import Dre from './Dre'

const linha = (nome: string) => screen.getByText(nome).closest('tr') as HTMLElement

beforeEach(() => {
  h.meses = []
  h.entradas = []
  h.rpc.mockImplementation(async (nome: string) => {
    if (nome === 'fin_month_totals') return { data: TOTAIS, error: null }
    if (nome === 'fin_sales_days') return { data: VENDAS, error: null }
    return { data: null, error: null }
  })
})
afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  vi.clearAllMocks()
})

const ver = (p: Partial<React.ComponentProps<typeof Dre>> = {}) =>
  render(<Dre rid="r1" timezone="America/Bahia" mesInicial="2026-08-01" nomeRestaurante="Casa Teste" {...p} />)

describe('Dre', () => {
  it('mostra receita líquida e resultado operacional do fixture', async () => {
    ver()
    await screen.findByText('Receita líquida')
    expect(within(linha('Receita líquida')).getAllByText('R$ 1.050,00').length).toBeGreaterThan(0)
    expect(within(linha('Resultado operacional')).getAllByText('R$ 160,00').length).toBeGreaterThan(0)
    // sem mês anterior nem ano passado: comparativos com —
    expect(within(linha('Receita líquida')).getAllByText('—').length).toBeGreaterThanOrEqual(2)
  })

  it('pede 24 meses de uma vez', async () => {
    ver()
    await screen.findByText('Receita líquida')
    expect(h.rpc).toHaveBeenCalledWith('fin_month_totals', { rid: 'r1', p_from: '2024-09-01', p_to: '2026-08-31' })
  })

  it('a dona fecha o mês depois de confirmar', async () => {
    ver({ admin: true })
    fireEvent.click(await screen.findByRole('button', { name: 'Fechar mês' }))
    expect(h.rpc).not.toHaveBeenCalledWith('fin_close_month', expect.anything())
    fireEvent.click(screen.getByRole('button', { name: 'Sim, fechar o mês' }))
    await waitFor(() => expect(h.rpc).toHaveBeenCalledWith('fin_close_month', { rid: 'r1', p_month: '2026-08-01' }))
  })

  it('sem ser admin não há Fechar mês', async () => {
    ver({ admin: false })
    await screen.findByText('Receita líquida')
    expect(screen.queryByRole('button', { name: 'Fechar mês' })).toBeNull()
  })

  it('erro ao fechar passa por mensagemErro', async () => {
    h.rpc.mockImplementation(async (nome: string) => {
      if (nome === 'fin_close_month') return { data: null, error: { code: 'XX' } }
      return { data: nome === 'fin_month_totals' ? TOTAIS : nome === 'fin_sales_days' ? VENDAS : null, error: null }
    })
    ver({ admin: true })
    fireEvent.click(await screen.findByRole('button', { name: 'Fechar mês' }))
    fireEvent.click(screen.getByRole('button', { name: 'Sim, fechar o mês' }))
    expect((await screen.findByRole('alert')).textContent).toBe('Não foi possível salvar. Tente de novo.')
  })

  it('mês fechado mostra o selo e a reabertura exige o motivo', async () => {
    h.meses = [{ month: '2026-08-01', closed_at: '2026-09-02T15:00:00Z' }]
    ver({ admin: true })
    expect(await screen.findByText('Mês fechado em 02/09/2026')).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Fechar mês' })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Reabrir' }))
    fireEvent.click(screen.getByRole('button', { name: 'Confirmar reabertura' }))
    expect(await screen.findByText('Escreva o motivo.')).toBeTruthy()
    expect(h.rpc).not.toHaveBeenCalledWith('fin_reopen_month', expect.anything())
    fireEvent.change(screen.getByLabelText('Motivo'), { target: { value: ' ajuste ' } })
    fireEvent.click(screen.getByRole('button', { name: 'Confirmar reabertura' }))
    await waitFor(() =>
      expect(h.rpc).toHaveBeenCalledWith('fin_reopen_month', { rid: 'r1', p_month: '2026-08-01', p_reason: 'ajuste' }),
    )
  })

  it('gerente liberada: sem retirada dos sócios e com o resultado antes da retirada', async () => {
    ver({ semRetirada: true })
    await screen.findByText('Receita líquida')
    expect(screen.queryByText('Retirada dos sócios')).toBeNull()
    expect(screen.getByText('Resultado antes da retirada dos sócios')).toBeTruthy()
    expect(screen.queryByText('Resultado operacional')).toBeNull()
  })

  it('Imprimir / PDF chama window.print', async () => {
    const print = vi.spyOn(window, 'print').mockImplementation(() => {})
    ver()
    fireEvent.click(await screen.findByRole('button', { name: 'Imprimir / PDF' }))
    expect(print).toHaveBeenCalledTimes(1)
  })

  it('cabeçalho de impressão com restaurante e mês', async () => {
    ver()
    await screen.findByText('Receita líquida')
    const cab = document.querySelector('.dre-cab') as HTMLElement
    expect(cab.textContent).toContain('Casa Teste')
    expect(cab.textContent).toContain('agosto de 2026')
  })

  it('avisa quando o mês veio em totais da planilha', async () => {
    h.entradas = [{ id: 'e1', account_id: 'f-ocupacao', description: 'Total do mês (planilha)', amount_cents: 8000, competence_on: '2026-08-01', paid_on: null, status: 'confirmado' }]
    ver()
    expect(await screen.findByText('Mês importado em totais')).toBeTruthy()
  })

  it('toque numa folha lista os lançamentos e leva ao livro caixa', async () => {
    h.entradas = [{ id: 'e2', account_id: 'f-ocupacao', description: 'Aluguel agosto', amount_cents: 8000, competence_on: '2026-08-05', paid_on: '2026-08-06', status: 'confirmado' }]
    ver()
    fireEvent.click(await screen.findByRole('button', { name: 'Expandir Despesas fixas' }))
    fireEvent.click(screen.getByRole('button', { name: 'Expandir Ocupação' }))
    fireEvent.click(screen.getByRole('button', { name: 'Expandir Conta ocupacao' }))
    fireEvent.click(screen.getByRole('button', { name: 'Folha ocupacao' }))
    expect(await screen.findByText('Aluguel agosto')).toBeTruthy()
    const link = screen.getByRole('link', { name: 'Ver no Livro caixa' })
    expect(link.getAttribute('href')).toBe('#/financeiro/livro/2026-08-01/f-ocupacao')
  })

  it('indicadores e bloco não operacional com Saldo', async () => {
    ver()
    await screen.findByText('Receita líquida')
    expect(screen.getByText('Informações não operacionais')).toBeTruthy()
    expect(within(screen.getByText('Saldo').closest('tr') as HTMLElement).getAllByText('R$ 120,00').length).toBeGreaterThan(0)
    expect(screen.getByText('Prime cost')).toBeTruthy()
  })

  it('ticket médio digitado no mês aparece no lugar do calculado', async () => {
    h.meses = [{ month: '2026-08-01', staff_count: null, orders: 40, ticket_salao_cents: 6500, ticket_delivery_cents: null, closed_at: null }]
    ver()
    const rot = await screen.findByText('Ticket médio salão')
    expect(rot.parentElement!.textContent).toContain('R$ 65,00')
    expect(screen.getByText('Ticket médio delivery').parentElement!.textContent).toContain('—')
  })
})
