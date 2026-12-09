import { useEffect, useMemo, useState } from 'react'
import {
  contas as carregarContas, lancamentos, mensagemErro, movimentosSocios, salvarLancamento, socios as carregarSocios,
  type Entrada,
} from '../../fin/api'
import { hojeNoFuso, mesAtual, PADRAO_FUSO } from '../../fin/mes'
import { formatBRL, parseBRL } from '../../fin/money'
import { saldoSocio } from '../../fin/socios'

interface Socio { id: string; name: string; active: boolean }
interface Conta { id: string; name: string; parent_id: string | null; level: string; partner_kind: string | null; dre_group: string }
interface Mov { partner_id: string | null; month: string; partner_kind: string; cents: number }
interface Carga { chave: string; falhou: boolean; socios: Socio[]; contas: Conta[]; moves: Mov[]; lancs: Entrada[] }

const SEM_SOCIO = 'sem-socio'
const ultimoDia = (mes: string) => new Date(Date.UTC(Number(mes.slice(0, 4)), Number(mes.slice(5, 7)), 0)).toISOString().slice(0, 10)
const dia = (iso: string) => `${iso.slice(8, 10)}/${iso.slice(5, 7)}`

export default function Socios({ rid, timezone = PADRAO_FUSO }: { rid: string; timezone?: string }) {
  const [mes, setMes] = useState(() => mesAtual(timezone))
  const [carga, setCarga] = useState<Carga | null>(null)
  const [recarga, setRecarga] = useState(0)
  const [aberto, setAberto] = useState<Record<string, boolean>>({})
  const [notinha, setNotinha] = useState(false)
  const chave = `${rid}|${mes}|${recarga}`

  useEffect(() => {
    let vivo = true
    const fim = ultimoDia(mes)
    void (async () => {
      const [s, ct, mv, l] = await Promise.all([
        carregarSocios(rid), carregarContas(rid), movimentosSocios(rid, '2000-01-01', fim), lancamentos(rid, { from: mes, to: fim, status: 'confirmado' }),
      ])
      if (!vivo) return
      setCarga({
        chave, falhou: [s, ct, mv, l].some((r) => r.error),
        socios: (s.data as Socio[] | null) ?? [], contas: (ct.data as Conta[] | null) ?? [],
        moves: ((mv.data as Mov[] | null) ?? []).map((m) => ({ ...m, cents: Number(m.cents) })),
        lancs: (l.data as Entrada[] | null) ?? [],
      })
    })()
    return () => { vivo = false }
  }, [rid, mes, chave])

  const pronto = carga?.chave === chave ? carga : null

  const cards = useMemo(() => {
    if (!pronto || pronto.falhou) return []
    // Sócio inativo continua aparecendo enquanto tiver movimentos (o saldo dele não some).
    const comMovimento = new Set(pronto.moves.map((m) => m.partner_id))
    const grupos = pronto.socios.filter((s) => s.active || comMovimento.has(s.id)).map((s) => ({ id: s.id, nome: s.name, inativo: !s.active }))
    if (pronto.moves.some((m) => m.partner_id === null)) grupos.push({ id: SEM_SOCIO, nome: 'Sem sócio', inativo: false })
    const porId = new Map(pronto.contas.map((c) => [c.id, c]))
    const ehSocio = (aid: string) => {
      const a = porId.get(aid)
      const p = a?.parent_id ? porId.get(a.parent_id) : undefined
      return !!a && (a.partner_kind !== null || p?.partner_kind != null || a.dre_group === 'retirada' || p?.dre_group === 'retirada')
    }
    const lancsSocio = pronto.lancs.filter((e) => e.account_id !== null && ehSocio(e.account_id))
    return grupos.map((g) => {
      const meus = pronto.moves.filter((m) => (g.id === SEM_SOCIO ? m.partner_id === null : m.partner_id === g.id))
      return {
        ...g,
        mes: saldoSocio(meus.filter((m) => m.month === mes)),
        acumulado: saldoSocio(meus).saldo,
        lancs: lancsSocio.filter((e) => (g.id === SEM_SOCIO ? e.partner_id === null : e.partner_id === g.id)),
      }
    })
  }, [pronto, mes])

  const nomeConta = new Map((pronto?.contas ?? []).map((c) => [c.id, c.name]))
  const folhaConsumo = pronto?.contas.find((c) => c.level === 'folha' && c.partner_kind === 'consumo_socio')

  return (
    <div className="socios">
      <div className="livro-filtros">
        <label>Mês<input type="month" value={mes.slice(0, 7)} onChange={(e) => e.target.value && setMes(`${e.target.value}-01`)} /></label>
        <button type="button" onClick={() => setNotinha((v) => !v)} disabled={!pronto || pronto.falhou}>Notinha</button>
      </div>
      {!pronto && <p className="muted">Carregando...</p>}
      {pronto?.falhou && <p className="erro" role="alert">Não foi possível carregar os sócios.</p>}
      {notinha && pronto && !pronto.falhou && (
        <FormNotinha
          rid={rid} socios={pronto.socios.filter((s) => s.active)} contaId={folhaConsumo?.id} hoje={hojeNoFuso(timezone)}
          onSalvo={() => { setNotinha(false); setRecarga((n) => n + 1) }} onCancelar={() => setNotinha(false)}
        />
      )}
      {pronto && !pronto.falhou && cards.length === 0 && <p className="muted">Nenhum sócio cadastrado.</p>}
      {cards.map((c) => (
        <section key={c.id} className="card-socio" aria-label={c.nome}>
          <h2>{c.nome}{c.inativo && <> <span className="pill">inativo</span></>}</h2>
          <dl className="socio-linhas">
            <div><dt>Aportes</dt><dd>{formatBRL(c.mes.aportes)}</dd></div>
            <div><dt>Empréstimos</dt><dd>{formatBRL(c.mes.emprestimos)}</dd></div>
            <div><dt>Devoluções</dt><dd>{formatBRL(c.mes.devolucoes)}</dd></div>
            <div><dt>Consumo</dt><dd>{formatBRL(c.mes.consumo)}</dd></div>
          </dl>
          <p><strong>Saldo {formatBRL(c.mes.saldo)}</strong></p>
          <p><strong>Saldo acumulado {formatBRL(c.acumulado)}</strong></p>
          <div className="muted">
            <span>Fora do saldo</span>
            <p>Pró-labore {formatBRL(c.mes.proLabore)} · Distribuição {formatBRL(c.mes.distribuicao)}</p>
          </div>
          <button type="button" aria-expanded={!!aberto[c.id]} onClick={() => setAberto((a) => ({ ...a, [c.id]: !a[c.id] }))}>
            {aberto[c.id] ? 'Esconder lançamentos' : 'Ver lançamentos'}
          </button>
          {aberto[c.id] && (
            c.lancs.length === 0 ? <p className="muted">Nenhum lançamento no mês.</p> : (
              <div className="tabela-rolagem">
                <table className="livro-tabela">
                  <thead><tr><th>Dia</th><th>Descrição</th><th>Conta</th><th className="num">Valor</th></tr></thead>
                  <tbody>
                    {c.lancs.map((e) => (
                      <tr key={e.id}><td>{dia(e.competence_on)}</td><td>{e.description}</td><td>{(e.account_id && nomeConta.get(e.account_id)) || ''}</td><td className="num">{e.kind === 'saida' ? '-' : '+'}{formatBRL(Number(e.amount_cents))}</td></tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )
          )}
        </section>
      ))}
    </div>
  )
}

function FormNotinha({ rid, socios, contaId, hoje, onSalvo, onCancelar }: {
  rid: string; socios: Socio[]; contaId?: string; hoje: string; onSalvo: () => void; onCancelar: () => void
}) {
  const [socio, setSocio] = useState('')
  const [valor, setValor] = useState('')
  const [data, setData] = useState(hoje)
  const [erro, setErro] = useState<string | null>(null)
  const [salvando, setSalvando] = useState(false)

  async function salvar() {
    const cents = parseBRL(valor)
    if (!socio) return setErro('Escolha o sócio.')
    if (cents === null || cents <= 0) return setErro('Informe um valor válido.')
    if (!contaId) return setErro('A conta Consumo dos sócios não foi encontrada.')
    setErro(null)
    setSalvando(true)
    const r = await salvarLancamento({
      restaurant_id: rid, kind: 'saida', amount_cents: cents, description: 'Notinha', account_id: contaId, partner_id: socio,
      competence_on: data, paid_on: null, status: 'confirmado',
    })
    setSalvando(false)
    if (r.error) return setErro(mensagemErro(r.error))
    onSalvo()
  }

  return (
    <form className="livro-filtros" onSubmit={(e) => { e.preventDefault(); void salvar() }}>
      <label>Sócio
        <select value={socio} onChange={(e) => setSocio(e.target.value)}>
          <option value="">Escolha</option>
          {socios.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
        </select>
      </label>
      <label>Valor<input inputMode="decimal" value={valor} onChange={(e) => setValor(e.target.value)} placeholder="0,00" /></label>
      <label>Data<input type="date" value={data} onChange={(e) => setData(e.target.value)} /></label>
      <button type="submit" disabled={salvando}>Salvar notinha</button>
      <button type="button" onClick={onCancelar}>Cancelar</button>
      {erro && <p className="erro" role="alert">{erro}</p>}
    </form>
  )
}
