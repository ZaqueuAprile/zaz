// @vitest-environment jsdom
import { cleanup, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

const CONTAS = [
  { id: 'c-cmv', parent_id: null, level: 'conta', name: 'Compras', dre_group: 'cmv_comida', partner_kind: null, sort: 1 },
  { id: 'f-cmv', parent_id: 'c-cmv', level: 'folha', name: 'Hortifruti', dre_group: 'cmv_comida', partner_kind: null, sort: 1 },
]
const VENDAS = [
  { day: '2026-09-01', payment_method: 'pix', channel: 'salao', cents: 1000, orders: 0 },
  { day: '2026-09-02', payment_method: 'pix', channel: 'salao', cents: 2000, orders: 0 },
]
const TOTAIS = [{ month: '2026-09-01', account_id: 'f-cmv', cents: 900 }]
let MESES: Record<string, unknown>[] = []

function tabela(t: string) {
  const b: Record<string, unknown> = {}
  for (const m of ['select', 'eq', 'gte', 'lte', 'order', 'maybeSingle']) b[m] = () => b
  b.then = (res: (v: unknown) => unknown, rej: (e: unknown) => unknown) =>
    Promise.resolve({ data: t === 'fin_accounts' ? CONTAS : t === 'fin_months' ? MESES : null, error: null }).then(res, rej)
  return b
}
const sbFalso = {
  from: (t: string) => tabela(t),
  rpc: async (n: string) => ({ data: n === 'fin_sales_days' ? VENDAS : TOTAIS, error: null }),
}
vi.mock('../../lib/supabase', () => ({ getSupabase: () => sbFalso }))

import Painel from './Painel'

afterEach(() => {
  cleanup()
  MESES = []
})

describe('Painel', () => {
  it('mapa de faturamento: dia fora do mês é —, dia 1 de setembro (terça) é R$ 10,00', async () => {
    render(<Painel rid="r1" timezone="America/Bahia" mesInicial="2026-09-01" />)
    const linha = (await screen.findByText('1ª semana')).closest('tr')!
    const cel = within(linha).getAllByRole('cell')
    expect(cel[1].textContent).toBe('—')
    expect(cel[2].textContent).toBe('R$ 10,00')
    expect(screen.getByText('Média')).toBeTruthy()
  })

  it('card de CMV: 30,0% e verde contra a meta 28–32', async () => {
    render(<Painel rid="r1" timezone="America/Bahia" mesInicial="2026-09-01" />)
    const card = (await screen.findByText('CMV')).closest('.ind') as HTMLElement
    await waitFor(() => expect(within(card).getByText('30,0%')).toBeTruthy())
    expect(card.classList.contains('verde')).toBe(true)
    expect(within(card).getByText('Meta 28–32%')).toBeTruthy()
  })

  it('ticket médio usa os pedidos digitados no mês', async () => {
    MESES = [{ month: '2026-09-01', orders: 10, ticket_salao_cents: null, ticket_delivery_cents: null, staff_count: null }]
    render(<Painel rid="r1" timezone="America/Bahia" mesInicial="2026-09-01" />)
    const card = (await screen.findByText('Ticket médio')).closest('.ind') as HTMLElement
    await waitFor(() => expect(within(card).getByText('R$ 3,00')).toBeTruthy())
  })
})
