// @vitest-environment jsdom
import { cleanup, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

const CONTAS = [
  { id: 'c-cmv', parent_id: null, level: 'conta', name: 'Compras', dre_group: 'cmv_comida', partner_kind: null, sort: 1 },
  { id: 'f-cmv', parent_id: 'c-cmv', level: 'folha', name: 'Hortifruti', dre_group: 'cmv_comida', partner_kind: null, sort: 1 },
  { id: 'c-ocu', parent_id: null, level: 'conta', name: 'Ocupação', dre_group: 'ocupacao', partner_kind: null, sort: 2 },
  { id: 'f-alu', parent_id: 'c-ocu', level: 'folha', name: 'Aluguel', dre_group: 'ocupacao', partner_kind: null, sort: 1 },
  { id: 'f-cond', parent_id: 'c-ocu', level: 'folha', name: 'Condomínio', dre_group: 'ocupacao', partner_kind: null, sort: 2 },
  { id: 'c-uti', parent_id: null, level: 'conta', name: 'Utilidades', dre_group: 'utilidades', partner_kind: null, sort: 3 },
  { id: 'f-luz', parent_id: 'c-uti', level: 'folha', name: 'Luz', dre_group: 'utilidades', partner_kind: null, sort: 1 },
]
const VENDAS = [
  { day: '2026-09-01', payment_method: 'pix', channel: 'salao', cents: 1000, orders: 0 },
  { day: '2026-09-02', payment_method: 'pix', channel: 'salao', cents: 2000, orders: 0 },
  // Dia só com pedidos do Saipos (sem venda): conta como dia sem venda.
  { day: '2026-09-03', payment_method: 'nao_informado', channel: 'salao', cents: 0, orders: 4 },
]
const TOTAIS = [
  { month: '2026-09-01', account_id: 'f-cmv', cents: 900 },
  { month: '2026-09-01', account_id: 'f-alu', cents: 500 },
  { month: '2026-09-01', account_id: 'f-cond', cents: 100 },
  { month: '2026-09-01', account_id: 'f-luz', cents: 90 },
]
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

  it('dia só com pedidos do Saipos aparece como dia sem venda', async () => {
    render(<Painel rid="r1" timezone="America/Bahia" mesInicial="2026-09-01" />)
    const linha = (await screen.findByText('1ª semana')).closest('tr')!
    const cel = within(linha).getAllByRole('cell')
    expect(cel[4].textContent).toBe('R$ 0,00') // quinta 03/09, igual a sexta 04/09 sem linha nenhuma
    expect(cel[5].textContent).toBe('R$ 0,00')
    expect(cel[8].textContent).toBe('R$ 30,00')
    const titulos = [...document.querySelectorAll('svg.barras title')].map((t) => t.textContent)
    expect(titulos[2]?.split(': ')[1]).toBe(titulos[3]?.split(': ')[1])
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

  it('cards das outras metas: aluguel pela folha Aluguel e utilidades pelo grupo, com cor e meta', async () => {
    render(<Painel rid="r1" timezone="America/Bahia" mesInicial="2026-09-01" />)
    const alu = (await screen.findByText('Aluguel')).closest('.ind') as HTMLElement
    // 500 de 3.000 de receita líquida (o condomínio fica de fora): 16,7%, acima de 8 + 2 → vermelho
    expect(within(alu).getByText('16,7%')).toBeTruthy()
    expect(alu.classList.contains('vermelho')).toBe(true)
    expect(within(alu).getByText('Meta 5–8%')).toBeTruthy()
    const uti = screen.getByText('Utilidades').closest('.ind') as HTMLElement
    expect(within(uti).getByText('3,0%')).toBeTruthy()
    expect(uti.classList.contains('verde')).toBe(true)
    expect(within(uti).getByText('Meta 3–5%')).toBeTruthy()
    for (const r of ['Marketing', 'Administrativas', 'Manutenção']) expect(screen.getByText(r).closest('.ind')).toBeTruthy()
    const imp = screen.getByText('Impostos sobre venda').closest('.ind') as HTMLElement
    expect(within(imp).getByText('Meta até 9%')).toBeTruthy()
    expect(screen.getByText('Tarifas de cartão').closest('.ind')).toBeTruthy()
  })
})
