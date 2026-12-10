import { useEffect, useMemo, useState } from 'react'
import Barras from '../../components/Barras'
import { config as carregarConfig, contas as carregarContas, meses as carregarMeses, totaisMes, vendasDias } from '../../fin/api'
import { contasDeDb, montarMes, ultimoDia, type ContaDb, type MesDb, type Total, type VendaLinha } from '../../fin/dados'
import { buildDre, type Conta, type LinhaDre } from '../../fin/dre'
import { DRE_GROUP_LABEL, type DreGroup } from '../../fin/grupos'
import { mapaDoMes } from '../../fin/mapa'
import { METAS_PADRAO, statusMeta, type Meta } from '../../fin/metas'
import { formatBRL, formatPct } from '../../fin/money'
import { mesAtual, PADRAO_FUSO } from '../../fin/mes'

// Metas de despesa como % da receita líquida, cada uma pela soma do seu grupo no DRE.
const METAS_GRUPO: [string, DreGroup][] = [
  ['utilidades', 'utilidades'], ['marketing', 'marketing'], ['administrativas', 'administrativas'],
  ['manutencao', 'manutencao'], ['impostos', 'impostos'], ['tarifas', 'tarifas'],
]

function acharLinha(linhas: LinhaDre[], key: string): LinhaDre | undefined {
  for (const l of linhas) {
    if (l.key === key) return l
    const f = l.children && acharLinha(l.children, key)
    if (f) return f
  }
  return undefined
}

const DIAS = ['Seg', 'Ter', 'Qua', 'Qui', 'Sex', 'Sáb', 'Dom']
const ORD = ['1ª', '2ª', '3ª', '4ª', '5ª', '6ª']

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

interface Carga { chave: string; vendas: VendaLinha[]; contas: Conta[]; totais: Total[]; mesDb: MesDb | null; metas: Record<string, Meta>; falhou: boolean }

export default function Painel({ rid, timezone = PADRAO_FUSO, semRetirada = false, mesInicial }: {
  rid: string; timezone?: string; semRetirada?: boolean; mesInicial?: string
}) {
  const [mes, setMes] = useState(() => mesInicial ?? mesAtual(timezone))
  const [carga, setCarga] = useState<Carga | null>(null)
  const chave = `${rid}|${mes}`

  useEffect(() => {
    let vivo = true
    void (async () => {
      const [v, c, t, cfg, ms] = await Promise.all([
        vendasDias(rid, mes, ultimoDia(mes)), carregarContas(rid), totaisMes(rid, mes, ultimoDia(mes)), carregarConfig(rid),
        carregarMeses(rid, mes, mes),
      ])
      if (!vivo) return
      const contas = contasDeDb((c.data as ContaDb[] | null) ?? [])
      setCarga({
        chave, contas, vendas: (v.data as VendaLinha[] | null) ?? [], totais: (t.data as Total[] | null) ?? [],
        mesDb: ((ms.data as MesDb[] | null) ?? [])[0] ?? null,
        metas: metasDe(cfg.data), falhou: !!(v.error || c.error || t.error || ms.error),
      })
    })()
    return () => { vivo = false }
  }, [rid, mes, chave])

  const pronto = carga?.chave === chave ? carga : null

  const calc = useMemo(() => {
    if (!pronto) return null
    const porDia = new Map<string, number>()
    // Só linhas com venda: um dia só com pedidos do Saipos (cents 0) fica como dia sem venda.
    for (const l of pronto.vendas) if (Number(l.cents) > 0) porDia.set(l.day, (porDia.get(l.day) ?? 0) + Number(l.cents))
    const dados = montarMes(mes, pronto.vendas, pronto.totais, pronto.mesDb)
    const pedidos = dados.orders ?? 0
    const { resultado, linhas } = buildDre(pronto.contas, dados, { semRetirada })
    const vendas = [...porDia].map(([day, cents]) => ({ day, cents }))
    const bruta = Object.values(dados.salesByMethod).reduce((s, v) => s + v, 0)
    const rl = resultado.receitaLiquida
    const pct = (cents: number) => (rl > 0 ? cents / rl : null)
    const grupo = (g: DreGroup) => pct(acharLinha(linhas, g)?.cents ?? 0)
    // Aluguel: a folha "Aluguel", se houver; senão o grupo Ocupação inteiro.
    const folhaAluguel = pronto.contas.find((c) => c.level === 'folha' && c.name.trim().toLowerCase() === 'aluguel')
    const aluguel = folhaAluguel ? pct(dados.totals.get(folhaAluguel.id) ?? 0) : grupo('ocupacao')
    const despesas = [
      { chave: 'aluguel', rotulo: 'Aluguel', pct: aluguel },
      ...METAS_GRUPO.map(([chave, g]) => ({ chave, rotulo: DRE_GROUP_LABEL[g], pct: grupo(g) })),
    ]
    return { mapa: mapaDoMes(mes, vendas), porDia, resultado, despesas, ticketMedio: pedidos > 0 ? Math.round(bruta / pedidos) : null }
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
      ...calc.despesas.map((d) => comMeta(d.chave, d.rotulo, d.pct, m[d.chave])),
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
          <section className="bloco">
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
          </section>

          <section className="bloco">
          <h2>Faturamento por dia</h2>
          <Barras dados={barras} />
          </section>

          <section className="bloco">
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
          </section>
        </>
      )}
    </div>
  )
}
