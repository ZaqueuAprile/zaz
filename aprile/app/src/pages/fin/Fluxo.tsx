import { useEffect, useMemo, useState } from 'react'
import Barras from '../../components/Barras'
import {
  caixaDias, config as carregarConfig, contas as carregarContas, contasAPagar, lancamentosLivro, saldoCaixa, vendasDias,
} from '../../fin/api'
import { SALES_METHOD_LABEL } from '../../fin/dre'
import { previsao } from '../../fin/fluxo'
import { DRE_GROUP_LABEL, type DreGroup } from '../../fin/grupos'
import { formatBRL } from '../../fin/money'
import { hojeNoFuso, mesAtual, PADRAO_FUSO } from '../../fin/mes'

interface Conta { id: string; parent_id: string | null; level: string; name: string; dre_group: string; affects_cash?: boolean }
interface DiaCaixa { day: string; in_cents: number; out_cents: number }
interface VendaDia { day: string; payment_method: string; cents: number }
interface Lanc { kind: 'entrada' | 'saida'; amount_cents: number; account_id: string }
interface Pagar { due_on: string | null; cents: number; description: string }
interface Carga {
  chave: string
  falhou: boolean
  semSaldoInicial: boolean
  saldoAnterior: number
  caixa: DiaCaixa[]
  vendas: VendaDia[]
  lancs: Lanc[]
  contas: Conta[]
  saldoHoje: number
  vendas28: VendaDia[]
  pagar: Pagar[]
}

const MSG_SEM_SOCIOS = 'Saldo sem as movimentações dos sócios'
const ORDEM_GRUPOS = Object.keys(DRE_GROUP_LABEL)
const ORDEM_FORMAS = Object.keys(SALES_METHOD_LABEL)

const ultimoDia = (mes: string) => new Date(Date.UTC(Number(mes.slice(0, 4)), Number(mes.slice(5, 7)), 0)).toISOString().slice(0, 10)
function somaDias(iso: string, n: number): string {
  const [y, m, d] = iso.split('-').map(Number)
  return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10)
}
const dia = (iso: string) => `${iso.slice(8, 10)}/${iso.slice(5, 7)}`

export default function Fluxo({ rid, timezone = PADRAO_FUSO, semSocios = false }: { rid: string; timezone?: string; semSocios?: boolean }) {
  const [mes, setMes] = useState(() => mesAtual(timezone))
  const [carga, setCarga] = useState<Carga | null>(null)
  const hoje = hojeNoFuso(timezone)
  const chave = `${rid}|${mes}|${hoje}`

  useEffect(() => {
    let vivo = true
    const fim = ultimoDia(mes)
    void (async () => {
      const [cfg, ct, cx, sAnt, vm, l, sHoje, v28, pg] = await Promise.all([
        carregarConfig(rid),
        carregarContas(rid),
        caixaDias(rid, '2000-01-01', fim),
        saldoCaixa(rid, somaDias(mes, -1)),
        vendasDias(rid, mes, fim),
        lancamentosLivro(rid, { from: mes, to: fim, situacao: 'pagos' }),
        saldoCaixa(rid, hoje),
        vendasDias(rid, somaDias(hoje, -28), somaDias(hoje, -1)),
        contasAPagar(rid),
      ])
      if (!vivo) return
      const falhou = [cfg, ct, cx, sAnt, vm, l, sHoje, v28, pg].some((r) => r.error)
      const caixa = (cx.data as DiaCaixa[] | null) ?? []
      const temHistorico = caixa.some((c) => c.day < mes && (Number(c.in_cents) !== 0 || Number(c.out_cents) !== 0))
      const aberto = (cfg.data as { opening_balance_on?: string | null } | null)?.opening_balance_on
      setCarga({
        chave, falhou, semSaldoInicial: !aberto && !temHistorico,
        saldoAnterior: Number(sAnt.data ?? 0), caixa, vendas: (vm.data as VendaDia[] | null) ?? [],
        lancs: (l.data as Lanc[] | null) ?? [], contas: (ct.data as Conta[] | null) ?? [],
        saldoHoje: Number(sHoje.data ?? 0), vendas28: (v28.data as VendaDia[] | null) ?? [], pagar: (pg.data as Pagar[] | null) ?? [],
      })
    })()
    return () => { vivo = false }
  }, [rid, mes, hoje, chave])

  const pronto = carga?.chave === chave ? carga : null

  const resumo = useMemo(() => {
    if (!pronto || pronto.falhou || pronto.semSaldoInicial) return null
    const porId = new Map(pronto.contas.map((c) => [c.id, c]))
    const formas = new Map<string, number>()
    for (const v of pronto.vendas) if (v.payment_method !== 'fiado') formas.set(v.payment_method, (formas.get(v.payment_method) ?? 0) + Number(v.cents))
    const vendas = [...formas].filter(([, c]) => c !== 0)
      .sort((a, b) => (ORDEM_FORMAS.indexOf(a[0]) + 1 || 99) - (ORDEM_FORMAS.indexOf(b[0]) + 1 || 99))
      .map(([f, c]) => ({ nome: SALES_METHOD_LABEL[f] ?? f, cents: c }))
    const outras = new Map<string, { nome: string; cents: number }>()
    const grupos = new Map<string, { total: number; contas: Map<string, { nome: string; cents: number }> }>()
    for (const e of pronto.lancs) {
      const folha = porId.get(e.account_id)
      if (!folha || folha.affects_cash === false) continue
      const conta = (folha.parent_id && porId.get(folha.parent_id)) || folha
      const cents = Number(e.amount_cents)
      if (e.kind === 'entrada') {
        const o = outras.get(conta.id) ?? { nome: conta.name, cents: 0 }
        o.cents += cents
        outras.set(conta.id, o)
      } else {
        const g = grupos.get(conta.dre_group) ?? { total: 0, contas: new Map() }
        g.total += cents
        const c = g.contas.get(conta.id) ?? { nome: conta.name, cents: 0 }
        c.cents += cents
        g.contas.set(conta.id, c)
        grupos.set(conta.dre_group, g)
      }
    }
    const entrou = pronto.caixa.filter((c) => c.day >= mes).reduce((s, c) => s + Number(c.in_cents), 0)
    const saiu = pronto.caixa.filter((c) => c.day >= mes).reduce((s, c) => s + Number(c.out_cents), 0)
    return {
      vendas, outras: [...outras.values()], entrou, saiu, saldoMes: entrou - saiu, acumulado: pronto.saldoAnterior + entrou - saiu,
      saidas: [...grupos].sort((a, b) => ORDEM_GRUPOS.indexOf(a[0]) - ORDEM_GRUPOS.indexOf(b[0]))
        .map(([g, v]) => ({ grupo: DRE_GROUP_LABEL[g as DreGroup] ?? g, total: v.total, contas: [...v.contas.values()] })),
    }
  }, [pronto, mes])

  const prev = useMemo(() => {
    if (!pronto || pronto.falhou || pronto.semSaldoInicial) return null
    const porDia = new Map<string, number>()
    for (const v of pronto.vendas28) if (v.payment_method !== 'fiado') porDia.set(v.day, (porDia.get(v.day) ?? 0) + Number(v.cents))
    const pagar = pronto.pagar.map((p) => ({ due_on: p.due_on ?? hoje, cents: Number(p.cents), description: p.description }))
    const r = previsao({
      hoje, saldoHoje: pronto.saldoHoje,
      vendasUltimas4Semanas: [...porDia].map(([day, cents]) => ({ day, cents })),
      contasAPagar: pagar,
    })
    const primeiro = somaDias(hoje, 1)
    const nomes = new Map<string, string[]>()
    for (const p of pagar) {
      const d = p.due_on < primeiro ? primeiro : p.due_on
      nomes.set(d, [...(nomes.get(d) ?? []), p.description])
    }
    return { ...r, nomes }
  }, [pronto, hoje])

  const rotuloSaldo = semSocios ? <p className="muted">{MSG_SEM_SOCIOS}</p> : null

  return (
    <div className="fluxo">
      <div className="livro-filtros">
        <label>Mês<input type="month" value={mes.slice(0, 7)} onChange={(e) => e.target.value && setMes(`${e.target.value}-01`)} /></label>
      </div>
      {!pronto && <p className="muted">Carregando...</p>}
      {pronto?.falhou && <p className="erro" role="alert">Não foi possível carregar o fluxo de caixa.</p>}
      {pronto && !pronto.falhou && pronto.semSaldoInicial && (
        <p className="muted">
          Informe o saldo inicial para ver o saldo e a previsão. <a href="#/financeiro/configurar">Configurar</a>
        </p>
      )}
      {resumo && pronto && (
        <section aria-label="Resumo do mês">
          <h2>Resumo do mês</h2>
          {rotuloSaldo}
          <div className="tabela-rolagem">
            <table className="livro-tabela">
              <tbody>
                <tr><th scope="row">Saldo anterior</th><td className="num">{formatBRL(pronto.saldoAnterior)}</td></tr>
                <tr><th scope="row">Entradas</th><td className="num entrada">{formatBRL(resumo.entrou)}</td></tr>
                {resumo.vendas.length > 0 && <tr><td colSpan={2}><strong>Vendas</strong></td></tr>}
                {resumo.vendas.map((v) => <tr key={v.nome}><td>{v.nome}</td><td className="num">{formatBRL(v.cents)}</td></tr>)}
                {resumo.outras.length > 0 && <tr><td colSpan={2}><strong>Outras entradas</strong></td></tr>}
                {resumo.outras.map((o) => <tr key={o.nome}><td>{o.nome}</td><td className="num">{formatBRL(o.cents)}</td></tr>)}
                <tr><th scope="row">Saídas</th><td className="num saida">{formatBRL(-resumo.saiu)}</td></tr>
                {resumo.saidas.map((g) => (
                  <FragmentoGrupo key={g.grupo} grupo={g.grupo} total={g.total} contas={g.contas} />
                ))}
                <tr><th scope="row">Saldo do mês</th><td className="num">{formatBRL(resumo.saldoMes)}</td></tr>
                <tr><th scope="row">Saldo acumulado</th><td className="num">{formatBRL(resumo.acumulado)}</td></tr>
              </tbody>
            </table>
          </div>
        </section>
      )}
      {prev && pronto && (
        <section aria-label="Previsão para 35 dias">
          <h2>Previsão para os próximos 35 dias</h2>
          {rotuloSaldo}
          <p className="muted">Saldo de hoje: {formatBRL(pronto.saldoHoje)}. A venda prevista é a média dos últimos 4 mesmos dias da semana, sem fiado.</p>
          {prev.primeiroNegativo && <p className="erro" role="alert">O saldo previsto fica negativo em {dia(prev.primeiroNegativo)}.</p>}
          <Barras titulo="Saldo previsto por dia" dados={prev.dias.map((d) => ({ rotulo: dia(d.day), valor: d.saldo }))} />
          {prev.dias.some((d) => d.pagar > 0) ? (
            <div className="tabela-rolagem">
              <table className="livro-tabela">
                <thead><tr><th>Dia</th><th>Contas a pagar</th><th className="num">Valor</th><th className="num">Saldo previsto</th></tr></thead>
                <tbody>
                  {prev.dias.filter((d) => d.pagar > 0).map((d) => (
                    <tr key={d.day}>
                      <td>{dia(d.day)}</td>
                      <td>{(prev.nomes.get(d.day) ?? []).join(', ')}</td>
                      <td className="num saida">{formatBRL(-d.pagar)}</td>
                      <td className="num">{formatBRL(d.saldo)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : <p className="muted">Nenhuma conta a pagar nos próximos 35 dias.</p>}
        </section>
      )}
    </div>
  )
}

function FragmentoGrupo({ grupo, total, contas }: { grupo: string; total: number; contas: { nome: string; cents: number }[] }) {
  return (
    <>
      <tr><td><strong>{grupo}</strong></td><td className="num saida">{formatBRL(-total)}</td></tr>
      {contas.map((c) => <tr key={c.nome}><td>{c.nome}</td><td className="num">{formatBRL(-c.cents)}</td></tr>)}
    </>
  )
}
