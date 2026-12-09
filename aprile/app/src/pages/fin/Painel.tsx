import { useEffect, useMemo, useState } from 'react'
import Barras from '../../components/Barras'
import { config as carregarConfig, contas as carregarContas, totaisMes, vendasDias } from '../../fin/api'
import { buildDre, type Conta, type MesDados } from '../../fin/dre'
import type { DreGroup } from '../../fin/grupos'
import { mapaDoMes } from '../../fin/mapa'
import { METAS_PADRAO, statusMeta, type Meta } from '../../fin/metas'
import { formatBRL, formatPct } from '../../fin/money'
import { mesAtual, PADRAO_FUSO } from '../../fin/mes'

interface VendaLinha { day: string; payment_method: string; channel: string; cents: number | string; orders: number | null }
interface ContaDb { id: string; parent_id: string | null; level: 'conta' | 'folha'; name: string; dre_group: string; partner_kind: string | null; sort: number }
interface Total { account_id: string; cents: number | string }

const DIAS = ['Seg', 'Ter', 'Qua', 'Qui', 'Sex', 'Sáb', 'Dom']
const ORD = ['1ª', '2ª', '3ª', '4ª', '5ª', '6ª']

const ultimoDia = (mes: string) => new Date(Date.UTC(Number(mes.slice(0, 4)), Number(mes.slice(5, 7)), 0)).toISOString().slice(0, 10)

function textoMeta(chave: string, m: Meta): string {
  const [min, max] = m
  const n = (x: number) => String(x).replace('.', ',')
  if (min !== null && max !== null) return `Meta ${n(min)}–${n(max)}%`
  if (chave === 'lucro' && min !== null) return `Meta a partir de ${n(min)}%`
  if (max !== null) return `Meta até ${n(max)}%`
  return ''
}

function metasDe(cfg: unknown): Record<string, Meta> {
  const m = (cfg as { metas?: Record<string, Meta> } | null)?.metas
  return { ...METAS_PADRAO, ...(m && typeof m === 'object' ? m : {}) }
}

interface Carga { chave: string; vendas: VendaLinha[]; contas: Conta[]; totais: Total[]; metas: Record<string, Meta>; falhou: boolean }

export default function Painel({ rid, timezone = PADRAO_FUSO, semRetirada = false, mesInicial }: {
  rid: string; timezone?: string; semRetirada?: boolean; mesInicial?: string
}) {
  const [mes, setMes] = useState(() => mesInicial ?? mesAtual(timezone))
  const [carga, setCarga] = useState<Carga | null>(null)
  const chave = `${rid}|${mes}`

  useEffect(() => {
    let vivo = true
    void (async () => {
      const [v, c, t, cfg] = await Promise.all([
        vendasDias(rid, mes, ultimoDia(mes)), carregarContas(rid), totaisMes(rid, mes, ultimoDia(mes)), carregarConfig(rid),
      ])
      if (!vivo) return
      const contas: Conta[] = ((c.data as ContaDb[] | null) ?? []).map((x) => ({
        id: x.id, parentId: x.parent_id, level: x.level, name: x.name, group: x.dre_group as DreGroup, partnerKind: x.partner_kind, sort: x.sort,
      }))
      setCarga({
        chave, contas, vendas: (v.data as VendaLinha[] | null) ?? [], totais: (t.data as Total[] | null) ?? [],
        metas: metasDe(cfg.data), falhou: !!(v.error || c.error || t.error),
      })
    })()
    return () => { vivo = false }
  }, [rid, mes, chave])

  const pronto = carga?.chave === chave ? carga : null

  const calc = useMemo(() => {
    if (!pronto) return null
    const porDia = new Map<string, number>()
    const salesByMethod: Record<string, number> = {}
    const salesByChannel: Record<string, number> = {}
    const pedCanal: Record<string, number> = {}
    let pedidos = 0
    for (const l of pronto.vendas) {
      const c = Number(l.cents)
      porDia.set(l.day, (porDia.get(l.day) ?? 0) + c)
      salesByMethod[l.payment_method] = (salesByMethod[l.payment_method] ?? 0) + c
      salesByChannel[l.channel] = (salesByChannel[l.channel] ?? 0) + c
      pedCanal[l.channel] = (pedCanal[l.channel] ?? 0) + (l.orders ?? 0)
      pedidos += l.orders ?? 0
    }
    const ticket = (c: string) => (pedCanal[c] > 0 ? Math.round(salesByChannel[c] / pedCanal[c]) : null)
    const totals = new Map<string, number>()
    for (const t of pronto.totais) totals.set(t.account_id, (totals.get(t.account_id) ?? 0) + Number(t.cents))
    const dados: MesDados = {
      month: mes, totals, salesByMethod, salesByChannel, staffCount: null,
      orders: pedidos || null, ticketSalao: ticket('salao'), ticketDelivery: ticket('delivery'),
    }
    const { resultado } = buildDre(pronto.contas, dados, { semRetirada })
    const vendas = [...porDia].map(([day, cents]) => ({ day, cents }))
    const bruta = Object.values(salesByMethod).reduce((s, v) => s + v, 0)
    return { mapa: mapaDoMes(mes, vendas), porDia, resultado, ticketMedio: pedidos > 0 ? Math.round(bruta / pedidos) : null }
  }, [pronto, mes, semRetirada])

  const cartoes = useMemo(() => {
    if (!pronto || !calc) return []
    const ind = calc.resultado.indicadores
    const m = pronto.metas
    const soma = (a: number | null, b: number | null) => (a === null || b === null ? null : a + b)
    const prime: Meta = [soma(m.cmv?.[0] ?? null, m.cmo?.[0] ?? null), soma(m.cmv?.[1] ?? null, m.cmo?.[1] ?? null)]
    const comMeta = (chave: string, rotulo: string, pct: number | null, meta: Meta | undefined) => ({
      chave, rotulo, valor: formatPct(pct), status: meta ? statusMeta(chave, pct, meta) : null, meta: meta ? textoMeta(chave, meta) : '',
    })
    return [
      comMeta('cmv', 'CMV', ind.cmvPct, m.cmv),
      comMeta('cmo', 'CMO', ind.cmoPct, m.cmo),
      comMeta('prime', 'Prime cost', ind.primePct, prime),
      comMeta('margem', 'Margem', ind.margemPct, undefined),
      { chave: 'pe', rotulo: 'Ponto de equilíbrio', valor: ind.pontoEquilibrio === null ? '—' : formatBRL(ind.pontoEquilibrio), status: null, meta: '' },
      comMeta('lucro', 'Resultado %', ind.resultadoPct, m.lucro),
      { chave: 'ticket', rotulo: 'Ticket médio', valor: calc.ticketMedio === null ? '—' : formatBRL(calc.ticketMedio), status: null, meta: '' },
    ]
  }, [pronto, calc])

  const barras = useMemo(() => {
    if (!calc) return []
    const n = Number(ultimoDia(mes).slice(8, 10))
    return Array.from({ length: n }, (_, i) => {
      const d = `${mes.slice(0, 8)}${String(i + 1).padStart(2, '0')}`
      return { rotulo: String(i + 1), valor: calc.porDia.get(d) ?? 0 }
    })
  }, [calc, mes])

  const cel = (v: number | null) => (v === null ? '—' : formatBRL(v))

  return (
    <div className="painel livro">
      <div className="livro-filtros">
        <label>Mês<input type="month" value={mes.slice(0, 7)} onChange={(e) => e.target.value && setMes(`${e.target.value}-01`)} /></label>
      </div>
      {!pronto && <p className="muted">Carregando...</p>}
      {pronto?.falhou && <p className="erro" role="alert">Não foi possível carregar o painel.</p>}
      {pronto && calc && (
        <>
          <h2>Mapa de faturamento</h2>
          <div className="tabela-rolagem">
            <table className="livro-tabela">
              <thead><tr><th>Semana</th>{DIAS.map((d) => <th key={d} className="num">{d}</th>)}<th className="num">Total</th></tr></thead>
              <tbody>
                {calc.mapa.semanas.map((s, i) => (
                  <tr key={i}>
                    <td>{ORD[i]} semana</td>
                    {s.map((v, j) => <td key={j} className="num">{cel(v)}</td>)}
                    <td className="num">{formatBRL(calc.mapa.totalSemana[i])}</td>
                  </tr>
                ))}
                <tr><th>Total</th>{calc.mapa.totalDia.map((v, j) => <td key={j} className="num">{formatBRL(v)}</td>)}<td className="num">{formatBRL(calc.mapa.total)}</td></tr>
                <tr><th>Média</th>
                  {calc.mapa.totalDia.map((v, j) => {
                    const q = calc.mapa.semanas.filter((s) => s[j] !== null).length
                    return <td key={j} className="num">{q ? formatBRL(Math.round(v / q)) : '—'}</td>
                  })}
                  <td className="num">{formatBRL(Math.round(calc.mapa.total / (calc.mapa.semanas.flat().filter((x) => x !== null).length || 1)))}</td>
                </tr>
              </tbody>
            </table>
          </div>

          <h2>Faturamento por dia</h2>
          <Barras dados={barras} />

          <h2>Indicadores</h2>
          <div className="ind-grade">
            {cartoes.map((c) => (
              <div key={c.chave} className={`ind${c.status ? ` ${c.status}` : ''}`}>
                <span className="ind-rotulo">{c.rotulo}</span>
                <strong className="ind-valor">{c.valor}</strong>
                {c.status && <span className="dot" aria-hidden="true" />}
                {c.meta && <span className="muted">{c.meta}</span>}
              </div>
            ))}
          </div>
        </>
      )}
    </div>
  )
}
