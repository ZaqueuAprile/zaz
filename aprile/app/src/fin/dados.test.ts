import { describe, expect, it } from 'vitest'
import { contasDeDb, montarMes, montarMeses, ultimoDia, type ContaDb } from './dados.ts'

const VENDAS = [
  { day: '2026-09-01', payment_method: 'pix', channel: 'salao', cents: 1000, orders: 2 },
  { day: '2026-09-02', payment_method: 'credito', channel: 'delivery', cents: '3000', orders: 3 },
  { day: '2026-10-01', payment_method: 'pix', channel: 'salao', cents: 500, orders: 1 },
]
const TOTAIS = [
  { month: '2026-09-01', account_id: 'f1', cents: 900 },
  { month: '2026-09-01', account_id: 'f1', cents: '100' },
  { month: '2026-10-01', account_id: 'f2', cents: 70 },
]

describe('dados do DRE', () => {
  it('ultimoDia', () => {
    expect(ultimoDia('2026-02-01')).toBe('2026-02-28')
    expect(ultimoDia('2026-12-01')).toBe('2026-12-31')
  })

  it('converte contas do banco', () => {
    const db: ContaDb[] = [{ id: 'a', parent_id: null, level: 'conta', name: 'X', dre_group: 'receita', partner_kind: null, sort: 2 }]
    expect(contasDeDb(db)).toEqual([{ id: 'a', parentId: null, level: 'conta', name: 'X', group: 'receita', partnerKind: null, sort: 2 }])
  })

  it('monta um mês: vendas por forma e origem, totais somados, pedidos e tickets', () => {
    const m = montarMes('2026-09-01', VENDAS, TOTAIS)
    expect(m.salesByMethod).toEqual({ pix: 1000, credito: 3000 })
    expect(m.salesByChannel).toEqual({ salao: 1000, delivery: 3000 })
    expect(m.totals.get('f1')).toBe(1000)
    expect(m.totals.has('f2')).toBe(false)
    expect(m.orders).toBe(5)
    expect(m.ticketSalao).toBe(500)
    expect(m.ticketDelivery).toBe(1000)
    expect(m.staffCount).toBeNull()
  })

  it('linhas de 0 centavos (pedidos do Saipos) contam pedidos mas não viram forma nem origem', () => {
    const vendas = [
      { day: '2026-09-01', payment_method: 'pix', channel: 'salao', cents: 1000, orders: null },
      { day: '2026-09-01', payment_method: 'nao_informado', channel: 'salao', cents: 0, orders: 4 },
      { day: '2026-09-02', payment_method: 'nao_informado', channel: 'delivery', cents: '0', orders: 2 },
    ]
    const m = montarMes('2026-09-01', vendas, [])
    expect(m.salesByMethod).toEqual({ pix: 1000 })
    expect(m.salesByChannel).toEqual({ salao: 1000 })
    expect(m.orders).toBe(6)
    expect(m.ticketSalao).toBe(250)
    expect(m.ticketDelivery).toBe(0)
  })

  it('mês sem vendas tem pedidos e tickets nulos', () => {
    const m = montarMes('2026-08-01', VENDAS, TOTAIS)
    expect(m.orders).toBeNull()
    expect(m.ticketSalao).toBeNull()
  })

  it('monta vários meses, só os que têm dados, e usa a equipe de fin_months', () => {
    const r = montarMeses(VENDAS, TOTAIS, [{ month: '2026-09-01', staff_count: 4 }])
    expect([...r.keys()]).toEqual(['2026-09-01', '2026-10-01'])
    expect(r.get('2026-09-01')?.staffCount).toBe(4)
    expect(r.get('2026-10-01')?.staffCount).toBeNull()
  })

  it('pedidos e tickets digitados no mês (fin_months) valem mais que os calculados das vendas', () => {
    const mesDb = { month: '2026-09-01', staff_count: 4, orders: 50, ticket_salao_cents: 7000, ticket_delivery_cents: null }
    const m = montarMes('2026-09-01', VENDAS, TOTAIS, mesDb)
    expect(m.staffCount).toBe(4)
    expect(m.orders).toBe(50)
    expect(m.ticketSalao).toBe(7000)
    expect(m.ticketDelivery).toBe(1000)
    const r = montarMeses(VENDAS, TOTAIS, [mesDb])
    expect(r.get('2026-09-01')).toMatchObject({ orders: 50, ticketSalao: 7000, ticketDelivery: 1000, staffCount: 4 })
    expect(r.get('2026-10-01')).toMatchObject({ orders: 1, ticketSalao: 500 })
  })
})
