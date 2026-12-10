import { useCallback, useEffect, useRef, useState } from 'react'
import {
  alertasCancelada, cnpjDoRestaurante, dispensarAlerta, enviarXmls, nota as carregarNota, notas as carregarNotas,
  type Nota, type NotaDetalhe, type ResultadoXml, type SituacaoNota, voltarParaConferir,
} from '../../fin/apiNfe'
import { mensagemErro } from '../../fin/api'
import { formatBRL } from '../../fin/money'
import { mesAtual, PADRAO_FUSO } from '../../fin/mes'
import NotasAlertas, { MSG_ERRO_DISPENSAR } from './NotasAlertas'
import ItensNota from '../../components/fin/ItensNota'

export const MSG_SEM_CNPJ = 'Cadastre o CNPJ do restaurante em Configurar.'
const SITUACAO: Record<SituacaoNota, string> = { lancada: 'Lançada', resumo: 'Aguardando XML', cancelada: 'Cancelada', recusada: 'Recusada' }
const STATUS_ENTRADA: Record<string, string> = { a_conferir: 'A conferir', confirmado: 'Confirmado', descartado: 'Descartado' }

const diaMes = (d: string | null) => (d ? `${d.slice(8, 10)}/${d.slice(5, 7)}` : '—')
const dataBr = (d: string | null) => (d ? `${d.slice(8, 10)}/${d.slice(5, 7)}/${d.slice(0, 4)}` : '—')
const dinheiro = (c: number | null) => (c == null ? '—' : formatBRL(Number(c)))
const ultimoDia = (mes: string) => new Date(Date.UTC(Number(mes.slice(0, 4)), Number(mes.slice(5, 7)), 0)).toISOString().slice(0, 10)
const PLURAL: Record<string, string> = { a_conferir: 'a conferir', confirmado: 'confirmados', descartado: 'descartados' }
const MINUSC: Record<string, string> = { a_conferir: 'a conferir', confirmado: 'confirmado', descartado: 'descartado' }
/** Resumo dos lançamentos da nota para a lista: "Descartado", "2 confirmados · 1 a conferir". A cor segue o que pede ação. */
function statusLancamentos(st: string[] | undefined): { texto: string; tom: string } | null {
  if (!st || st.length === 0) return null
  const ordem = ['a_conferir', 'descartado', 'confirmado'].filter((s) => st.includes(s))
  const tom = ordem[0] ?? 'confirmado'
  if (ordem.length === 1) return { texto: st.length === 1 ? (STATUS_ENTRADA[tom] ?? tom) : `${st.length} ${PLURAL[tom]}`, tom }
  const partes = ['confirmado', 'a_conferir', 'descartado'].filter((s) => st.includes(s)).map((s) => {
    const n = st.filter((x) => x === s).length
    return `${n} ${n === 1 ? MINUSC[s] : PLURAL[s]}`
  })
  return { texto: partes.join(' · '), tom }
}
const parcelas = (n: number | undefined) => (!n ? '' : n === 1 ? '1 parcela' : `${n} parcelas`)

function Detalhe({ id, onVoltar, onMudou }: { id: string; onVoltar: () => void; onMudou?: () => void }) {
  const [d, setD] = useState<NotaDetalhe | null | 'erro'>(null)
  const [versao, setVersao] = useState(0)
  const [ocupado, setOcupado] = useState<string | null>(null)
  const [erro, setErro] = useState('')
  useEffect(() => {
    let vivo = true
    void carregarNota(id).then((r) => {
      if (vivo) setD(r.data ?? 'erro')
    })
    return () => { vivo = false }
  }, [id, versao])
  async function voltar(entryId: string) {
    setOcupado(entryId)
    setErro('')
    const r = await voltarParaConferir(entryId)
    setOcupado(null)
    if (r.error) setErro(mensagemErro(r.error))
    else {
      setVersao((v) => v + 1)
      onMudou?.()
    }
  }
  return (
    <div className="nota-detalhe">
      <button type="button" className="btn-line" onClick={onVoltar}>Voltar</button>
      {d === null && <p className="muted">Carregando...</p>}
      {d === 'erro' && <p className="erro" role="alert">Não foi possível carregar a nota.</p>}
      {d && d !== 'erro' && (
        <>
          <h2>{`NF ${d.nota.numero ?? 's/n'} — ${d.nota.emitente_nome ?? 'fornecedor'}`}</h2>
          <p className="muted">{`${dataBr(d.nota.emitida_em)} · ${dinheiro(d.nota.valor_cents)} · ${SITUACAO[d.nota.situacao]}${d.nota.motivo ? ` · ${d.nota.motivo}` : ''}`}</p>
          <section aria-label="Itens">
            <h3>Itens</h3>
            {d.itens.length === 0 ? <p className="muted">Sem itens (a nota ainda é só um resumo).</p> : <ItensNota itens={d.itens} totalNota={d.nota.valor_cents} />}
          </section>
          <section aria-label="Lançamentos">
            <h3>Lançamentos</h3>
            {d.lancamentos.length === 0 ? <p className="muted">Nenhum lançamento ligado a esta nota.</p> : (
              <ul className="cfg-lista">
                {d.lancamentos.map((l) => (
                  <li key={l.parcela}>
                    {l.entry ? (
                      <>
                        <span>{l.entry.description}</span>
                        <span>{formatBRL(l.entry.amount_cents)}</span>
                        <span className="muted">{`${l.entry.due_on ? `vence ${dataBr(l.entry.due_on)} · ` : ''}${STATUS_ENTRADA[l.entry.status] ?? l.entry.status}`}</span>
                        {l.entry.status === 'descartado' && d.nota.situacao !== 'cancelada' && (
                          <button type="button" className="btn-line" disabled={ocupado === l.entry.id} onClick={() => void voltar(l.entry!.id)}>Voltar para conferir</button>
                        )}
                      </>
                    ) : <span className="muted">{`Parcela ${l.parcela} (lançamento removido)`}</span>}
                  </li>
                ))}
              </ul>
            )}
            {erro && <p className="erro" role="alert">{erro}</p>}
          </section>
        </>
      )}
    </div>
  )
}

export default function Notas({ rid, timezone = PADRAO_FUSO, notaInicial, agora = () => new Date(), onMudou }: {
  rid: string; timezone?: string
  /** Avisa o Financeiro que a fila da Conferir mudou (contador da aba). */
  onMudou?: () => void
  /** Nota a abrir direto (rota #/financeiro/notas/<id>). */
  notaInicial?: string
  agora?: () => Date
}) {
  const [cnpj, setCnpj] = useState<string | null | undefined>(undefined)
  const [falhaCnpj, setFalhaCnpj] = useState(false)
  const [tentativa, setTentativa] = useState(0)
  const [mes, setMes] = useState(() => mesAtual(timezone, agora()))
  const [lista, setLista] = useState<Nota[] | null>(null)
  const [falhou, setFalhou] = useState(false)
  const [alertas, setAlertas] = useState<Nota[]>([])
  const [erroAlerta, setErroAlerta] = useState('')
  const [ocupadoAlerta, setOcupadoAlerta] = useState<string | null>(null)
  const [resultados, setResultados] = useState<ResultadoXml[]>([])
  const [erroEnvio, setErroEnvio] = useState('')
  const [enviando, setEnviando] = useState(false)
  const [aberta, setAberta] = useState<string | null>(notaInicial ?? null)
  const entrada = useRef<HTMLInputElement>(null)
  const [versao, setVersao] = useState(0)
  const recarregar = useCallback(() => setVersao((v) => v + 1), [])

  useEffect(() => {
    let vivo = true
    void cnpjDoRestaurante(rid).then((r) => {
      if (!vivo) return
      setFalhaCnpj(!!r.error)
      setCnpj((r.data?.cnpj ?? '').replace(/\D/g, '') || null)
    })
    return () => { vivo = false }
  }, [rid, tentativa])

  useEffect(() => {
    if (!cnpj) return
    let vivo = true
    void (async () => {
      const [n, a] = await Promise.all([carregarNotas(rid, mes, ultimoDia(mes)), alertasCancelada(rid)])
      if (!vivo) return
      setFalhou(!!n.error)
      setLista(n.data ?? [])
      setAlertas(a.data ?? [])
    })()
    return () => { vivo = false }
  }, [rid, mes, cnpj, versao])

  async function enviar(files: FileList | null) {
    const arquivos = Array.from(files ?? [])
    if (arquivos.length === 0) return
    setEnviando(true)
    setErroEnvio('')
    setResultados([])
    const r = await enviarXmls(rid, arquivos)
    setEnviando(false)
    if (r.error) return setErroEnvio(r.error.message ?? '')
    setResultados(r.data ?? [])
    recarregar()
  }

  async function dispensar(id: string) {
    setOcupadoAlerta(id)
    setErroAlerta('')
    const r = await dispensarAlerta(id)
    setOcupadoAlerta(null)
    if (r.error) return setErroAlerta(MSG_ERRO_DISPENSAR)
    recarregar()
  }

  if (cnpj === undefined) return <p className="muted">Carregando...</p>
  if (falhaCnpj) {
    return (
      <>
        <p className="erro" role="alert">Não foi possível carregar.</p>
        <button type="button" className="btn-line" onClick={() => { setCnpj(undefined); setTentativa((n) => n + 1) }}>Tentar de novo</button>
      </>
    )
  }
  if (!cnpj) return <p className="muted">{MSG_SEM_CNPJ}</p>
  if (aberta) return <Detalhe id={aberta} onVoltar={() => { window.location.hash = '#/financeiro/notas'; setAberta(null); recarregar() }} onMudou={onMudou} />

  return (
    <div className="notas">
      <NotasAlertas alertas={alertas} onDispensar={(id) => void dispensar(id)} ocupado={ocupadoAlerta} erro={erroAlerta} />
      <div className="livro-filtros">
        <label>Mês<input type="month" value={mes.slice(0, 7)} onChange={(e) => e.target.value && setMes(`${e.target.value}-01`)} /></label>
        <button type="button" className="btn" disabled={enviando} onClick={() => entrada.current?.click()}>{enviando ? 'Enviando...' : 'Enviar XML'}</button>
        <input ref={entrada} type="file" accept=".xml" multiple hidden aria-label="Enviar XML"
          onChange={(e) => { const f = e.target.files; void enviar(f); e.target.value = '' }} />
      </div>
      {erroEnvio && <p className="erro" role="alert">{erroEnvio}</p>}
      {resultados.length > 0 && (
        <ul className="cfg-lista" aria-label="Resultado do envio">
          {resultados.map((r, i) => <li key={`${r.nome}-${i}`}>{`${r.nome}: ${r.texto}`}</li>)}
        </ul>
      )}
      {falhou && <p className="erro" role="alert">Não foi possível carregar as notas.</p>}
      {lista && !falhou && lista.length === 0 && <p className="muted">Nenhuma nota neste mês.</p>}
      <ul className="notas-lista">
        {(lista ?? []).map((n) => (
          <li key={n.id}>
            <button type="button" className="nota-linha" onClick={() => setAberta(n.id)}>
              <span>{diaMes(n.emitida_em)}</span>
              <span>{n.emitente_nome ?? 'Fornecedor'}</span>
              <span>{`NF ${n.numero ?? 's/n'}`}</span>
              <span>{dinheiro(n.valor_cents)}</span>
              <span className="muted">{parcelas(n.parcelas)}</span>
              <span className="muted">{SITUACAO[n.situacao]}{n.motivo ? ` — ${n.motivo}` : ''}</span>
              {(() => {
                const s = statusLancamentos(n.statusLancamentos)
                return s && <span className={`pill status-lanc ${s.tom}`}>{s.texto}</span>
              })()}
            </button>
          </li>
        ))}
      </ul>
    </div>
  )
}
