import { useCallback, useEffect, useMemo, useState } from 'react'
import {
  aprovarLancamento, contas as carregarContas, descartarLancamento, excluirLancamento, lancamentosLivro, marcarPago, mensagemErro,
  saldoCaixa, urlComprovante, vendasDias, type Entrada, type Situacao,
} from '../../fin/api'
import { saldoCorrido } from '../../fin/fluxo'
import { formatBRL } from '../../fin/money'
import { hojeNoFuso, mesAtual, PADRAO_FUSO } from '../../fin/mes'
import { useSession } from '../../lib/session-context'
import Lancar from './Lancar'

type Linha = Entrada & { venda?: boolean }
interface VendaDia { day: string; payment_method: string; cents: number }
interface Conta { id: string; parent_id: string | null; level: string; name: string; affects_cash?: boolean }

const SITUACOES: Array<[Situacao, string]> = [['todos', 'Todos'], ['pagos', 'Pagos'], ['a_pagar', 'A pagar'], ['a_conferir', 'A conferir']]
const FORMAS: Record<string, string> = {
  pix: 'Pix', dinheiro: 'Dinheiro', boleto: 'Boleto', cartao_pj: 'Cartão PJ', debito: 'Débito', transferencia: 'Transferência',
}
const MSG_CONFIRMA = 'Excluir este lançamento? Fica registrado no histórico.'

/** Último dia do mês anterior a `mes` ('YYYY-MM-01'). */
function diaAnterior(mes: string): string {
  const d = new Date(Date.UTC(Number(mes.slice(0, 4)), Number(mes.slice(5, 7)) - 1, 1) - 86_400_000)
  return d.toISOString().slice(0, 10)
}

function ultimoDia(mes: string): string {
  const d = new Date(Date.UTC(Number(mes.slice(0, 4)), Number(mes.slice(5, 7)), 0))
  return d.toISOString().slice(0, 10)
}

const dataDe = (e: Linha) => e.paid_on ?? e.competence_on
const dia = (iso: string) => `${iso.slice(8, 10)}/${iso.slice(5, 7)}`

export default function LivroCaixa({ rid, timezone = PADRAO_FUSO, mesInicial, contaInicial, admin = false }: {
  rid: string; timezone?: string; mesInicial?: string; contaInicial?: string
  /** Só dona/suporte aprovam lançamentos a conferir. */
  admin?: boolean
}) {
  const { user } = useSession()
  const [mes, setMes] = useState(() => (mesInicial && /^\d{4}-\d{2}-01$/.test(mesInicial) ? mesInicial : mesAtual(timezone)))
  const [contaId, setContaId] = useState(contaInicial ?? '')
  const [situacao, setSituacao] = useState<Situacao>('todos')
  const [listaContas, setListaContas] = useState<Conta[]>([])
  const [linhas, setLinhas] = useState<Linha[]>([])
  const [vendas, setVendas] = useState<VendaDia[]>([])
  const [saldoInicial, setSaldoInicial] = useState(0)
  const [saldoFalhou, setSaldoFalhou] = useState(false)
  const [versao, setVersao] = useState(0)
  const [carregadoDe, setCarregadoDe] = useState('')
  const chave = `${rid}|${mes}|${contaId}|${situacao}|${versao}`
  const carregando = carregadoDe !== chave
  const [falhou, setFalhou] = useState(false)
  const [editando, setEditando] = useState<string | null>(null)
  const [confirmando, setConfirmando] = useState<string | null>(null)
  const [ocupado, setOcupado] = useState<string | null>(null)
  const [erros, setErros] = useState<Record<string, string>>({})

  useEffect(() => {
    let vivo = true
    void carregarContas(rid).then((r) => {
      if (vivo) setListaContas((r.data as Conta[] | null) ?? [])
    })
    return () => { vivo = false }
  }, [rid])

  useEffect(() => {
    let vivo = true
    void (async () => {
      const [l, s, v] = await Promise.all([
        lancamentosLivro(rid, { from: mes, to: ultimoDia(mes), accountId: contaId || undefined, situacao }),
        saldoCaixa(rid, diaAnterior(mes)),
        vendasDias(rid, mes, ultimoDia(mes)),
      ])
      if (!vivo) return
      setFalhou(!!l.error || !!s.error || !!v.error)
      setVendas((v.data as VendaDia[] | null) ?? [])
      setLinhas((l.data as Entrada[] | null) ?? [])
      setSaldoInicial(Number(s.data ?? 0))
      setSaldoFalhou(!!s.error)
      setCarregadoDe(chave)
    })()
    return () => { vivo = false }
  }, [rid, mes, contaId, situacao, versao, chave])

  const recarregar = useCallback(() => setVersao((v) => v + 1), [])
  const nomeConta = useMemo(() => new Map(listaContas.map((c) => [c.id, c.name])), [listaContas])
  // Folhas que não mexem no caixa (ex.: consumo dos sócios) ficam fora do saldo e não têm "a pagar".
  const semCaixa = useMemo(() => new Set(listaContas.filter((c) => c.affects_cash === false).map((c) => c.id)), [listaContas])
  // O saldo corrido só vale para a lista inteira do caixa: sem filtro de conta e só com os pagos à vista.
  const mostraSaldo = (situacao === 'todos' || situacao === 'pagos') && !contaId && !saldoFalhou
  // Vendas entram no caixa no dia da venda (menos fiado): uma linha por dia, só leitura.
  const linhasVenda = useMemo<Linha[]>(() => {
    if (!mostraSaldo) return []
    const porDia = new Map<string, number>()
    for (const v of vendas) if (v.payment_method !== 'fiado') porDia.set(v.day, (porDia.get(v.day) ?? 0) + Number(v.cents))
    return [...porDia].filter(([, c]) => c > 0).map(([day, c]) => ({
      id: `venda-${day}`, restaurant_id: rid, kind: 'entrada', amount_cents: c, description: 'Vendas do dia', supplier: null,
      account_id: null, partner_id: null, competence_on: day, due_on: null, paid_on: day, payment_method: null,
      status: 'confirmado', receipt_path: null, created_at: '', venda: true,
    }))
  }, [vendas, mostraSaldo, rid])
  const ordenadas = useMemo(
    () => [...linhas.filter((e) => situacao !== 'a_pagar' || !(e.account_id !== null && semCaixa.has(e.account_id))), ...linhasVenda].sort((a, b) => dataDe(a).localeCompare(dataDe(b)) || a.created_at.localeCompare(b.created_at)),
    [linhas, linhasVenda, situacao, semCaixa],
  )

  const saldos = useMemo(() => {
    const pagos = ordenadas.filter((e) => e.paid_on !== null && e.status === 'confirmado' && !(e.account_id !== null && semCaixa.has(e.account_id)))
    const corrido = saldoCorrido(
      saldoInicial,
      pagos.map((e) => ({ day: dataDe(e), in: e.kind === 'entrada' ? e.amount_cents : 0, out: e.kind === 'saida' ? e.amount_cents : 0 })),
    )
    const m = new Map<string, { antes: number; depois: number }>()
    pagos.forEach((e, i) => m.set(e.id, { antes: i === 0 ? saldoInicial : corrido[i - 1].saldo, depois: corrido[i].saldo }))
    return m
  }, [ordenadas, saldoInicial, semCaixa])

  async function executar(id: string, f: () => Promise<{ error: { code?: string; message?: string } | null }>) {
    setOcupado(id)
    setErros((x) => ({ ...x, [id]: '' }))
    try {
      const r = await f()
      if (r.error) setErros((x) => ({ ...x, [id]: mensagemErro(r.error) }))
      else {
        setConfirmando(null)
        recarregar()
      }
    } finally {
      setOcupado(null)
    }
  }

  async function abrirComprovante(e: Linha) {
    if (!e.receipt_path) return
    const aba = window.open('', '_blank')
    const r = await urlComprovante(e.receipt_path)
    const url = r.data?.signedUrl
    if (url && aba) {
      aba.opener = null
      aba.location.href = url
    } else {
      aba?.close()
      setErros((x) => ({ ...x, [e.id]: 'Não foi possível abrir o comprovante.' }))
    }
  }

  return (
    <div className="livro">
      <div className="livro-filtros">
        <label>Mês<input type="month" value={mes.slice(0, 7)} onChange={(e) => e.target.value && setMes(`${e.target.value}-01`)} /></label>
        <label>Conta
          <select value={contaId} onChange={(e) => setContaId(e.target.value)}>
            <option value="">Todas</option>
            {listaContas.filter((c) => c.level === 'folha').map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
          </select>
        </label>
        <label>Situação
          <select value={situacao} onChange={(e) => setSituacao(e.target.value as Situacao)}>
            {SITUACOES.map(([v, t]) => <option key={v} value={v}>{t}</option>)}
          </select>
        </label>
      </div>
      {falhou && <p className="erro" role="alert">Não foi possível carregar o livro caixa.</p>}
      {mostraSaldo && !carregando && <p className="muted">Saldo no início do mês: {formatBRL(saldoInicial)}</p>}
      {!carregando && !falhou && ordenadas.length === 0 && <p className="muted">Nenhum lançamento neste período.</p>}
      {ordenadas.length > 0 && (
        <div className="tabela-rolagem">
          <table className="livro-tabela">
            <thead>
              <tr>
                <th>Data</th><th>Descrição</th><th>Conta</th><th className="num">Valor</th><th>Forma</th><th>Situação</th>
                {mostraSaldo && <th className="num">Saldo</th>}<th>Ações</th>
              </tr>
            </thead>
            <tbody>
              {ordenadas.map((e) => {
                const s = saldos.get(e.id)
                const aConferir = !e.venda && e.status === 'a_conferir'
                const foraDoCaixa = !e.venda && (e.account_id !== null && semCaixa.has(e.account_id))
                const nome = e.description || (e.account_id && nomeConta.get(e.account_id)) || 'Lançamento'
                return (
                  <tr key={e.id} className={aConferir ? 'a-conferir' : undefined}>
                    <td>{dia(dataDe(e))}</td>
                    <td>
                      {e.venda ? nome : <button type="button" className="link" onClick={() => setEditando(editando === e.id ? null : e.id)}>{nome}</button>}
                      {editando === e.id && (
                        <div className="livro-editar">
                          <Lancar rid={rid} timezone={timezone} editar={e} onCancelar={() => setEditando(null)}
                            onSalvo={() => { setEditando(null); recarregar() }} />
                        </div>
                      )}
                      {erros[e.id] && <p className="erro" role="alert">{erros[e.id]}</p>}
                    </td>
                    <td>{e.venda ? '' : e.account_id ? nomeConta.get(e.account_id) ?? '' : 'Sem conta'}</td>
                    <td className={`num ${e.kind === 'entrada' ? 'entrada' : 'saida'}`}>{formatBRL(e.kind === 'entrada' ? e.amount_cents : -e.amount_cents)}</td>
                    <td>{e.payment_method ? FORMAS[e.payment_method] ?? e.payment_method : ''}</td>
                    <td>{aConferir ? <span className="pill">A conferir</span> : foraDoCaixa ? 'Sem caixa' : e.paid_on ? 'Pago' : 'A pagar'}</td>
                    {mostraSaldo && <td className="num">{s ? `${formatBRL(s.antes)} → ${formatBRL(s.depois)}` : ''}</td>}
                    <td>
                      {e.venda ? null : confirmando === e.id ? (
                        <div className="confirma" role="alertdialog" aria-label="Confirmar exclusão">
                          <p>{MSG_CONFIRMA}</p>
                          <div className="acoes">
                            <button type="button" className="btn perigo" disabled={ocupado === e.id} onClick={() => void executar(e.id, () => (e.origin === 'recorrencia' ? descartarLancamento(e.id) : excluirLancamento(e.id)))}>Sim, excluir</button>
                            <button type="button" className="btn-line" onClick={() => setConfirmando(null)}>Cancelar</button>
                          </div>
                        </div>
                      ) : (
                        <div className="acoes">
                          {aConferir && admin && e.account_id && user && (
                            <button type="button" className="btn-line" disabled={ocupado === e.id} onClick={() => void executar(e.id, () => aprovarLancamento(e.id, user.id))}>Aprovar</button>
                          )}
                          {!aConferir && !foraDoCaixa && e.paid_on === null && (
                            <button type="button" className="btn-line" disabled={ocupado === e.id} onClick={() => void executar(e.id, () => marcarPago(e.id, hojeNoFuso(timezone)))}>Marcar como pago</button>
                          )}
                          {e.receipt_path && <button type="button" className="btn-line" onClick={() => void abrirComprovante(e)}>Comprovante</button>}
                          <button type="button" className="btn-line perigo-txt" onClick={() => setConfirmando(e.id)}>{aConferir ? 'Descartar' : 'Excluir'}</button>
                        </div>
                      )}
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
      )}
    </div>
  )
}
