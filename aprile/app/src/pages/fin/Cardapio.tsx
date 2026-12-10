import { useEffect, useMemo, useRef, useState } from 'react'
import { cardapio as carregarCardapio, mensagemErro, novoPrato, salvarPreco, vendasCardapio } from '../../fin/api'
import EditorReceita from '../../components/fin/EditorReceita'
import {
  custos as carregarCustos, insumos as carregarInsumos, linhas as carregarLinhas, mensagemFicha, preparos as carregarPreparos, salvarLinhas,
  type CustoFicha, type Insumo, type LinhaReceita, type Preparo,
} from '../../fin/apiFicha'
import { matriz, precoVigente, type Classe } from '../../fin/cardapio'
import { hojeNoFuso, PADRAO_FUSO } from '../../fin/mes'
import { formatBRL, formatPct, parseBRL } from '../../fin/money'
import { sugerirRevenda } from '../../fin/unidades'

interface Preco { since: string; price_cents: number; cost_cents: number | null }
interface Item { id: string; name: string; category: string; active?: boolean; menu_item_prices: Preco[] | null }
interface Venda { item_id: string; period_start: string; period_end: string; quantity: number }
interface Carga { chave: string; falhou: boolean; itens: Item[]; vendas: Venda[] }

const CLASSES: { id: Exclude<Classe, 'sem_custo'>; nome: string }[] = [
  { id: 'estrela', nome: 'Estrela' },
  { id: 'burro_de_carga', nome: 'Burro de carga' },
  { id: 'quebra_cabeca', nome: 'Quebra-cabeça' },
  { id: 'cao', nome: 'Cão' },
]
const NOME_CLASSE: Record<Classe, string> = {
  estrela: 'Estrela', burro_de_carga: 'Burro de carga', quebra_cabeca: 'Quebra-cabeça', cao: 'Cão', sem_custo: 'Sem custo',
}
interface Ficha { chave: string; falhou: boolean; custos: CustoFicha[]; insumos: Insumo[]; preparos: Preparo[] }

const pctFicha = (ficha: number, registrado: number) => {
  const p = Math.round(((ficha - registrado) / registrado) * 100)
  return `${p > 0 ? '+' : ''}${p}%`
}
const AVISO_SEM_VENDAS = 'Ainda não há vendas de produtos. Importe "Itens vendidos" em Vendas → Importar do Saipos.'
const periodoRotulo = (p: string) => {
  const [a, b] = p.split('|')
  const f = (d: string) => `${d.slice(8, 10)}/${d.slice(5, 7)}/${d.slice(0, 4)}`
  return `${f(a)} a ${f(b)}`
}

export default function Cardapio({ rid, timezone = PADRAO_FUSO, admin }: { rid: string; timezone?: string; admin: boolean }) {
  const [carga, setCarga] = useState<Carga | null>(null)
  const [recarga, setRecarga] = useState(0)
  const [periodo, setPeriodo] = useState<string | null>(null)
  const [categoria, setCategoria] = useState('')
  const [edicao, setEdicao] = useState<{ id: string; preco: string; custo: string } | null>(null)
  const [erro, setErro] = useState<string | null>(null)
  const [fichas, setFichas] = useState<Ficha | null>(null)
  const [salvandoFicha, setSalvandoFicha] = useState(false)
  const [novo, setNovo] = useState<{ nome: string; categoria: string; preco: string } | null>(null)
  const editorRef = useRef<HTMLElement | null>(null)
  const [aberta, setAberta] = useState<{ id: string; linhas: LinhaReceita[] } | null>(null)
  const hoje = hojeNoFuso(timezone)
  const chave = `${rid}|${recarga}`

  useEffect(() => {
    let vivo = true
    void (async () => {
      const [c, v] = await Promise.all([carregarCardapio(rid), vendasCardapio(rid)])
      if (!vivo) return
      setCarga({
        chave, falhou: !!c.error || !!v.error,
        itens: (c.data as Item[] | null) ?? [], vendas: ((v.data as Venda[] | null) ?? []).map((x) => ({ ...x, quantity: Number(x.quantity) })),
      })
    })()
    return () => { vivo = false }
  }, [rid, chave])

  // A ficha é só da dona/suporte; se falhar, a tabela do Cardápio segue funcionando.
  useEffect(() => {
    if (!admin) return
    let vivo = true
    void (async () => {
      try {
        const [c, i, p] = await Promise.all([carregarCustos(rid), carregarInsumos(rid), carregarPreparos(rid)])
        if (!vivo) return
        setFichas({ chave, falhou: !!c.error || !!i.error || !!p.error, custos: c.data ?? [], insumos: i.data ?? [], preparos: p.data ?? [] })
      } catch {
        if (vivo) setFichas({ chave, falhou: true, custos: [], insumos: [], preparos: [] })
      }
    })()
    return () => { vivo = false }
  }, [rid, chave, admin])
  // Durante uma recarga mantém os dados anteriores (do mesmo restaurante), para não desmontar o editor aberto.
  const ficha = admin && fichas?.chave.startsWith(`${rid}|`) ? fichas : null
  const custoPrato = useMemo(() => new Map((ficha?.custos ?? []).filter((c) => c.tipo === 'prato').map((c) => [c.id, c])), [ficha])

  const pronto = carga?.chave === chave ? carga : null

  const periodos = useMemo(() => {
    const set = new Set((pronto?.vendas ?? []).map((v) => `${v.period_start}|${v.period_end}`))
    return [...set].sort((a, b) => (a.split('|')[1] < b.split('|')[1] ? 1 : a.split('|')[1] > b.split('|')[1] ? -1 : a < b ? 1 : -1))
  }, [pronto])
  const atual = periodo && periodos.includes(periodo) ? periodo : (periodos[0] ?? null)

  const linhas = useMemo(() => {
    if (!pronto || pronto.falhou || !atual) return []
    const [ini, fim] = atual.split('|')
    const qtd = new Map<string, number>()
    for (const v of pronto.vendas) if (v.period_start === ini && v.period_end === fim) qtd.set(v.item_id, (qtd.get(v.item_id) ?? 0) + v.quantity)
    const base = pronto.itens.filter((i) => qtd.has(i.id)).map((i) => {
      // O período usa o preço que valia no fim dele; um preço mais novo (ex.: editado hoje) aparece à parte.
      const p = precoVigente(i.menu_item_prices ?? [], fim)
      const n = precoVigente(i.menu_item_prices ?? [], hoje)
      const novo = n && n.since > fim ? { since: n.since, price: Number(n.price_cents), cost: n.cost_cents == null ? null : Number(n.cost_cents) } : null
      return { item: i, price: Number(p?.price_cents ?? 0), cost: p?.cost_cents == null ? null : Number(p.cost_cents), quantity: qtd.get(i.id) ?? 0, novo }
    })
    const m = matriz(base.map((b) => ({ id: b.item.id, category: b.item.category, price: b.price, cost: b.cost, quantity: b.quantity })))
    return base.map((b, k) => ({ ...b, ...m[k] }))
  }, [pronto, atual, hoje])

  const categorias = useMemo(() => [...new Set(linhas.map((l) => l.item.category))].sort(), [linhas])
  const visiveis = linhas.filter((l) => !categoria || l.item.category === categoria)

  async function salvar() {
    if (!edicao) return
    const preco = parseBRL(edicao.preco)
    const custo = edicao.custo.trim() === '' ? null : parseBRL(edicao.custo)
    if (preco === null || preco < 0 || (edicao.custo.trim() !== '' && (custo === null || custo < 0))) return setErro('Informe valores válidos.')
    setErro(null)
    const r = await salvarPreco(edicao.id, hoje, preco, custo)
    if (r.error) return setErro(mensagemErro(r.error))
    setEdicao(null)
    setRecarga((n) => n + 1)
  }

  async function abrirFicha(id: string) {
    setErro(null)
    const r = await carregarLinhas(rid, { menuItemId: id })
    if (r.error) return setErro(mensagemFicha(r.error))
    setAberta({ id, linhas: r.data ?? [] })
  }

  useEffect(() => {
    const el = editorRef.current
    if (aberta && el && typeof el.scrollIntoView === 'function') el.scrollIntoView({ behavior: 'smooth', block: 'start' })
  }, [aberta?.id])

  async function gravarFicha(id: string, novas: LinhaReceita[]) {
    const r = await salvarLinhas(rid, { menuItemId: id }, novas)
    if (r.error) return setErro(mensagemFicha(r.error))
    setErro(null)
    setAberta(null)
    setRecarga((n) => n + 1)
  }

  async function atualizarCusto(id: string, precoCents: number, custoCents: number) {
    if (salvandoFicha) return
    setErro(null)
    setSalvandoFicha(true)
    try {
      const r = await salvarPreco(id, hoje, precoCents, custoCents)
      if (r.error) return setErro(mensagemErro(r.error))
      setRecarga((n) => n + 1)
    } finally { setSalvandoFicha(false) }
  }

  type Revenda = NonNullable<ReturnType<typeof sugerirRevenda>>
  const linhaRevenda = (r: Revenda): LinhaReceita[] => [{ insumoId: r.insumoId, quantidade: r.quantidade, fatorCorrecao: 1, ordem: 0 }]
  const textoRevenda = (r: Revenda) => `Revenda: ${r.quantidade} ${r.unidadeBase} de ${r.insumoNome}`

  /** Grava a ficha de revenda (1 garrafa do insumo) de cada prato; uma falha não impede as demais. */
  async function gravarRevendas(lista: [string, Revenda][]) {
    if (salvandoFicha || lista.length === 0) return
    setErro(null)
    setSalvandoFicha(true)
    let falhas = 0
    try {
      for (const [id, r] of lista) {
        const res = await salvarLinhas(rid, { menuItemId: id }, linhaRevenda(r))
        if (res.error) falhas++
      }
    } finally { setSalvandoFicha(false) }
    if (falhas) setErro(`${falhas} ${falhas === 1 ? 'ficha de revenda não foi gravada' : 'fichas de revenda não foram gravadas'}. Tente de novo.`)
    setRecarga((n) => n + 1)
  }

  async function criarPrato() {
    if (!novo || salvandoFicha) return
    const nome = novo.nome.trim()
    const categoria = novo.categoria.trim()
    const preco = parseBRL(novo.preco)
    if (!nome || !categoria || preco === null || preco < 0) return setErro('Informe nome, categoria e um preço válido.')
    setErro(null)
    setSalvandoFicha(true)
    try {
      const r = await novoPrato(rid, { nome, categoria, precoCents: preco }, hoje)
      if (r.error) return setErro(mensagemErro(r.error))
      setNovo(null)
      setRecarga((n) => n + 1)
    } finally { setSalvandoFicha(false) }
  }

  function celulaFicha(id: string, nome: string, vig: Preco | null, precos: Preco[]) {
    const c = custoPrato.get(id)
    if (!c) return <span className="muted">sem ficha</span>
    if (!c.completo || c.custo === null) return <span className="muted" title={`Falta: ${(c.faltando ?? []).join(', ')}`}>incompleta</span>
    const reg = vig?.cost_cents == null ? null : Number(vig.cost_cents)
    // Um preço com data depois de hoje não é mexido aqui: quando chegar a data, ele vale no lugar deste custo.
    const agendado = precos.filter((p) => p.since > hoje).map((p) => p.since).sort()[0]
    return (
      <>
        {formatBRL(c.custo)}{reg !== null && reg > 0 && <span className="muted"> {pctFicha(c.custo, reg)}</span>}
        {vig && reg !== c.custo && (
          <div>
            <button type="button" aria-label={`Atualizar custo de ${nome}`} disabled={salvandoFicha} onClick={() => void atualizarCusto(id, Number(vig.price_cents), c.custo as number)}>Atualizar custo</button>
            {agendado && (
              <div className="muted">Há um preço agendado para {agendado.slice(8, 10)}/{agendado.slice(5, 7)}/{agendado.slice(0, 4)}; nessa data ele substitui este custo.</div>
            )}
          </div>
        )}
      </>
    )
  }

  const secaoFichas = admin && carga && !carga.falhou && (() => {
    const ativos = carga.itens.filter((i) => i.active !== false)
    const cats = [...new Set(ativos.map((i) => i.category))].sort()
    const aItem = aberta ? carga.itens.find((i) => i.id === aberta.id) : null
    // Revenda: só para prato ainda sem ficha, quando um único insumo bate com o nome.
    const revendas = new Map<string, Revenda>()
    if (ficha && !ficha.falhou) {
      for (const i of ativos) {
        if (custoPrato.has(i.id)) continue
        const r = sugerirRevenda(i.name, ficha.insumos)
        if (r) revendas.set(i.id, r)
      }
    }
    return (
      <section aria-label="Fichas técnicas">
        <h2>Fichas técnicas</h2>
        {revendas.size > 0 && (
          <div className="acoes">
            <button type="button" className="btn" disabled={salvandoFicha} onClick={() => {
              if (window.confirm(`Criar a ficha de revenda (1 garrafa/unidade do insumo) de ${revendas.size} ${revendas.size === 1 ? 'item' : 'itens'}? Dá para editar depois em Ficha técnica.`)) void gravarRevendas([...revendas])
            }}>{`Aplicar revendas sugeridas (${revendas.size})`}</button>
            <span className="muted">Água, refrigerante, cerveja e vinho em garrafa: o custo é o da compra na nota.</span>
          </div>
        )}
        {ficha?.falhou && <p className="erro" role="alert">Não foi possível carregar as fichas técnicas.</p>}
        {erro && <p className="erro" role="alert">{erro}</p>}
        {ativos.length === 0 && <p className="muted">Nenhum prato cadastrado ainda.</p>}
        {cats.map((c) => (
          <div key={c}>
            <h3>{c}</h3>
            <div className="tabela-rolagem">
              <table className="livro-tabela">
                <thead><tr><th>Prato</th><th className="num">Custo registrado</th><th className="num">Custo pela ficha</th><th /></tr></thead>
                <tbody>
                  {ativos.filter((i) => i.category === c).map((i) => {
                    const vig = precoVigente(i.menu_item_prices ?? [], hoje)
                    return (
                      <tr key={i.id}>
                        <td>{i.name}</td>
                        <td className="num">{vig?.cost_cents == null ? '—' : formatBRL(Number(vig.cost_cents))}</td>
                        <td className="num">
                          {ficha && !ficha.falhou ? celulaFicha(i.id, i.name, vig, i.menu_item_prices ?? []) : null}
                          {revendas.has(i.id) && (
                            <div className="revenda">
                              <span className="sugestao">{textoRevenda(revendas.get(i.id)!)}</span>
                              <button type="button" className="btn-line" disabled={salvandoFicha} aria-label={`É revenda: ${i.name}`} onClick={() => void gravarRevendas([[i.id, revendas.get(i.id)!]])}>É revenda</button>
                            </div>
                          )}
                        </td>
                        <td><button type="button" disabled={salvandoFicha} aria-label={`Ficha técnica de ${i.name}`} onClick={() => void abrirFicha(i.id)}>Ficha técnica</button></td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            </div>
          </div>
        ))}
        {novo ? (
          <div className="livro-filtros">
            <label>Nome do prato<input value={novo.nome} onChange={(e) => setNovo({ ...novo, nome: e.target.value })} /></label>
            <label>Categoria
              <input list="categorias-cardapio" value={novo.categoria} onChange={(e) => setNovo({ ...novo, categoria: e.target.value })} />
              <datalist id="categorias-cardapio">{cats.map((c) => <option key={c} value={c} />)}</datalist>
            </label>
            <label>Preço de venda<input inputMode="decimal" value={novo.preco} onChange={(e) => setNovo({ ...novo, preco: e.target.value })} /></label>
            <button type="button" disabled={salvandoFicha} onClick={() => void criarPrato()}>Salvar prato</button>
            <button type="button" onClick={() => setNovo(null)}>Cancelar</button>
          </div>
        ) : <button type="button" onClick={() => setNovo({ nome: '', categoria: '', preco: '' })}>Novo prato</button>}
        {ficha && !ficha.falhou && aberta && (
          <section aria-label="Editor da ficha" ref={editorRef}>
            <h3>Ficha técnica: {aItem?.name}</h3>
            <EditorReceita
              key={`${aberta.id}|${JSON.stringify(aberta.linhas)}`}
              insumos={ficha.insumos} preparos={ficha.preparos} custos={ficha.custos} linhas={aberta.linhas}
              onSalvar={(l) => gravarFicha(aberta.id, l)}
            />
            <button type="button" onClick={() => setAberta(null)}>Fechar</button>
          </section>
        )}
      </section>
    )
  })()

  const semVendas = pronto && !pronto.falhou && periodos.length === 0

  return (
    <div className="cardapio">
      {!pronto && <p className="muted">Carregando...</p>}
      {pronto?.falhou && <p className="erro" role="alert">Não foi possível carregar o cardápio.</p>}
      {semVendas && <p className="muted">{AVISO_SEM_VENDAS}</p>}
      {secaoFichas}
      {pronto && !pronto.falhou && !semVendas && (
        <>
          <div className="livro-filtros">
            <label>Período
              <select value={atual ?? ''} onChange={(e) => setPeriodo(e.target.value)}>
                {periodos.map((p) => <option key={p} value={p}>{periodoRotulo(p)}</option>)}
              </select>
            </label>
            <label>Categoria
              <select value={categoria} onChange={(e) => setCategoria(e.target.value)}>
                <option value="">Todas</option>
                {categorias.map((c) => <option key={c} value={c}>{c}</option>)}
              </select>
            </label>
          </div>
          <div className="matriz-2x2">
            {CLASSES.map((c) => (
              <section key={c.id} aria-label={c.nome}>
                <h2>{c.nome}</h2>
                <ul>{visiveis.filter((l) => l.classe === c.id).map((l) => <li key={l.item.id}>{l.item.name}</li>)}</ul>
              </section>
            ))}
          </div>
          <section className="matriz-sem-custo" aria-label="Sem custo">
            <h2>Sem custo</h2>
            <p className="muted">Sem o custo não dá para classificar.</p>
            <ul>{visiveis.filter((l) => l.classe === 'sem_custo').map((l) => <li key={l.item.id}>{l.item.name}</li>)}</ul>
          </section>
          {erro && !admin && <p className="erro" role="alert">{erro}</p>}
          <div className="tabela-rolagem">
            <table className="livro-tabela">
              <thead>
                <tr>
                  <th>Item</th><th>Categoria</th><th className="num">Preço</th><th className="num">Custo</th><th className="num">CMV %</th>
                  <th className="num">Margem</th><th className="num">Quantidade</th><th className="num">Participação</th><th>Classe</th>{admin && <th />}
                </tr>
              </thead>
              <tbody>
                {visiveis.map((l) => {
                  const editando = edicao?.id === l.item.id
                  return (
                    <tr key={l.item.id}>
                      <td>{l.item.name}</td>
                      <td>{l.item.category}</td>
                      <td className="num">
                        {editando ? <input aria-label={`Preço de ${l.item.name}`} inputMode="decimal" value={edicao.preco} onChange={(e) => setEdicao({ ...edicao, preco: e.target.value })} /> : formatBRL(l.price)}
                        {!editando && l.novo && (
                          <div className="muted">
                            {formatBRL(l.novo.price)}{l.novo.cost !== null && `, custo ${formatBRL(l.novo.cost)}`}.{' '}
                            {l.novo.since === hoje ? 'Vale a partir de hoje' : `Vale a partir de ${l.novo.since.slice(8, 10)}/${l.novo.since.slice(5, 7)}/${l.novo.since.slice(0, 4)}`}
                          </div>
                        )}
                      </td>
                      <td className="num">
                        {editando ? <input aria-label={`Custo de ${l.item.name}`} inputMode="decimal" value={edicao.custo} onChange={(e) => setEdicao({ ...edicao, custo: e.target.value })} /> : l.cost === null ? '—' : formatBRL(l.cost)}
                      </td>
                      <td className="num">{formatPct(l.cmvPct)}</td>
                      <td className="num">{l.margem === null ? '—' : formatBRL(l.margem)}</td>
                      <td className="num">{l.quantity}</td>
                      <td className="num">{formatPct(l.participacao)}</td>
                      <td>{NOME_CLASSE[l.classe]}</td>
                      {admin && (
                        <td>
                          {editando ? (
                            <>
                              <button type="button" aria-label={`Salvar ${l.item.name}`} onClick={() => void salvar()}>Salvar</button>
                              <button type="button" onClick={() => { setEdicao(null); setErro(null) }}>Cancelar</button>
                            </>
                          ) : (
                            <button
                              type="button" aria-label={`Editar ${l.item.name}`}
                              onClick={() => {
                                const v = l.novo ?? l
                                setErro(null)
                                setEdicao({ id: l.item.id, preco: (v.price / 100).toFixed(2).replace('.', ','), custo: v.cost === null ? '' : (v.cost / 100).toFixed(2).replace('.', ',') })
                              }}
                            >Editar</button>
                          )}
                        </td>
                      )}
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
        </>
      )}
    </div>
  )
}
