// Adaptador das respostas do banco (fin_accounts, fin_month_totals, fin_sales_days, fin_months) para o DRE.
import type { Conta, MesDados } from './dre.ts'
import type { DreGroup } from './grupos.ts'

export interface VendaLinha { day: string; payment_method: string; channel: string; cents: number | string; orders: number | null }
export interface ContaDb { id: string; parent_id: string | null; level: 'conta' | 'folha'; name: string; dre_group: string; partner_kind: string | null; sort: number }
export interface Total { month?: string; account_id: string; cents: number | string }
export interface MesDb {
  month: string
  staff_count?: number | null
  orders?: number | null
  ticket_salao_cents?: number | null
  ticket_delivery_cents?: number | null
}

/** Último dia do mês ('2026-02-01' → '2026-02-28'). */
export const ultimoDia = (mes: string): string =>
  new Date(Date.UTC(Number(mes.slice(0, 4)), Number(mes.slice(5, 7)), 0)).toISOString().slice(0, 10)

export function contasDeDb(rows: ContaDb[]): Conta[] {
  return rows.map((x) => ({
    id: x.id, parentId: x.parent_id, level: x.level, name: x.name, group: x.dre_group as DreGroup, partnerKind: x.partner_kind, sort: x.sort,
  }))
}

/**
 * Dados de um mês. Totais sem `month` valem para o mês pedido. Pedidos e tickets digitados (ou importados)
 * em fin_months valem mais que os calculados das vendas do dia.
 */
export function montarMes(mes: string, vendas: VendaLinha[], totais: Total[], mesDb: MesDb | null = null): MesDados {
  const prefixo = mes.slice(0, 7)
  const totals = new Map<string, number>()
  for (const t of totais) {
    if (t.month && t.month.slice(0, 7) !== prefixo) continue
    totals.set(t.account_id, (totals.get(t.account_id) ?? 0) + Number(t.cents))
  }
  const salesByMethod: Record<string, number> = {}
  const salesByChannel: Record<string, number> = {}
  const pedCanal: Record<string, number> = {}
  let pedidos = 0
  for (const l of vendas) {
    if (l.day.slice(0, 7) !== prefixo) continue
    const c = Number(l.cents)
    // Linhas de 0 centavos (pedidos do Saipos em fin_sales_days) só trazem pedidos: não viram forma nem origem.
    if (c !== 0) {
      salesByMethod[l.payment_method] = (salesByMethod[l.payment_method] ?? 0) + c
      salesByChannel[l.channel] = (salesByChannel[l.channel] ?? 0) + c
    }
    pedCanal[l.channel] = (pedCanal[l.channel] ?? 0) + (l.orders ?? 0)
    pedidos += l.orders ?? 0
  }
  const ticket = (c: string) => (pedCanal[c] > 0 ? Math.round((salesByChannel[c] ?? 0) / pedCanal[c]) : null)
  const num = (v: number | string | null | undefined) => (v === null || v === undefined ? null : Number(v))
  return {
    month: mes, totals, salesByMethod, salesByChannel, staffCount: num(mesDb?.staff_count),
    orders: num(mesDb?.orders) ?? (pedidos || null),
    ticketSalao: num(mesDb?.ticket_salao_cents) ?? ticket('salao'),
    ticketDelivery: num(mesDb?.ticket_delivery_cents) ?? ticket('delivery'),
  }
}

/** Todos os meses que têm lançamento ou venda, do mais antigo ao mais novo. */
export function montarMeses(vendas: VendaLinha[], totais: Total[], meses: MesDb[] = []): Map<string, MesDados> {
  const achados = new Set<string>()
  for (const v of vendas) achados.add(`${v.day.slice(0, 7)}-01`)
  for (const t of totais) if (t.month) achados.add(`${t.month.slice(0, 7)}-01`)
  const doMes = new Map(meses.map((m) => [m.month.slice(0, 7), m]))
  const r = new Map<string, MesDados>()
  for (const m of [...achados].sort()) r.set(m, montarMes(m, vendas, totais, doMes.get(m.slice(0, 7)) ?? null))
  return r
}
