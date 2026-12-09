// @vitest-environment jsdom
import { cleanup, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({
  config: { opening_balance_on: '2026-01-01' } as { opening_balance_on: string | null } | null,
  caixa: [] as { day: string; in_cents: number; out_cents: number }[],
  saldos: {} as Record<string, number>,
  vendas: [] as { day: string; payment_method: string; channel: string; cents: number }[],
  pagar: [] as { id: string; due_on: string; cents: number; description: string; account_id: string }[],
  entradas: [] as Record<string, unknown>[],
  erroRpc: null as string | null,
}))

const CONTAS = [
  { id: 'c-alu', parent_id: null, level: 'conta', name: 'Aluguel e condomínio', dre_group: 'ocupacao', affects_cash: true, partner_kind: null, sort: 1 },
  { id: 'f-alu', parent_id: 'c-alu', level: 'folha', name: 'Aluguel', dre_group: 'ocupacao', affects_cash: true, partner_kind: null, sort: 1 },
  { id: 'c-out', parent_id: null, level: 'conta', name: 'Outras receitas', dre_group: 'receita', affects_cash: true, partner_kind: null, sort: 2 },
  { id: 'f-out', parent_id: 'c-out', level: 'folha', name: 'Aluguel de espaço', dre_group: 'receita', affects_cash: true, partner_kind: null, sort: 1 },
]

function tabela(t: string) {
  const b: Record<string, unknown> = {}
  for (const m of ['select', 'eq', 'neq', 'gte', 'lte', 'is', 'or', 'order', 'maybeSingle']) b[m] = () => b
  b.then = (res: (v: unknown) => unknown, rej: (e: unknown) => unknown) =>
    Promise.resolve({
      data: t === 'fin_accounts' ? CONTAS : t === 'fin_settings' ? h.config : t === 'fin_entries' ? h.entradas : null,
      error: null,
    }).then(res, rej)
  return b
}
const sbFalso = {
  from: (t: string) => tabela(t),
  rpc: async (n: string, a: Record<string, string>) => {
    if (h.erroRpc === n) return { data: null, error: { message: 'x' } }
    if (n === 'fin_cash_days') return { data: h.caixa, error: null }
    if (n === 'fin_cash_balance') return { data: h.saldos[a.p_until] ?? 0, error: null }
    if (n === 'fin_sales_days') return { data: h.vendas.filter((v) => v.day >= a.p_from && v.day <= a.p_to), error: null }
    if (n === 'fin_open_payables') return { data: h.pagar, error: null }
    return { data: null, error: null }
  },
}
vi.mock('../../lib/supabase', () => ({ getSupabase: () => sbFalso }))

import Fluxo from './Fluxo'

// "Hoje" fixo: 2026-09-15 (Bahia), mês de setembro.
const AGORA = new Date('2026-09-15T15:00:00Z')

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(AGORA)
  h.config = { opening_balance_on: '2026-01-01' }
  h.caixa = [
    { day: '2026-08-20', in_cents: 100000, out_cents: 0 },
    { day: '2026-09-02', in_cents: 30000, out_cents: 10000 },
  ]
  h.saldos = { '2026-08-31': 100000, '2026-09-15': 120000 }
  h.vendas = [
    { day: '2026-09-02', payment_method: 'pix', channel: 'salao', cents: 25000 },
    { day: '2026-09-02', payment_method: 'fiado', channel: 'salao', cents: 99900 },
  ]
  h.pagar = []
  h.entradas = [
    { id: 'e1', kind: 'saida', amount_cents: 10000, account_id: 'f-alu', paid_on: '2026-09-02', status: 'confirmado', description: 'Aluguel', created_at: '' },
    { id: 'e2', kind: 'entrada', amount_cents: 5000, account_id: 'f-out', paid_on: '2026-09-02', status: 'confirmado', description: 'Espaço', created_at: '' },
  ]
  h.erroRpc = null
})
afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

describe('Fluxo', () => {
  it('resumo do mês: vendas por forma sem fiado, outras entradas por conta e saídas por grupo', async () => {
    render(<Fluxo rid="r1" timezone="America/Bahia" />)
    const resumo = await screen.findByRole('region', { name: 'Resumo do mês' })
    expect(within(resumo).getByText('Pix/transferência')).toBeTruthy()
    expect(within(resumo).getByText('R$ 250,00')).toBeTruthy()
    expect(within(resumo).queryByText(/fiado/i)).toBeNull()
    expect(within(resumo).queryByText('R$ 999,00')).toBeNull()
    expect(within(resumo).getByText('Outras receitas')).toBeTruthy()
    expect(within(resumo).getByText('Ocupação')).toBeTruthy()
    expect(within(resumo).getByText('Aluguel e condomínio')).toBeTruthy()
    expect(within(resumo).getByText('Saldo anterior').closest('tr')!.textContent).toContain('R$ 1.000,00')
    expect(within(resumo).getByText('Saldo do mês').closest('tr')!.textContent).toContain('R$ 200,00')
    expect(within(resumo).getByText('Saldo acumulado').closest('tr')!.textContent).toContain('R$ 1.200,00')
  })

  it('alerta com a data exata quando as contas deixam o saldo negativo', async () => {
    h.saldos['2026-09-15'] = 50000
    h.pagar = [{ id: 'p1', due_on: '2026-09-20', cents: 90000, description: 'Fornecedor', account_id: 'f-alu' }]
    render(<Fluxo rid="r1" timezone="America/Bahia" />)
    const alerta = await screen.findByRole('alert')
    expect(alerta.textContent).toBe('O saldo previsto fica negativo em 20/09.')
    expect(screen.getByText('Fornecedor')).toBeTruthy()
  })

  it('sem saldo inicial nem histórico: aviso com link para Configurar', async () => {
    h.config = { opening_balance_on: null }
    h.caixa = []
    render(<Fluxo rid="r1" timezone="America/Bahia" />)
    expect(await screen.findByText('Informe o saldo inicial para ver o saldo e a previsão.')).toBeTruthy()
    expect(screen.getByRole('link', { name: 'Configurar' }).getAttribute('href')).toBe('#/financeiro/configurar')
    expect(screen.queryByRole('region', { name: 'Resumo do mês' })).toBeNull()
  })

  it('saldo inicial não informado mas com histórico: mostra a tela', async () => {
    h.config = { opening_balance_on: null }
    render(<Fluxo rid="r1" timezone="America/Bahia" />)
    expect(await screen.findByRole('region', { name: 'Resumo do mês' })).toBeTruthy()
  })

  it('falha em qualquer carga: só o erro, sem números', async () => {
    h.erroRpc = 'fin_open_payables'
    render(<Fluxo rid="r1" timezone="America/Bahia" />)
    expect((await screen.findByRole('alert')).textContent).toBe('Não foi possível carregar o fluxo de caixa.')
    expect(screen.queryByRole('region', { name: 'Resumo do mês' })).toBeNull()
  })

  it('gerente: saldos rotulados sem as movimentações dos sócios', async () => {
    render(<Fluxo rid="r1" timezone="America/Bahia" semSocios />)
    const resumo = await screen.findByRole('region', { name: 'Resumo do mês' })
    expect(within(resumo).getByText('Saldo sem as movimentações dos sócios')).toBeTruthy()
    expect(screen.getAllByText('Saldo sem as movimentações dos sócios')).toHaveLength(2)
  })
})
