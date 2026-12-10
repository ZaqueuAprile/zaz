import { useCallback, useEffect, useMemo, useState } from 'react'
import { mensagemErro, salvarVendaDia, vendasDias, type LinhaVenda } from '../../fin/api'
import { formatBRL, parseBRL } from '../../fin/money'
import { hojeNoFuso, PADRAO_FUSO } from '../../fin/mes'
import ImportarSaipos from '../../components/fin/ImportarSaipos'

const FORMAS = [
  ['dinheiro', 'Dinheiro'], ['pix', 'Pix'], ['debito', 'Débito'], ['credito', 'Crédito'],
  ['externa', 'Vendas externas'], ['fiado', 'Fiado'],
] as const
const ORIGENS = [
  ['salao', 'Salão'], ['delivery', 'Delivery'], ['eventos', 'Eventos'],
  ['dark_kitchen', 'Dark kitchen'], ['lojinha', 'Lojinha'], ['couvert', 'Couvert'],
] as const

const MSG_NAO_SALVOU = 'Não salvou. Tente de novo.'
const MSG_APAGAR = 'Apagar as vendas deste dia?'
// Linhas importadas sem a forma de pagamento: só leitura aqui, e salvar o dia não as apaga.
const NAO_INFORMADO = 'nao_informado'

interface VendaLinha { day: string; payment_method: string; channel: string; cents: number | string; orders: number | null }

function ontem(timezone: string): string {
  const [y, m, d] = hojeNoFuso(timezone).split('-').map(Number)
  return new Date(Date.UTC(y, m - 1, d - 1)).toISOString().slice(0, 10)
}

function ultimoDia(mes: string): string {
  return new Date(Date.UTC(Number(mes.slice(0, 4)), Number(mes.slice(5, 7)), 0)).toISOString().slice(0, 10)
}

const campo = (c: number) => `${Math.floor(c / 100)},${String(c % 100).padStart(2, '0')}`

/**
 * Reparte as formas entre as origens preenchendo as origens na ordem: cada origem consome as formas
 * na ordem até completar o seu total. Os totais por forma e por origem ficam exatos.
 * Pré-condição: a soma das formas é igual à soma das origens.
 */
function repartir(formas: [string, number][], origens: [string, number][]): { payment_method: string; channel: string; amount_cents: number }[] {
  const resto = formas.map(([f, c]) => ({ f, c }))
  const saida: { payment_method: string; channel: string; amount_cents: number }[] = []
  let i = 0
  for (const [canal, total] of origens) {
    let falta = total
    while (falta > 0 && i < resto.length) {
      const tira = Math.min(falta, resto[i].c)
      if (tira > 0) saida.push({ payment_method: resto[i].f, channel: canal, amount_cents: tira })
      resto[i].c -= tira
      falta -= tira
      if (resto[i].c === 0) i++
    }
  }
  return saida
}

export default function Vendas({ rid, timezone = PADRAO_FUSO, admin = false, nomeRestaurante = '' }: {
  rid: string; timezone?: string; admin?: boolean; nomeRestaurante?: string
}) {
  const [dia, setDia] = useState(() => ontem(timezone))
  const [formas, setFormas] = useState<Record<string, string>>({})
  const [origens, setOrigens] = useState<Record<string, string>>({})
  const [pedidos, setPedidos] = useState('')
  const [erro, setErro] = useState('')
  const [salvando, setSalvando] = useState(false)
  const [ok, setOk] = useState(false)
  const [versao, setVersao] = useState(0)
  const [linhas, setLinhas] = useState<VendaLinha[]>([])
  const [falhouLista, setFalhouLista] = useState(false)
  const [confirmaApagar, setConfirmaApagar] = useState(false)
  const mes = `${dia.slice(0, 7)}-01`

  useEffect(() => {
    let vivo = true
    void vendasDias(rid, mes, ultimoDia(mes)).then((r) => {
      if (!vivo) return
      setFalhouLista(!!r.error)
      // Linhas de 0 centavos de fin_sales_days só trazem os pedidos do Saipos: não são vendas do dia.
      setLinhas(((r.data as VendaLinha[] | null) ?? []).filter((l) => Number(l.cents) !== 0))
    })
    return () => { vivo = false }
  }, [rid, mes, versao])

  const dias = useMemo(() => {
    const m = new Map<string, { total: number; fiado: number }>()
    for (const l of linhas) {
      const x = m.get(l.day) ?? { total: 0, fiado: 0 }
      x.total += Number(l.cents)
      if (l.payment_method === 'fiado') x.fiado += Number(l.cents)
      m.set(l.day, x)
    }
    return [...m].sort((a, b) => a[0].localeCompare(b[0]))
  }, [linhas])

  const doDia = useMemo(() => linhas.filter((l) => l.day === dia), [linhas, dia])
  const naoInformado = doDia.filter((l) => l.payment_method === NAO_INFORMADO).reduce((s, l) => s + Number(l.cents), 0)
  const temDigitadas = doDia.some((l) => l.payment_method !== NAO_INFORMADO)

  const editar = useCallback((d: string) => {
    const f: Record<string, string> = {}
    const o: Record<string, string> = {}
    const porOrigem: Record<string, number> = {}
    let ped = 0
    for (const l of linhas.filter((x) => x.day === d && x.payment_method !== NAO_INFORMADO)) {
      f[l.payment_method] = campo(Number(f[l.payment_method] ? parseBRL(f[l.payment_method]) ?? 0 : 0) + Number(l.cents))
      porOrigem[l.channel] = (porOrigem[l.channel] ?? 0) + Number(l.cents)
      ped += l.orders ?? 0
    }
    const dividido = Object.keys(porOrigem).some((c) => c !== 'salao')
    if (dividido) for (const [c, v] of Object.entries(porOrigem)) o[c] = campo(v)
    setDia(d); setFormas(f); setOrigens(o); setPedidos(ped ? String(ped) : ''); setErro(''); setOk(false); setConfirmaApagar(false)
  }, [linhas])

  function lerValores(lista: readonly (readonly [string, string])[], dados: Record<string, string>): [string, number][] | null {
    const out: [string, number][] = []
    for (const [k] of lista) {
      const t = (dados[k] ?? '').trim()
      if (!t) continue
      const c = parseBRL(t)
      if (c === null || c < 0) return null
      if (c > 0) out.push([k, c])
    }
    return out
  }

  async function salvar(apagarConfirmado = false) {
    setOk(false)
    setConfirmaApagar(false)
    if (!dia) return setErro('Escolha o dia.')
    const f = lerValores(FORMAS, formas)
    const o = lerValores(ORIGENS, origens)
    if (!f || !o) return setErro('Confira os valores: use números, como 1.234,56.')
    const ped = pedidos.trim() ? Number(pedidos.trim()) : null
    if (ped !== null && (!Number.isInteger(ped) || ped < 0)) return setErro('Pedidos/pessoas deve ser um número inteiro.')
    const somaF = f.reduce((s, [, c]) => s + c, 0)
    const somaO = o.reduce((s, [, c]) => s + c, 0)
    const dividiu = Object.values(origens).some((v) => v.trim() !== '')
    if (dividiu && somaO !== somaF) {
      return setErro(`A soma por origem (${formatBRL(somaO)}) precisa ser igual à soma das formas (${formatBRL(somaF)}).`)
    }
    const base = dividiu ? repartir(f, o) : f.map(([m, c]) => ({ payment_method: m, channel: 'salao', amount_cents: c }))
    // Os pedidos vão numa linha só: a primeira do salão, ou a primeira se não houver salão.
    const comPedidos = Math.max(0, base.findIndex((l) => l.channel === 'salao'))
    const novas: LinhaVenda[] = base.map((l, i) => ({ ...l, orders: i === comPedidos ? ped : null }))
    setErro('')
    if (!novas.length && temDigitadas && !apagarConfirmado) return setConfirmaApagar(true)
    setSalvando(true)
    try {
      const r = await salvarVendaDia(rid, dia, novas)
      if (r.error) setErro(r.error.code === 'FIN01' ? mensagemErro(r.error) : MSG_NAO_SALVOU)
      else {
        setOk(true)
        setVersao((v) => v + 1)
      }
    } finally {
      setSalvando(false)
    }
  }

  return (
    <div className="vendas">
      {admin && <ImportarSaipos rid={rid} nomeRestaurante={nomeRestaurante} onImportado={() => setVersao((v) => v + 1)} />}
      <form className="vendas-form" onSubmit={(e) => { e.preventDefault(); void salvar() }}>
        <label>Dia<input type="date" value={dia} onChange={(e) => { setDia(e.target.value); setOk(false); setConfirmaApagar(false) }} /></label>
        <fieldset>
          <legend>Vendas por forma de pagamento</legend>
          <div className="vendas-grade">
            {FORMAS.map(([k, t]) => (
              <label key={k}>{t}
                <input inputMode="decimal" placeholder="R$ 0,00" value={formas[k] ?? ''} onChange={(e) => setFormas({ ...formas, [k]: e.target.value })} />
              </label>
            ))}
          </div>
          {naoInformado !== 0 && (
            <p className="muted"><span>Não informado</span>: {formatBRL(naoInformado)} (veio da planilha, sem a forma; fica como está)</p>
          )}
        </fieldset>
        <label>Pedidos/pessoas (opcional)
          <input inputMode="numeric" value={pedidos} onChange={(e) => setPedidos(e.target.value)} />
        </label>
        <fieldset>
          <legend>Dividir por origem (opcional)</legend>
          <p className="muted">Se não preencher, tudo conta como salão. Se preencher, a soma precisa bater com as formas.</p>
          <div className="vendas-grade">
            {ORIGENS.map(([k, t]) => (
              <label key={k}>{t}
                <input inputMode="decimal" placeholder="R$ 0,00" value={origens[k] ?? ''} onChange={(e) => setOrigens({ ...origens, [k]: e.target.value })} />
              </label>
            ))}
          </div>
        </fieldset>
        {erro && <p className="erro" role="alert">{erro}</p>}
        {ok && <p className="ok" role="status">Vendas salvas.</p>}
        {confirmaApagar && (
          <div className="confirma" role="alertdialog" aria-label="Confirmar exclusão">
            <p>{MSG_APAGAR}</p>
            <div className="acoes">
              <button type="button" className="btn perigo" disabled={salvando} onClick={() => void salvar(true)}>Sim, apagar</button>
              <button type="button" className="btn-line" onClick={() => setConfirmaApagar(false)}>Cancelar</button>
            </div>
          </div>
        )}
        <div className="acoes">
          <button type="submit" className="btn" disabled={salvando}>Salvar vendas</button>
        </div>
      </form>

      <section className="bloco">
      <h2>Dias do mês</h2>
      {falhouLista && <p className="erro" role="alert">Não foi possível carregar as vendas do mês.</p>}
      {!falhouLista && dias.length === 0 && <p className="muted">Nenhuma venda lançada neste mês.</p>}
      {dias.length > 0 && (
        <div className="tabela-rolagem">
          <table className="livro-tabela">
            <thead><tr><th>Dia</th><th className="num">Total</th><th className="num">Fiado</th><th /></tr></thead>
            <tbody>
              {dias.map(([d, x]) => (
                <tr key={d}>
                  <td>{`${d.slice(8, 10)}/${d.slice(5, 7)}`}</td>
                  <td className="num">{formatBRL(x.total)}</td>
                  <td className="num">{x.fiado ? formatBRL(x.fiado) : '—'}</td>
                  <td><button type="button" className="btn-line" onClick={() => editar(d)}>Editar</button></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      </section>
    </div>
  )
}
