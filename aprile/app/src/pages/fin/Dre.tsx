import { useEffect, useMemo, useState } from 'react'
import {
  contas as carregarContas, fecharMes, lancamentos, meses as carregarMeses, mensagemErro, reabrirMes, totaisMes, vendasDias,
  type Entrada,
} from '../../fin/api'
import { contasDeDb, montarMes, montarMeses, ultimoDia, type ContaDb, type MesDb, type Total, type VendaLinha } from '../../fin/dados'
import { buildDre, comparativos, pontoEquilibrioTrimestre, type LinhaDre, type ResultadoDre } from '../../fin/dre'
import { formatBRL, formatPct } from '../../fin/money'
import { mesAtual, PADRAO_FUSO } from '../../fin/mes'

const NOMES_MES = ['janeiro', 'fevereiro', 'março', 'abril', 'maio', 'junho', 'julho', 'agosto', 'setembro', 'outubro', 'novembro', 'dezembro']
const MSG_IMPORTADO = 'Total do mês (planilha)'
const MESES_ATRAS = 23

interface MesRow extends MesDb { closed_at?: string | null }
interface Carga {
  chave: string
  contas: ReturnType<typeof contasDeDb>
  vendas: VendaLinha[]
  totais: Total[]
  meses: MesRow[]
  entradas: Entrada[]
  falhou: boolean
}

function somaMeses(mes: string, n: number): string {
  const d = new Date(Date.UTC(Number(mes.slice(0, 4)), Number(mes.slice(5, 7)) - 1 + n, 1))
  return d.toISOString().slice(0, 10)
}

const nomeDoMes = (mes: string) => `${NOMES_MES[Number(mes.slice(5, 7)) - 1]} de ${mes.slice(0, 4)}`

function dataCurta(iso: string | null): string {
  return iso ? `${iso.slice(8, 10)}/${iso.slice(5, 7)}` : '—'
}

function dataNoFuso(iso: string, timezone: string): string {
  const f = (tz: string) => new Intl.DateTimeFormat('pt-BR', { timeZone: tz, day: '2-digit', month: '2-digit', year: 'numeric' }).format(new Date(iso))
  try { return f(timezone) } catch { return f(PADRAO_FUSO) }
}

/** Campo de ResultadoDre de cada linha de total (as demais linhas não têm comparativo). */
const CAMPO_DA_LINHA: Record<string, keyof Omit<ResultadoDre, 'month' | 'indicadores'>> = {
  receita_bruta: 'receitaBruta', deducoes: 'deducoes', receita_liquida: 'receitaLiquida', custos_variaveis: 'custosVariaveis',
  cmv: 'cmv', margem: 'margem', fixas: 'fixas', pessoal: 'pessoal', gastos_operacionais: 'gastosOperacionais',
  resultado: 'resultado', nao_operacional: 'naoOperacional', saldo: 'saldo',
}

const COLUNAS = ['Mês anterior', 'Mesmo mês ano passado', 'Média do ano', 'Trimestre', 'Semestre', 'Ano'] as const

interface Comp { anterior?: ResultadoDre; anoPassado?: ResultadoDre; mediaAno: ResultadoDre | null; trimestre: ResultadoDre; semestre: ResultadoDre; ano: ResultadoDre }

function celulasComp(key: string, c: Comp): string[] {
  const campo = CAMPO_DA_LINHA[key]
  const v = (r: ResultadoDre | null | undefined) => (r && campo ? formatBRL(r[campo]) : '—')
  return [v(c.anterior), v(c.anoPassado), v(c.mediaAno), v(c.trimestre), v(c.semestre), v(c.ano)]
}

interface Item { l: LinhaDre; pai: string[]; temFilhos: boolean }

function achatar(linhas: LinhaDre[], pai: string[] = []): Item[] {
  return linhas.flatMap((l) => [
    { l, pai, temFilhos: !!l.children?.length },
    ...achatar(l.children ?? [], [...pai, l.key]),
  ])
}

export default function Dre({ rid, timezone = PADRAO_FUSO, semRetirada = false, admin = false, mesInicial, nomeRestaurante = '' }: {
  rid: string; timezone?: string; semRetirada?: boolean; admin?: boolean; mesInicial?: string; nomeRestaurante?: string
}) {
  const [mes, setMes] = useState(() => mesInicial ?? mesAtual(timezone))
  const [versao, setVersao] = useState(0)
  const [carga, setCarga] = useState<Carga | null>(null)
  const [abertas, setAbertas] = useState<Set<string>>(new Set())
  const [drill, setDrill] = useState<string | null>(null)
  const [confirmando, setConfirmando] = useState(false)
  const [reabrindo, setReabrindo] = useState(false)
  const [motivo, setMotivo] = useState('')
  const [erro, setErro] = useState('')
  const [ocupado, setOcupado] = useState(false)
  const chave = `${rid}|${mes}|${versao}`

  useEffect(() => {
    let vivo = true
    const de = somaMeses(mes, -MESES_ATRAS)
    const ate = ultimoDia(mes)
    void (async () => {
      const [v, c, t, m, e] = await Promise.all([
        vendasDias(rid, de, ate), carregarContas(rid), totaisMes(rid, de, ate), carregarMeses(rid, de, ate),
        lancamentos(rid, { from: mes, to: ate, status: 'confirmado' }),
      ])
      if (!vivo) return
      setCarga({
        chave,
        contas: contasDeDb((c.data as ContaDb[] | null) ?? []),
        vendas: (v.data as VendaLinha[] | null) ?? [],
        totais: (t.data as Total[] | null) ?? [],
        meses: (m.data as MesRow[] | null) ?? [],
        entradas: (e.data as Entrada[] | null) ?? [],
        falhou: !!(v.error || c.error || t.error || m.error || e.error),
      })
    })()
    return () => { vivo = false }
  }, [rid, mes, chave])

  const pronto = carga?.chave === chave ? carga : null

  const calc = useMemo(() => {
    if (!pronto) return null
    const dados = montarMeses(pronto.vendas, pronto.totais, pronto.meses)
    if (!dados.has(mes)) dados.set(mes, montarMes(mes, pronto.vendas, pronto.totais, pronto.meses.find((m) => m.month.slice(0, 7) === mes.slice(0, 7)) ?? null))
    const resultados = [...dados.values()].map((d) => buildDre(pronto.contas, d, { semRetirada }).resultado)
    const { linhas, resultado } = buildDre(pronto.contas, dados.get(mes)!, { semRetirada })
    const comp = comparativos(resultados, mes)
    const y = Number(mes.slice(0, 4))
    const m0 = Math.floor((Number(mes.slice(5, 7)) - 1) / 3) * 3 + 1
    const peTrimestre = pontoEquilibrioTrimestre(
      resultados.filter((r) => Number(r.month.slice(0, 4)) === y && Number(r.month.slice(5, 7)) >= m0 && r.month <= mes).map((r) => r.indicadores.pontoEquilibrio),
    )
    const fechado = pronto.meses.find((m) => m.month.slice(0, 7) === mes.slice(0, 7))?.closed_at ?? null
    return { linhas, resultado, comp, peTrimestre, fechado, importado: pronto.entradas.some((x) => x.description === MSG_IMPORTADO) }
  }, [pronto, mes, semRetirada])

  const folhas = useMemo(() => new Set((pronto?.contas ?? []).filter((c) => c.level === 'folha').map((c) => c.id)), [pronto])
  const itens = useMemo(() => achatar(calc?.linhas ?? []), [calc])
  const principais = itens.filter((i) => !i.pai.includes('nao_operacional') && i.l.key !== 'nao_operacional' && i.l.key !== 'saldo')
  const naoOp = itens.filter((i) => i.pai.includes('nao_operacional') || i.l.key === 'nao_operacional' || i.l.key === 'saldo')

  function alternar(key: string) {
    setAbertas((a) => {
      const n = new Set(a)
      if (n.has(key)) n.delete(key)
      else n.add(key)
      return n
    })
  }

  async function executar(f: () => Promise<{ error: { code?: string; message?: string } | null }>, fim: () => void) {
    setOcupado(true)
    setErro('')
    try {
      const r = await f()
      if (r.error) setErro(mensagemErro(r.error))
      else {
        fim()
        setVersao((v) => v + 1)
      }
    } finally {
      setOcupado(false)
    }
  }

  const fechar = () => executar(() => fecharMes(rid, mes), () => setConfirmando(false))
  function reabrir() {
    if (!motivo.trim()) {
      setErro('Escreva o motivo.')
      return
    }
    void executar(() => reabrirMes(rid, mes, motivo.trim()), () => { setReabrindo(false); setMotivo('') })
  }

  function linhasTabela(lista: Item[], comComparativo: boolean) {
    return lista.map(({ l, pai, temFilhos }) => {
      const visivel = pai.every((k) => abertas.has(k))
      const ehFolha = !!l.contaId && folhas.has(l.contaId)
      const aberta = abertas.has(l.key)
      return (
        <tr key={l.key} hidden={!visivel} className={`dre-n${l.nivel}${l.nivel === 0 ? ' dre-total' : ''}`}>
          <th scope="row" className="dre-c1" style={{ paddingLeft: 8 + (pai.length) * 12 }}>
            {temFilhos && (
              <button type="button" className="dre-exp no-print" aria-expanded={aberta} aria-label={`${aberta ? 'Recolher' : 'Expandir'} ${l.label}`} onClick={() => alternar(l.key)}>
                {aberta ? '−' : '+'}
              </button>
            )}
            {ehFolha ? (
              <button type="button" className="dre-folha" aria-pressed={drill === l.contaId} onClick={() => setDrill(drill === l.contaId ? null : l.contaId!)}>{l.label}</button>
            ) : l.label}
          </th>
          <td className="num dre-c2">{formatBRL(l.cents)}</td>
          <td className="num dre-c3">{formatPct(l.pct)}</td>
          {comComparativo && calc && celulasComp(l.key, calc.comp).map((c, i) => <td key={i} className="num dre-comp">{c}</td>)}
        </tr>
      )
    })
  }

  const ind = calc?.resultado.indicadores
  const cartoes = ind ? [
    ['CMV', formatPct(ind.cmvPct)],
    ['CMO', formatPct(ind.cmoPct)],
    ['Prime cost', formatPct(ind.primePct)],
    ['Margem', formatPct(ind.margemPct)],
    ['Resultado %', formatPct(ind.resultadoPct)],
    ['Ponto de equilíbrio', ind.pontoEquilibrio === null ? '—' : formatBRL(ind.pontoEquilibrio)],
    ['Ponto de equilíbrio (média do trimestre)', calc.peTrimestre === null ? '—' : formatBRL(calc.peTrimestre)],
    ['Produtividade por pessoa', ind.produtividade === null ? '—' : formatBRL(ind.produtividade)],
    ['Ticket médio salão', ind.ticketSalao === null ? '—' : formatBRL(ind.ticketSalao)],
    ['Ticket médio delivery', ind.ticketDelivery === null ? '—' : formatBRL(ind.ticketDelivery)],
  ] : []

  const lancsDaConta = drill && pronto ? pronto.entradas.filter((x) => x.account_id === drill) : []
  const nomeDrill = pronto?.contas.find((c) => c.id === drill)?.name ?? ''

  return (
    <div className="painel livro dre">
      <div className="dre-cab" aria-hidden="true">
        <strong>{nomeRestaurante}</strong>
        <span>DRE — {nomeDoMes(mes)}</span>
      </div>
      <div className="livro-filtros no-print">
        <label>Mês<input type="month" value={mes.slice(0, 7)} onChange={(e) => e.target.value && setMes(`${e.target.value}-01`)} /></label>
        <button type="button" className="btn-line dre-imprimir" onClick={() => window.print()}>Imprimir / PDF</button>
      </div>
      {!pronto && <p className="muted">Carregando...</p>}
      {pronto?.falhou && <p className="erro" role="alert">Não foi possível carregar o DRE.</p>}
      {pronto && calc && (
        <>
          <div className="dre-estado">
            {calc.fechado ? (
              <>
                <span className="pill ok">Mês fechado em {dataNoFuso(calc.fechado, timezone)}</span>
                {admin && !reabrindo && <button type="button" className="btn-line no-print" onClick={() => { setReabrindo(true); setErro('') }}>Reabrir</button>}
              </>
            ) : (
              admin && !confirmando && <button type="button" className="btn-line no-print" onClick={() => { setConfirmando(true); setErro('') }}>Fechar mês</button>
            )}
            {calc.importado && <span className="muted">Mês importado em totais</span>}
          </div>
          {confirmando && (
            <div className="confirma no-print">
              <p>Depois de fechado, ninguém consegue lançar nem mudar nada neste mês. Fechar {nomeDoMes(mes)}?</p>
              <div className="acoes">
                <button type="button" className="btn" disabled={ocupado} onClick={() => void fechar()}>Sim, fechar o mês</button>
                <button type="button" className="btn-line" onClick={() => setConfirmando(false)}>Cancelar</button>
              </div>
            </div>
          )}
          {reabrindo && (
            <div className="confirma no-print">
              <label>Motivo<input type="text" value={motivo} onChange={(e) => setMotivo(e.target.value)} /></label>
              <div className="acoes">
                <button type="button" className="btn" disabled={ocupado} onClick={reabrir}>Confirmar reabertura</button>
                <button type="button" className="btn-line" onClick={() => { setReabrindo(false); setErro('') }}>Cancelar</button>
              </div>
            </div>
          )}
          {erro && <p className="erro" role="alert">{erro}</p>}

          <div className="tabela-rolagem">
            <table className="livro-tabela dre-tabela">
              <thead>
                <tr>
                  <th className="dre-c1">Linha</th><th className="num dre-c2">R$</th><th className="num dre-c3">%</th>
                  {COLUNAS.map((c) => <th key={c} className="num dre-comp">{c}</th>)}
                </tr>
              </thead>
              <tbody>{linhasTabela(principais, true)}</tbody>
            </table>
          </div>

          {drill && (
            <div className="dre-drill no-print">
              <h3>{nomeDrill} — lançamentos de {nomeDoMes(mes)}</h3>
              {lancsDaConta.length === 0 ? <p className="muted">Nenhum lançamento neste mês.</p> : (
                <ul>
                  {lancsDaConta.map((x) => (
                    <li key={x.id}><span>{dataCurta(x.paid_on ?? x.competence_on)}</span><span>{x.description}</span><strong>{formatBRL(x.amount_cents)}</strong></li>
                  ))}
                </ul>
              )}
              <a className="btn-line" href={`#/financeiro/livro/${mes}/${drill}`}>Ver no Livro caixa</a>
            </div>
          )}

          <section className="bloco">
          <h2>Indicadores</h2>
          <div className="ind-grade">
            {cartoes.map(([rotulo, valor]) => (
              <div key={rotulo} className="ind"><span className="ind-rotulo">{rotulo}</span><strong className="ind-valor">{valor}</strong></div>
            ))}
          </div>
          </section>

          <section className="bloco">
          <h2>Informações não operacionais</h2>
          <div className="tabela-rolagem">
            <table className="livro-tabela dre-tabela">
              <tbody>{linhasTabela(naoOp, false)}</tbody>
            </table>
          </div>
          </section>
        </>
      )}
    </div>
  )
}
