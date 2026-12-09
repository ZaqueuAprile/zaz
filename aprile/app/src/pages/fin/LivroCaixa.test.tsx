// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({
  rows: [] as Array<Record<string, unknown>>,
  log: [] as Array<unknown[]>,
  updateError: null as null | { code: string },
  deleteError: null as null | { code: string },
  saldoInicial: 10000,
  vendas: [] as Array<Record<string, unknown>>,
  rpc: vi.fn(),
  signed: vi.fn(),
}))

const CONTAS = [
  { id: 'f-hf', parent_id: null, level: 'folha', name: 'Hortifruti', dre_group: 'cmv_comida', partner_kind: null, active: true, sort: 1 },
  { id: 'f-ag', parent_id: null, level: 'folha', name: 'Conta de água', dre_group: 'utilidades', partner_kind: null, active: true, sort: 2 },
  { id: 'f-cs', parent_id: null, level: 'folha', name: 'Consumo dos sócios', dre_group: 'retirada', partner_kind: 'consumo', affects_cash: false, active: true, sort: 3 },
]

function builder(t: string) {
  const b: Record<string, unknown> = {}
  let op = 'select'
  for (const m of ['select', 'eq', 'neq', 'gte', 'lte', 'is', 'or', 'order', 'limit', 'single']) {
    b[m] = (...a: unknown[]) => { h.log.push([t, m, ...a]); return b }
  }
  b.update = (v: unknown) => { op = 'update'; h.log.push([t, 'update', v]); return b }
  b.delete = () => { op = 'delete'; h.log.push([t, 'delete']); return b }
  b.then = (res: (v: unknown) => unknown, rej: (e: unknown) => unknown) => {
    let r: unknown = { data: [], error: null }
    if (op === 'update') r = { data: null, error: h.updateError }
    else if (op === 'delete') r = { data: null, error: h.deleteError }
    else if (t === 'fin_accounts') r = { data: CONTAS, error: null }
    else if (t === 'fin_entries') r = { data: h.rows, error: null }
    return Promise.resolve(r).then(res, rej)
  }
  return b
}
const sbFalso = {
  from: (t: string) => builder(t),
  rpc: (...a: unknown[]) => h.rpc(...a),
  storage: { from: (b: string) => ({ createSignedUrl: (...a: unknown[]) => h.signed(b, ...a) }) },
}
vi.mock('../../lib/supabase', () => ({ getSupabase: () => sbFalso }))
vi.mock('../../lib/session-context', () => ({
  useSession: () => ({ user: { id: 'u1' }, current: { restaurantId: 'r1', role: 'dona' } }),
}))

import LivroCaixa from './LivroCaixa'
import { MSG_MES_FECHADO } from '../../fin/api'

const base = { restaurant_id: 'r1', status: 'confirmado', due_on: null, payment_method: 'pix', partner_id: null, receipt_path: null }
const R1 = { ...base, id: 'e1', kind: 'saida', amount_cents: 2000, description: 'Compra hortifruti', account_id: 'f-hf', competence_on: '2026-12-01', paid_on: '2026-12-01', created_at: '2026-12-01T10:00:00Z' }
const R2 = { ...base, id: 'e2', kind: 'entrada', amount_cents: 5000, description: 'Venda evento', account_id: 'f-hf', competence_on: '2026-12-02', paid_on: '2026-12-02', created_at: '2026-12-02T10:00:00Z' }
const R3 = { ...base, id: 'e3', kind: 'saida', amount_cents: 1500, description: 'Luz e água', account_id: 'f-ag', competence_on: '2026-12-03', paid_on: '2026-12-03', created_at: '2026-12-03T10:00:00Z' }
const APAGAR = { ...base, id: 'e4', kind: 'saida', amount_cents: 700, description: 'Gás', account_id: 'f-ag', competence_on: '2026-12-05', due_on: '2026-12-20', paid_on: null, created_at: '2026-12-05T10:00:00Z' }
const CONSUMO = { ...base, id: 'e6', kind: 'saida', amount_cents: 3000, description: 'Almoço sócia', account_id: 'f-cs', competence_on: '2026-12-02', paid_on: '2026-12-02', partner_id: 'p1', payment_method: null, created_at: '2026-12-02T12:00:00Z' }
const CONSUMO_ABERTO = { ...CONSUMO, id: 'e7', description: 'Jantar sócia', paid_on: null, created_at: '2026-12-02T13:00:00Z' }
const CONFERIR = { ...base, id: 'e5', kind: 'saida', amount_cents: 900, description: 'Nota do bot', account_id: 'f-ag', competence_on: '2026-12-06', paid_on: '2026-12-06', status: 'a_conferir', created_at: '2026-12-06T10:00:00Z' }

beforeEach(() => {
  h.rows = [R3, R1, R2]
  h.log = []
  h.updateError = null
  h.deleteError = null
  h.saldoInicial = 10000
  h.vendas = []
  h.rpc.mockImplementation(async (nome: string) => ({ data: nome === 'fin_sales_days' ? h.vendas : h.saldoInicial, error: null }))
  h.signed.mockResolvedValue({ data: { signedUrl: 'https://x/assinada' }, error: null })
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date('2026-12-09T15:00:00Z'))
})
afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

const abrir = async () => {
  render(<LivroCaixa rid="r1" timezone="America/Bahia" />)
  await screen.findByText('Compra hortifruti')
}
const ops = (m: string) => h.log.filter((l) => l[1] === m)

describe('LivroCaixa', () => {
  it('mostra o saldo corrido a partir do saldo do dia anterior ao mês', async () => {
    await abrir()
    expect(h.rpc).toHaveBeenCalledWith('fin_cash_balance', { rid: 'r1', p_until: '2026-11-30' })
    expect(screen.getByText('R$ 100,00 → R$ 80,00')).toBeTruthy()
    expect(screen.getByText('R$ 80,00 → R$ 130,00')).toBeTruthy()
    expect(screen.getByText('R$ 130,00 → R$ 115,00')).toBeTruthy()
  })

  it('mostra uma linha de vendas por dia (sem fiado) dentro do saldo corrido', async () => {
    h.rows = [R1]
    h.vendas = [
      { day: '2026-12-02', payment_method: 'pix', channel: 'salao', cents: 30000, orders: 5 },
      { day: '2026-12-02', payment_method: 'dinheiro', channel: 'salao', cents: 20000, orders: 3 },
      { day: '2026-12-02', payment_method: 'fiado', channel: 'salao', cents: 99900, orders: 1 },
    ]
    await abrir()
    expect(h.rpc).toHaveBeenCalledWith('fin_sales_days', { rid: 'r1', p_from: '2026-12-01', p_to: '2026-12-31' })
    expect(screen.getByText('R$ 100,00 → R$ 80,00')).toBeTruthy()
    expect(screen.getByText('R$ 80,00 → R$ 580,00')).toBeTruthy()
    const linha = screen.getByText('Vendas do dia').closest('tr')!
    expect(linha.textContent).toContain('R$ 500,00')
    expect(within(linha).queryByRole('button')).toBeNull()
  })

  it('A pagar consulta paid_on nulo e esconde o saldo', async () => {
    await abrir()
    h.rows = [APAGAR]
    h.log = []
    fireEvent.change(screen.getByLabelText('Situação'), { target: { value: 'a_pagar' } })
    await screen.findByText('Gás')
    expect(ops('is')).toContainEqual(['fin_entries', 'is', 'paid_on', null])
    expect(screen.queryByText(/→/)).toBeNull()
  })

  it('Marcar como pago grava paid_on com o dia de hoje', async () => {
    h.rows = [APAGAR]
    render(<LivroCaixa rid="r1" timezone="America/Bahia" />)
    await screen.findByText('Gás')
    fireEvent.click(screen.getByRole('button', { name: 'Marcar como pago' }))
    await waitFor(() => expect(ops('update')).toContainEqual(['fin_entries', 'update', { paid_on: '2026-12-09' }]))
    expect(ops('eq')).toContainEqual(['fin_entries', 'eq', 'id', 'e4'])
  })

  it('Excluir só apaga depois da confirmação', async () => {
    await abrir()
    fireEvent.click(screen.getAllByRole('button', { name: 'Excluir' })[0])
    expect(screen.getByText('Excluir este lançamento? Fica registrado no histórico.')).toBeTruthy()
    expect(ops('delete')).toHaveLength(0)
    fireEvent.click(screen.getByRole('button', { name: 'Sim, excluir' }))
    await waitFor(() => expect(ops('delete')).toHaveLength(1))
  })

  it('cancelar a confirmação não apaga', async () => {
    await abrir()
    fireEvent.click(screen.getAllByRole('button', { name: 'Excluir' })[0])
    fireEvent.click(screen.getByRole('button', { name: 'Cancelar' }))
    expect(screen.queryByText(/Fica registrado/)).toBeNull()
    expect(ops('delete')).toHaveLength(0)
  })

  it('gerente (sem admin) não vê o botão Aprovar', async () => {
    h.rows = [CONFERIR]
    render(<LivroCaixa rid="r1" timezone="America/Bahia" />)
    await screen.findByText('Nota do bot')
    expect(screen.queryByRole('button', { name: 'Aprovar' })).toBeNull()
  })

  it('conta nula aparece como Sem conta e não tem Aprovar', async () => {
    h.rows = [{ ...CONFERIR, account_id: null }]
    render(<LivroCaixa rid="r1" timezone="America/Bahia" admin />)
    await screen.findByText('Nota do bot')
    expect(screen.getByText('Sem conta')).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Aprovar' })).toBeNull()
  })

  it('Aprovar confirma o lançamento a conferir', async () => {
    h.rows = [CONFERIR]
    render(<LivroCaixa rid="r1" timezone="America/Bahia" admin />)
    await screen.findByText('Nota do bot')
    expect(screen.getAllByText('A conferir').length).toBeGreaterThan(0)
    fireEvent.click(screen.getByRole('button', { name: 'Aprovar' }))
    await waitFor(() => expect(ops('update')).toHaveLength(1))
    expect(ops('update')[0][2]).toMatchObject({ status: 'confirmado', reviewed_by: 'u1', reviewed_at: expect.any(String) })
  })

  it('Descartar apaga depois da mesma confirmação', async () => {
    h.rows = [CONFERIR]
    render(<LivroCaixa rid="r1" timezone="America/Bahia" />)
    await screen.findByText('Nota do bot')
    fireEvent.click(screen.getByRole('button', { name: 'Descartar' }))
    expect(screen.getByText('Excluir este lançamento? Fica registrado no histórico.')).toBeTruthy()
    expect(ops('delete')).toHaveLength(0)
    fireEvent.click(screen.getByRole('button', { name: 'Sim, excluir' }))
    await waitFor(() => expect(ops('delete')).toHaveLength(1))
  })

  it('mês fechado (FIN01) aparece ao lado da linha', async () => {
    h.rows = [APAGAR]
    h.updateError = { code: 'FIN01' }
    render(<LivroCaixa rid="r1" timezone="America/Bahia" />)
    await screen.findByText('Gás')
    fireEvent.click(screen.getByRole('button', { name: 'Marcar como pago' }))
    const msg = await screen.findByText(MSG_MES_FECHADO)
    expect(msg.closest('tr')?.textContent).toContain('Gás')
  })

  it('comprovante abre a URL assinada por 60 segundos', async () => {
    h.rows = [{ ...R1, receipt_path: 'r1/2026/12/a.pdf' }]
    const aberta = { location: { href: '' }, opener: {}, close: vi.fn() }
    const open = vi.spyOn(window, 'open').mockReturnValue(aberta as unknown as Window)
    render(<LivroCaixa rid="r1" timezone="America/Bahia" />)
    await screen.findByText('Compra hortifruti')
    fireEvent.click(screen.getByRole('button', { name: 'Comprovante' }))
    await waitFor(() => expect(aberta.location.href).toBe('https://x/assinada'))
    expect(h.signed).toHaveBeenCalledWith('fin-comprovantes', 'r1/2026/12/a.pdf', 60)
    open.mockRestore()
  })

  it('clicar na linha abre a edição com os dados preenchidos', async () => {
    await abrir()
    fireEvent.click(screen.getByRole('button', { name: 'Compra hortifruti' }))
    const campo = await screen.findByLabelText('Valor')
    expect((campo as HTMLInputElement).value).toBe('20,00')
    expect(within(screen.getByRole('button', { name: 'Salvar' }).closest('form')!).getByLabelText(/Descrição/)).toBeTruthy()
  })

  it('o filtro de conta consulta account_id', async () => {
    await abrir()
    await screen.findByRole('option', { name: 'Conta de água' })
    h.log = []
    fireEvent.change(screen.getByLabelText('Conta'), { target: { value: 'f-ag' } })
    await waitFor(() => expect(ops('eq')).toContainEqual(['fin_entries', 'eq', 'account_id', 'f-ag']))
  })

  it('folha sem caixa (consumo dos sócios) fica fora do saldo corrido e aparece como Sem caixa', async () => {
    h.rows = [R1, CONSUMO, R3]
    await abrir()
    expect(screen.getByText('R$ 100,00 → R$ 80,00')).toBeTruthy()
    expect(screen.getByText('R$ 80,00 → R$ 65,00')).toBeTruthy()
    const linha = screen.getByText('Almoço sócia').closest('tr')!
    expect(linha.textContent).toContain('Sem caixa')
    expect(linha.textContent).not.toContain('→')
    expect(linha.textContent).not.toContain('Pago')
  })

  it('folha sem caixa em aberto não tem Marcar como pago nem entra em A pagar', async () => {
    h.rows = [CONSUMO_ABERTO]
    render(<LivroCaixa rid="r1" timezone="America/Bahia" />)
    const nome = await screen.findByText('Jantar sócia')
    const linha = nome.closest('tr')!
    expect(linha.textContent).toContain('Sem caixa')
    expect(within(linha).queryByRole('button', { name: 'Marcar como pago' })).toBeNull()
    fireEvent.change(screen.getByLabelText('Situação'), { target: { value: 'a_pagar' } })
    await screen.findByText('Nenhum lançamento neste período.')
    expect(screen.queryByText('Jantar sócia')).toBeNull()
  })

  it('sem o saldo do caixa, a coluna Saldo some', async () => {
    h.rpc.mockImplementation(async (nome: string) =>
      nome === 'fin_cash_balance' ? { data: null, error: { message: 'x' } } : { data: h.vendas, error: null })
    await abrir()
    expect(screen.queryByText(/→/)).toBeNull()
    expect(screen.queryByRole('columnheader', { name: 'Saldo' })).toBeNull()
    expect(screen.queryByText(/Saldo no início do mês/)).toBeNull()
  })

  it('Excluir uma despesa fixa (recorrência) descarta em vez de apagar, para não voltar', async () => {
    h.rows = [{ ...APAGAR, origin: 'recorrencia', recurring_id: 'r9' }]
    render(<LivroCaixa rid="r1" timezone="America/Bahia" />)
    await screen.findByText('Gás')
    fireEvent.click(screen.getByRole('button', { name: 'Excluir' }))
    expect(screen.getByText('Excluir este lançamento? Fica registrado no histórico.')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Sim, excluir' }))
    await waitFor(() => expect(ops('update')).toContainEqual(['fin_entries', 'update', { status: 'descartado' }]))
    expect(ops('eq')).toContainEqual(['fin_entries', 'eq', 'id', 'e4'])
    expect(ops('delete')).toHaveLength(0)
  })
})
