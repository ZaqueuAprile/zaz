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
  for (const m of ['select', 'eq', 'order']) b[m] = (...a: unknown[]) => { h.log.push([t, m, ...a]); return b }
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

  it('mostra o Saipos desabilitado e a lista dos dias do mês', async () => {
    h.days = [{ day: '2026-12-02', payment_method: 'pix', channel: 'salao', cents: 1000, orders: 0 }]
    render(<Vendas rid="r1" timezone="America/Bahia" />)
    expect(screen.getByText('Importar do Saipos: em breve')).toBeTruthy()
    await waitFor(() => expect(screen.getByText('02/12')).toBeTruthy())
  })
})
