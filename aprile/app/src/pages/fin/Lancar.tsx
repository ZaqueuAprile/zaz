import { useEffect, useMemo, useRef, useState } from 'react'
import {
  type Entrada, aliases as aliasesDe, contas as carregarContas, enviarComprovante, historicoLancamentos, mensagemErro,
  salvarLancamento, salvarRecorrencia, socios as carregarSocios, upsertAlias,
} from '../../fin/api'
import { parseBRL } from '../../fin/money'
import { hojeNoFuso, PADRAO_FUSO } from '../../fin/mes'
import { normalizar, sugerirConta } from '../../fin/sugestao'

interface Conta { id: string; parent_id: string | null; level: string; name: string; dre_group: string; partner_kind: string | null; active: boolean; sort: number }
interface Socio { id: string; name: string; active: boolean }
interface Folha { id: string; rotulo: string; socio: boolean }

const FORMAS = [
  ['pix', 'Pix'], ['dinheiro', 'Dinheiro'], ['boleto', 'Boleto'],
  ['cartao_pj', 'Cartão PJ'], ['debito', 'Débito'], ['transferencia', 'Transferência'],
] as const

const hoje = hojeNoFuso

function centavosParaCampo(c: number): string {
  return `${Math.floor(c / 100)},${String(c % 100).padStart(2, '0')}`
}

function proximoMes(data: string): string {
  const [y, m] = data.split('-').map(Number)
  return m === 12 ? `${y + 1}-01-01` : `${y}-${String(m + 1).padStart(2, '0')}-01`
}

export default function Lancar({ rid, timezone = PADRAO_FUSO, onSalvo, editar, onCancelar, admin = false, comprovante, onAlterado }: {
  rid: string; timezone?: string; onSalvo?: () => void; editar?: Entrada; onCancelar?: () => void
  /** Dona/suporte: só elas criam despesa fixa ("Repetir todo mês"). */
  admin?: boolean
  /** Caminho de um comprovante que já está no bucket (ex.: foto recebida pelo bot); usado quando nenhum arquivo é enviado. */
  comprovante?: string
  /** Avisa quando o formulário tem alterações ainda não salvas (true) ou foi salvo (false). */
  onAlterado?: (sujo: boolean) => void
}) {
  const [folhas, setFolhas] = useState<Folha[]>([])
  const [listaSocios, setListaSocios] = useState<Socio[]>([])
  const [mapaAlias, setMapaAlias] = useState<Map<string, string>>(new Map())
  const [historico, setHistorico] = useState<{ textoNorm: string; accountId: string }[]>([])
  const [falhouCarga, setFalhouCarga] = useState(false)

  const [kind, setKind] = useState<'saida' | 'entrada'>(editar?.kind ?? 'saida')
  const [valor, setValor] = useState(editar ? centavosParaCampo(editar.amount_cents) : '')
  const [descricao, setDescricao] = useState(editar?.description ?? '')
  const [busca, setBusca] = useState('')
  const [escolhida, setEscolhida] = useState<string | null>(editar?.account_id ?? null)
  const [socio, setSocio] = useState(editar?.partner_id ?? '')
  const [data, setData] = useState(() => editar?.competence_on ?? hoje(timezone))
  const [forma, setForma] = useState(editar?.payment_method ?? 'pix')
  const [pago, setPago] = useState(editar ? editar.paid_on !== null : true)
  const [venc, setVenc] = useState(editar?.due_on ?? '')
  const [arquivo, setArquivo] = useState<File | null>(null)
  const [repetir, setRepetir] = useState(false)
  const [erro, setErro] = useState('')
  const [ok, setOk] = useState<null | 'ok' | 'parcial'>(null)
  const [ocupado, setOcupado] = useState(false)
  const arquivoRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    let vivo = true
    void (async () => {
      const [c, s, a, hs] = await Promise.all([carregarContas(rid), carregarSocios(rid), aliasesDe(rid), historicoLancamentos(rid, 500)])
      if (!vivo) return
      if (c.error) setFalhouCarga(true)
      const todas = (c.data as Conta[] | null) ?? []
      const porId = new Map(todas.map((x) => [x.id, x]))
      setFolhas(
        todas
          .filter((x) => x.level === 'folha' && (x.active || x.id === editar?.account_id))
          .map((x) => {
            const pai = x.parent_id ? porId.get(x.parent_id) : undefined
            return {
              id: x.id,
              rotulo: pai && pai.name !== x.name ? `${pai.name} › ${x.name}` : x.name,
              socio: x.partner_kind !== null || pai?.partner_kind != null || pai?.dre_group === 'retirada',
            }
          }),
      )
      setListaSocios(((s.data as Socio[] | null) ?? []).filter((x) => x.active))
      setMapaAlias(new Map(((a.data as Array<{ text_norm: string; account_id: string }> | null) ?? []).map((x) => [x.text_norm, x.account_id])))
      const linhas = (hs.data as Array<{ description: string | null; supplier: string | null; account_id: string }> | null) ?? []
      setHistorico([...linhas].reverse().map((l) => ({ textoNorm: normalizar(`${l.description ?? ''} ${l.supplier ?? ''}`), accountId: l.account_id })))
    })()
    return () => { vivo = false }
  }, [rid, editar?.account_id])

  const sugerida = useMemo(() => {
    const id = descricao.trim() ? sugerirConta(descricao, mapaAlias, historico) : null
    return id && folhas.some((f) => f.id === id) ? id : null
  }, [descricao, mapaAlias, historico, folhas])
  const contaId = escolhida ?? sugerida ?? ''
  const folha = folhas.find((f) => f.id === contaId)
  const visiveis = folhas.filter((f) => !busca.trim() || normalizar(f.rotulo).includes(normalizar(busca)) || f.id === contaId)

  function limpar() {
    setValor(''); setDescricao(''); setBusca(''); setEscolhida(null); setSocio(''); setForma('pix')
    setPago(true); setVenc(''); setArquivo(null); setRepetir(false); setData(hoje(timezone))
    if (arquivoRef.current) arquivoRef.current.value = ''
  }

  // Pago no mesmo dia da competência: mudar a data leva o pagamento junto. Pago em outro dia: fica como estava.
  function pagoEm(): string {
    if (!editar?.paid_on) return data
    return editar.paid_on === editar.competence_on ? data : editar.paid_on
  }

  async function enviar(e: React.FormEvent) {
    e.preventDefault()
    setOk(null)
    const cents = parseBRL(valor)
    if (cents === null || cents <= 0) return setErro('Informe um valor.')
    if (!folha) return setErro('Escolha a conta.')
    if (folha.socio && !socio) return setErro('Escolha o sócio.')
    if (!pago && !venc) return setErro('Informe o vencimento.')
    setErro('')
    setOcupado(true)
    try {
      let recibo: string | null = null
      if (arquivo) {
        const up = await enviarComprovante(rid, arquivo, timezone)
        if (up.error || !up.data) return setErro(mensagemErro(up.error))
        recibo = up.data
      }
      const texto = descricao.trim()
      const r = await salvarLancamento({
        id: editar?.id, restaurant_id: rid, kind, amount_cents: cents, description: texto, account_id: folha.id,
        partner_id: folha.socio ? socio : null, competence_on: data,
        due_on: pago ? (editar?.due_on ?? data) : venc, paid_on: pago ? pagoEm() : null,
        payment_method: forma, receipt_path: recibo ?? editar?.receipt_path ?? comprovante ?? null,
      })
      if (r.error) return setErro(mensagemErro(r.error))
      if (editar) {
        onAlterado?.(false)
        onSalvo?.()
        return
      }
      let parcial = false
      if (kind === 'saida' && repetir && admin) {
        const dia = Number((pago ? data : venc).slice(8, 10))
        const rec = await salvarRecorrencia({
          restaurant_id: rid, description: texto || folha.rotulo, account_id: folha.id,
          partner_id: folha.socio ? socio : null, amount_cents: cents, due_day: Math.min(dia, 28),
          payment_method: forma, starts_on: proximoMes(data),
        })
        parcial = !!rec.error
      }
      const norm = normalizar(texto)
      if (norm && folha.id !== sugerida) await upsertAlias(rid, norm, folha.id)
      limpar()
      setOk(parcial ? 'parcial' : 'ok')
      onSalvo?.()
    } finally {
      setOcupado(false)
    }
  }

  return (
    <form className="lancar" onSubmit={(e) => void enviar(e)} onChange={(e) => { setOk(null); if ((e.target as HTMLElement).id !== 'lc-busca') onAlterado?.(true) }} noValidate>
      {falhouCarga && <p className="erro" role="alert">Não foi possível carregar as contas.</p>}
      <div className="seg" role="group" aria-label="Tipo">
        {(['saida', 'entrada'] as const).map((k) => (
          <button key={k} type="button" className={kind === k ? 'on' : ''} aria-pressed={kind === k}
            onClick={() => { setOk(null); if (k !== kind) onAlterado?.(true); setKind(k); if (k === 'entrada') setRepetir(false) }}>{k === 'saida' ? 'Saída' : 'Entrada'}</button>
        ))}
      </div>
      <label>Valor<input inputMode="decimal" autoComplete="off" placeholder="0,00" value={valor} onChange={(e) => setValor(e.target.value)} /></label>
      <label>Descrição ou fornecedor<input autoComplete="off" value={descricao} onChange={(e) => setDescricao(e.target.value)} /></label>
      <div className="campo">
        <label htmlFor="lc-busca">Buscar conta</label>
        <input id="lc-busca" autoComplete="off" placeholder="Digite para filtrar" value={busca} onChange={(e) => setBusca(e.target.value)} />
        <label htmlFor="lc-conta">Conta</label>
        <select id="lc-conta" value={contaId} onChange={(e) => setEscolhida(e.target.value)}>
          <option value="">Escolha a conta</option>
          {visiveis.map((f) => <option key={f.id} value={f.id}>{f.rotulo}</option>)}
        </select>
        {contaId && contaId === sugerida && escolhida === null && <span className="pill ok">sugerida</span>}
      </div>
      {folha?.socio && (
        <div className="campo">
          <label htmlFor="lc-socio">Sócio</label>
          <select id="lc-socio" value={socio} onChange={(e) => setSocio(e.target.value)}>
            <option value="">Escolha o sócio</option>
            {listaSocios.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
          </select>
        </div>
      )}
      <label>Data<input type="date" value={data} onChange={(e) => setData(e.target.value)} /></label>
      <div className="campo">
        <label htmlFor="lc-forma">Forma</label>
        <select id="lc-forma" value={forma} onChange={(e) => setForma(e.target.value)}>
          {FORMAS.map(([v, t]) => <option key={v} value={v}>{t}</option>)}
        </select>
      </div>
      <div className="radios" role="group" aria-label="Situação">
        <label className="inline"><input type="radio" name="lc-situacao" checked={pago} onChange={() => setPago(true)} />Pago</label>
        <label className="inline"><input type="radio" name="lc-situacao" checked={!pago} onChange={() => setPago(false)} />A pagar</label>
      </div>
      {!pago && <label>Vencimento<input type="date" value={venc} onChange={(e) => setVenc(e.target.value)} /></label>}
      <label>Comprovante (opcional)
        <input ref={arquivoRef} type="file" accept="image/*,application/pdf" onChange={(e) => setArquivo(e.target.files?.[0] ?? null)} />
      </label>
      {kind === 'saida' && !editar && admin && (
        <label className="inline"><input type="checkbox" checked={repetir} onChange={(e) => setRepetir(e.target.checked)} />Repetir todo mês</label>
      )}
      {erro && <p className="erro" role="alert">{erro}</p>}
      {ok === 'ok' && <p className="ok" role="status">Lançado.</p>}
      {ok === 'parcial' && <p className="ok" role="status">Lançado, mas a repetição mensal não foi salva. Tente criá-la em Configurar.</p>}
      <button type="submit" className="btn" disabled={ocupado}>{ocupado ? 'Salvando…' : editar ? 'Salvar' : 'Lançar'}</button>
      {editar && onCancelar && <button type="button" className="btn-line" onClick={onCancelar}>Cancelar</button>}
    </form>
  )
}
