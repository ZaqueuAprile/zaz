import { useCallback, useEffect, useMemo, useState } from 'react'
import {
  aprovarLancamento, descartarLancamento, dispensarMensagem, filaConferir, lancamentosPorId, mensagemErro, mensagensBot, mensagensDosLancamentos,
  urlComprovante, type Entrada, type MensagemBot,
} from '../../fin/api'
import { alertasCancelada, dispensarAlerta, itensDasNotas, notasDosLancamentos, type ItemNota, type LigacaoNota, type Nota } from '../../fin/apiNfe'
import ItensNota from '../../components/fin/ItensNota'
import { formatBRL } from '../../fin/money'
import { PADRAO_FUSO } from '../../fin/mes'
import Lancar from './Lancar'
import NotasAlertas, { MSG_ERRO_DISPENSAR } from './NotasAlertas'

const DIA_MS = 86_400_000
const DEZ_MIN_MS = 10 * 60_000
const MSG_TRAVADA = 'Não terminou de processar.'

/** "dd/mm hh:mm" no fuso do restaurante. */
function quando(iso: string, timezone: string): string {
  const f = (tz: string) => new Intl.DateTimeFormat('pt-BR', { timeZone: tz, day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(new Date(iso))
  try {
    return f(timezone).replace(', ', ' ')
  } catch {
    return f(PADRAO_FUSO).replace(', ', ' ')
  }
}
const diaMes = (d: string) => `${d.slice(8, 10)}/${d.slice(5, 7)}`

/** Miniatura do comprovante (abre grande em nova aba); PDF vira link. */
function Miniatura({ path }: { path: string }) {
  const [url, setUrl] = useState<string | null>(null)
  const pdf = /\.pdf$/i.test(path)
  useEffect(() => {
    let vivo = true
    void urlComprovante(path).then((r) => {
      if (vivo) setUrl(r.data?.signedUrl ?? null)
    })
    return () => { vivo = false }
  }, [path])
  if (!url) return <p className="muted">Carregando comprovante...</p>
  return pdf
    ? <a href={url} target="_blank" rel="noopener noreferrer">Abrir PDF</a>
    : <a href={url} target="_blank" rel="noopener noreferrer"><img className="conferir-foto" src={url} alt="Comprovante" /></a>
}

export default function Conferir({ rid, timezone = PADRAO_FUSO, userId, onMudou, agora = () => new Date() }: {
  rid: string; timezone?: string; userId?: string
  /** Chamado depois de aprovar ou descartar (para atualizar o contador da aba). */
  onMudou?: () => void
  agora?: () => Date
}) {
  const [fila, setFila] = useState<Entrada[]>([])
  const [mensagens, setMensagens] = useState<MensagemBot[]>([])
  const [daFila, setDaFila] = useState<MensagemBot[]>([])
  const [originais, setOriginais] = useState<Map<string, Entrada>>(new Map())
  const [originaisFalhou, setOriginaisFalhou] = useState(false)
  const [sujos, setSujos] = useState<Set<string>>(new Set())
  const [carregando, setCarregando] = useState(true)
  const [falhou, setFalhou] = useState(false)
  const [ocupado, setOcupado] = useState<string | null>(null)
  const [erros, setErros] = useState<Record<string, string>>({})
  const [lancando, setLancando] = useState<string | null>(null)
  const [ligacoes, setLigacoes] = useState<Map<string, LigacaoNota>>(new Map())
  const [itensNota, setItensNota] = useState<Map<string, ItemNota[]> | 'erro'>(new Map())
  const [alertas, setAlertas] = useState<Nota[]>([])
  const [erroAlerta, setErroAlerta] = useState('')
  const [versao, setVersao] = useState(0)
  const recarregar = useCallback(() => setVersao((v) => v + 1), [])

  useEffect(() => {
    let vivo = true
    void (async () => {
      const desde = new Date(agora().getTime() - 30 * DIA_MS).toISOString()
      const [f, m] = await Promise.all([filaConferir(rid), mensagensBot(rid, desde)])
      const msgs = m.data ?? []
      const idsFila = (f.data ?? []).map((e) => e.id)
      const md = idsFila.length ? await mensagensDosLancamentos(rid, idsFila) : null
      // Notas da SEFAZ: falha aqui não derruba a fila (só some o link, o aviso de repetido e o alerta).
      const idsSefaz = (f.data ?? []).filter((e) => e.origin === 'sefaz').map((e) => e.id)
      const [lig, al] = await Promise.all([idsSefaz.length ? notasDosLancamentos(idsSefaz) : null, alertasCancelada(rid)])
      const repetidos = [...(md?.data ?? []), ...(lig?.data ?? [])].map((x) => x.duplicate_of).filter((x): x is string => !!x)
      const ids = [...new Set(repetidos)]
      const nfeIds = [...new Set((lig?.data ?? []).map((l) => l.nfe_id))]
      const [o, it] = await Promise.all([ids.length ? lancamentosPorId(ids) : null, nfeIds.length ? itensDasNotas(nfeIds) : null])
      if (!vivo) return
      setItensNota(it?.error ? 'erro' : (it?.data ?? new Map()))
      setLigacoes(new Map((lig?.data ?? []).map((l) => [l.entry_id, l])))
      setAlertas(al.data ?? [])
      setDaFila(md?.data ?? [])
      setOriginaisFalhou(!!o?.error)
      const vivos = new Set(idsFila)
      setSujos((x) => new Set([...x].filter((id) => vivos.has(id))))
      setFalhou(!!f.error || !!m.error || !!md?.error)
      setFila(f.data ?? [])
      setMensagens(msgs)
      setOriginais(new Map((o?.data ?? []).map((e) => [e.id, e])))
      setCarregando(false)
    })()
    return () => { vivo = false }
    // agora é só relógio injetável para teste
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rid, versao])

  const porEntrada = useMemo(() => {
    // daFila vem do mais novo para o mais antigo: vale a primeira de cada lançamento.
    const m = new Map<string, MensagemBot>()
    for (const x of daFila) if (x.entry_id && !m.has(x.entry_id)) m.set(x.entry_id, x)
    return m
  }, [daFila])
  const naoLancados = useMemo(() => {
    const limite = agora().getTime() - DEZ_MIN_MS
    return mensagens
      .filter((m) => m.status === 'erro' || (m.status === 'recebida' && new Date(m.created_at).getTime() < limite))
      .sort((a, b) => b.created_at.localeCompare(a.created_at))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mensagens])

  async function executar(id: string, f: () => Promise<{ error: { code?: string; message?: string } | null }>, mudaFila: boolean) {
    setOcupado(id)
    setErros((x) => ({ ...x, [id]: '' }))
    try {
      const r = await f()
      if (r.error) setErros((x) => ({ ...x, [id]: mensagemErro(r.error) }))
      else {
        recarregar()
        if (mudaFila) onMudou?.()
      }
    } finally {
      setOcupado(null)
    }
  }

  async function dispensarNota(id: string) {
    setErroAlerta('')
    const r = await dispensarAlerta(id)
    if (r.error) return setErroAlerta(MSG_ERRO_DISPENSAR)
    recarregar()
  }

  if (carregando) return <p className="muted">Carregando...</p>
  return (
    <div className="conferir">
      <NotasAlertas alertas={alertas} onDispensar={(id) => void dispensarNota(id)} erro={erroAlerta} />
      {falhou && <p className="erro" role="alert">Não foi possível carregar a fila.</p>}
      {!falhou && fila.length === 0 && <p className="muted">Nada para conferir.</p>}
      {fila.map((e) => {
        const msg = porEntrada.get(e.id)
        // Repetido: do bot pela mensagem; da SEFAZ pela ligação com a nota.
        const repetidoDe = msg?.duplicate_of ?? (e.origin === 'sefaz' ? ligacoes.get(e.id)?.duplicate_of : null) ?? null
        const orig = repetidoDe ? originais.get(repetidoDe) : undefined
        return (
          <article key={e.id} className="conferir-item" aria-label={e.description || 'Lançamento'}>
            {e.origin === 'sefaz' ? (() => {
              const l = ligacoes.get(e.id)
              if (!l) return <p className="muted">Nota fiscal da SEFAZ</p>
              const itens = itensNota === 'erro' ? null : itensNota.get(l.nfe_id)
              return (
                <>
                  <p>{`Nota ${l.numero ?? 's/n'} de ${l.emitente_nome ?? e.supplier ?? 'fornecedor'}`}{l.valor_cents != null && ` · total ${formatBRL(Number(l.valor_cents))}`} <a href={`#/financeiro/notas/${l.nfe_id}`}>Ver nota</a></p>
                  {itensNota === 'erro' ? <p className="muted">Não foi possível carregar os itens da nota.</p>
                    : itens && itens.length > 0 ? <section aria-label="Itens da nota"><ItensNota itens={itens} totalNota={l.valor_cents} /></section>
                    : <p className="muted">Nota sem itens (só o resumo da SEFAZ).</p>}
                </>
              )
            })() : e.receipt_path && <Miniatura path={e.receipt_path} />}
            {msg && <p className="muted">Enviado por {msg.sender_name || msg.sender_phone} em {quando(msg.created_at, timezone)}</p>}
            {repetidoDe && !orig && originaisFalhou && <p className="muted">Não foi possível checar repetidos.</p>}
            {orig && <p className="aviso" role="status">Parece repetido de {orig.description} ({formatBRL(orig.amount_cents)}, {diaMes(orig.competence_on)})</p>}
            <Lancar rid={rid} timezone={timezone} editar={e} onSalvo={recarregar}
              onAlterado={(sujo) => setSujos((x) => { const n = new Set(x); if (sujo) n.add(e.id); else n.delete(e.id); return n })} />
            {erros[e.id] && <p className="erro" role="alert">{erros[e.id]}</p>}
            <div className="acoes">
              {userId && <>
                <button type="button" className="btn" disabled={ocupado === e.id || !e.account_id || sujos.has(e.id)} onClick={() => void executar(e.id, () => aprovarLancamento(e.id, userId), true)}>Aprovar</button>
                {sujos.has(e.id) ? <span className="muted">Salve antes de aprovar</span> : !e.account_id && <span className="muted">Escolha a conta</span>}
              </>}
              <button type="button" className="btn-line perigo-txt" disabled={ocupado === e.id} onClick={() => void executar(e.id, () => descartarLancamento(e.id), true)}>Descartar</button>
            </div>
          </article>
        )
      })}
      {naoLancados.length > 0 && (
        <>
          <h2>Não lançados</h2>
          {naoLancados.map((m) => (
            <article key={m.id} className="conferir-item" aria-label={`Não lançado de ${m.sender_name || m.sender_phone}`}>
              {m.media_path && <Miniatura path={m.media_path} />}
              <p className="muted">Enviado por {m.sender_name || m.sender_phone} em {quando(m.created_at, timezone)}</p>
              {m.text && <p>{m.text}</p>}
              <p className="erro">{m.status === 'erro' ? m.error || 'Não foi possível ler.' : MSG_TRAVADA}</p>
              {erros[m.id] && <p className="erro" role="alert">{erros[m.id]}</p>}
              {lancando === m.id ? (
                <Lancar rid={rid} timezone={timezone} comprovante={m.media_path ?? undefined} onCancelar={() => setLancando(null)}
                  onSalvo={() => { setLancando(null); void executar(m.id, () => dispensarMensagem(m.id), false) }} />
              ) : (
                <div className="acoes">
                  <button type="button" className="btn-line" disabled={ocupado === m.id} onClick={() => setLancando(m.id)}>Lançar à mão</button>
                  <button type="button" className="btn-line" disabled={ocupado === m.id} onClick={() => void executar(m.id, () => dispensarMensagem(m.id), false)}>Dispensar</button>
                </div>
              )}
            </article>
          ))}
        </>
      )}
    </div>
  )
}
