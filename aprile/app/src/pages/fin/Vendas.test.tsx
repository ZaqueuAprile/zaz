// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({
  log: [] as Array<unknown[]>,
  deleteError: null as null | { code: string },
  days: [] as Array<Record<string, unknown>>,
}))

function builder(t: string) {
  const b: Record<string, unknown> = {}
  let op = 'select'
  for (const m of ['select', 'eq', 'neq', 'order']) b[m] = (...a: unknown[]) => { h.log.push([t, m, ...a]); return b }
  b.delete = () => { op = 'delete'; h.log.push([t, 'delete']); return b }
  b.insert = (v: unknown) => { op = 'insert'; h.log.push([t, 'insert', v]); return b }
  b.then = (res: (v: unknown) => unknown, rej: (e: unknown) => unknown) =>
    Promise.resolve({ data: null, error: op === 'delete' ? h.deleteError : null }).then(res, rej)
  return b
}
const sbFalso = { from: (t: string) => builder(t), rpc: async () => ({ data: h.days, error: null }) }
vi.mock('../../lib/supabase', () => ({ getSupabase: () => sbFalso }))

import Vendas from './Vendas'

beforeEach(() => { h.log = []; h.deleteError = null; h.days = [] })
afterEach(cleanup)

function preencher(rotulo: string, v: string) {
  fireEvent.change(screen.getByLabelText(rotulo), { target: { value: v } })
}

describe('Vendas', () => {
  it('salva pix e fiado do dia: apaga o dia e insere 2 linhas no salão', async () => {
    render(<Vendas rid="r1" timezone="America/Bahia" />)
    fireEvent.change(screen.getByLabelText('Dia'), { target: { value: '2026-07-03' } })
    preencher('Pix', '600,00')
    preencher('Fiado', '50,00')
    fireEvent.click(screen.getByRole('button', { name: 'Salvar vendas' }))
    await waitFor(() => expect(h.log.some((x) => x[1] === 'insert')).toBe(true))
    expect(h.log.find((x) => x[1] === 'delete')).toBeTruthy()
    expect(h.log).toContainEqual(['fin_sales_daily', 'eq', 'day', '2026-07-03'])
    const ins = h.log.find((x) => x[1] === 'insert')![2] as Array<Record<string, unknown>>
    expect(ins).toEqual([
      { restaurant_id: 'r1', day: '2026-07-03', payment_method: 'pix', channel: 'salao', amount_cents: 60000, orders: null },
      { restaurant_id: 'r1', day: '2026-07-03', payment_method: 'fiado', channel: 'salao', amount_cents: 5000, orders: null },
    ])
  })

  it('erro ao salvar mostra a mensagem', async () => {
    h.deleteError = { code: 'x' }
    render(<Vendas rid="r1" timezone="America/Bahia" />)
    preencher('Pix', '10,00')
    fireEvent.click(screen.getByRole('button', { name: 'Salvar vendas' }))
    expect(await screen.findByText('Não salvou. Tente de novo.')).toBeTruthy()
  })

  it('divisão por origem que não fecha com as formas não salva', async () => {
    render(<Vendas rid="r1" timezone="America/Bahia" />)
    preencher('Pix', '100,00')
    preencher('Salão', '40,00')
    fireEvent.click(screen.getByRole('button', { name: 'Salvar vendas' }))
    expect(await screen.findByRole('alert')).toBeTruthy()
    expect(h.log.some((x) => x[1] === 'delete')).toBe(false)
  })

  it('divisão que fecha reparte as formas entre as origens', async () => {
    render(<Vendas rid="r1" timezone="America/Bahia" />)
    preencher('Pix', '100,00')
    preencher('Dinheiro', '50,00')
    preencher('Salão', '120,00')
    preencher('Delivery', '30,00')
    fireEvent.click(screen.getByRole('button', { name: 'Salvar vendas' }))
    await waitFor(() => expect(h.log.some((x) => x[1] === 'insert')).toBe(true))
    const ins = h.log.find((x) => x[1] === 'insert')![2] as Array<Record<string, unknown>>
    const soma = (c: string) => ins.filter((r) => r.channel === c).reduce((s, r) => s + (r.amount_cents as number), 0)
    expect(soma('salao')).toBe(12000)
    expect(soma('delivery')).toBe(3000)
  })

  it('mostra a lista dos dias do mês', async () => {
    h.days = [{ day: '2026-12-02', payment_method: 'pix', channel: 'salao', cents: 1000, orders: 0 }]
    render(<Vendas rid="r1" timezone="America/Bahia" />)
    await waitFor(() => expect(screen.getByText('02/12')).toBeTruthy())
  })

  it('Vendas não mostra o importador para gerente', () => {
    render(<Vendas rid="r1" timezone="America/Bahia" />)
    expect(screen.queryByLabelText('Importar do Saipos')).toBeNull()
    expect(screen.queryByRole('button', { name: 'Importar do Saipos' })).toBeNull()
  })

  it('dona vê o importador acima do formulário', () => {
    const { container } = render(<Vendas rid="r1" timezone="America/Bahia" admin nomeRestaurante="BOSSA" />)
    const botao = screen.getByRole('button', { name: 'Importar do Saipos' })
    expect(screen.getByLabelText('Importar do Saipos')).toBeTruthy()
    const form = container.querySelector('form')!
    expect(botao.compareDocumentPosition(form) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  })

  it('esconde as linhas de 0 centavos (pedidos do Saipos)', async () => {
    h.days = [
      { day: '2026-12-02', payment_method: 'nao_informado', channel: 'salao', cents: 0, orders: 12 },
      { day: '2026-12-03', payment_method: 'pix', channel: 'salao', cents: 1000, orders: null },
      { day: '2026-12-03', payment_method: 'nao_informado', channel: 'delivery', cents: '0', orders: 3 },
    ]
    render(<Vendas rid="r1" timezone="America/Bahia" />)
    await waitFor(() => expect(screen.getByText('03/12')).toBeTruthy())
    expect(screen.queryByText('02/12')).toBeNull()
    expect(screen.getAllByRole('button', { name: 'Editar' })).toHaveLength(1)
  })

  it('dia importado: mostra Não informado só leitura e mantém essas linhas ao salvar', async () => {
    h.days = [{ day: '2026-12-02', payment_method: 'nao_informado', channel: 'nao_informado', cents: 50000, orders: 40 }]
    render(<Vendas rid="r1" timezone="America/Bahia" />)
    fireEvent.click(await screen.findByRole('button', { name: 'Editar' }))
    const ni = screen.getByText('Não informado').closest('p')!
    expect(ni.textContent).toContain('R$ 500,00')
    expect(screen.queryByLabelText('Não informado')).toBeNull()
    preencher('Pix', '10,00')
    fireEvent.click(screen.getByRole('button', { name: 'Salvar vendas' }))
    await waitFor(() => expect(h.log.some((x) => x[1] === 'insert')).toBe(true))
    expect(h.log).toContainEqual(['fin_sales_daily', 'neq', 'payment_method', 'nao_informado'])
    const ins = h.log.find((x) => x[1] === 'insert')![2] as Array<Record<string, unknown>>
    expect(ins).toEqual([{ restaurant_id: 'r1', day: '2026-12-02', payment_method: 'pix', channel: 'salao', amount_cents: 1000, orders: null }])
  })

  it('dia importado sem nada digitado: salvar não apaga nem pede confirmação', async () => {
    h.days = [{ day: '2026-12-02', payment_method: 'nao_informado', channel: 'nao_informado', cents: 50000, orders: 40 }]
    render(<Vendas rid="r1" timezone="America/Bahia" />)
    fireEvent.click(await screen.findByRole('button', { name: 'Editar' }))
    fireEvent.click(screen.getByRole('button', { name: 'Salvar vendas' }))
    expect(screen.queryByText('Apagar as vendas deste dia?')).toBeNull()
    await waitFor(() => expect(screen.getByRole('status').textContent).toBe('Vendas salvas.'))
    expect(h.log.some((x) => x[1] === 'insert')).toBe(false)
    expect(h.log).toContainEqual(['fin_sales_daily', 'neq', 'payment_method', 'nao_informado'])
  })

  it('apagar todos os campos de um dia com vendas pede confirmação', async () => {
    h.days = [{ day: '2026-12-02', payment_method: 'pix', channel: 'salao', cents: 1000, orders: 0 }]
    render(<Vendas rid="r1" timezone="America/Bahia" />)
    fireEvent.click(await screen.findByRole('button', { name: 'Editar' }))
    preencher('Pix', '')
    fireEvent.click(screen.getByRole('button', { name: 'Salvar vendas' }))
    expect(screen.getByText('Apagar as vendas deste dia?')).toBeTruthy()
    expect(h.log.some((x) => x[1] === 'delete')).toBe(false)
    fireEvent.click(screen.getByRole('button', { name: 'Cancelar' }))
    expect(screen.queryByText('Apagar as vendas deste dia?')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Salvar vendas' }))
    fireEvent.click(screen.getByRole('button', { name: 'Sim, apagar' }))
    await waitFor(() => expect(h.log.some((x) => x[1] === 'delete')).toBe(true))
    expect(h.log.some((x) => x[1] === 'insert')).toBe(false)
  })

  it('com divisão por origem, os pedidos vão na primeira linha do salão', async () => {
    render(<Vendas rid="r1" timezone="America/Bahia" />)
    preencher('Pix', '100,00')
    preencher('Delivery', '30,00')
    preencher('Salão', '70,00')
    preencher('Pedidos/pessoas (opcional)', '12')
    fireEvent.click(screen.getByRole('button', { name: 'Salvar vendas' }))
    await waitFor(() => expect(h.log.some((x) => x[1] === 'insert')).toBe(true))
    const ins = h.log.find((x) => x[1] === 'insert')![2] as Array<Record<string, unknown>>
    expect(ins.filter((r) => r.orders === 12)).toEqual([expect.objectContaining({ channel: 'salao' })])
    expect(ins.filter((r) => r.orders !== null)).toHaveLength(1)
  })
})
