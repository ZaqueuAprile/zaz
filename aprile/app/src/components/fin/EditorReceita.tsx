import { useMemo, useState } from 'react'
import { precoVigenteInsumo, type CustoFicha, type Insumo, type LinhaReceita, type Preparo } from '../../fin/apiFicha'
import { formatBRL } from '../../fin/money'
import { custoUnitarioBase, normalizar, unidadeBase } from '../../fin/unidades'

interface Linha { chave: number; tipo: 'insumo' | 'preparo'; id: string; quantidade: string; fator: string }

const num = (t: string) => Number(t.trim().replace(',', '.'))
const txt = (n: number) => String(n).replace('.', ',')

interface Props {
  insumos: Insumo[]
  preparos: Preparo[]
  custos: CustoFicha[]
  linhas: LinhaReceita[]
  onSalvar: (linhas: LinhaReceita[]) => void | Promise<void>
  /** Preparo em edição: não aparece na busca (ciclos mais fundos o banco recusa). */
  excluirPreparoId?: string
}

export default function EditorReceita({ insumos, preparos, custos, linhas, onSalvar, excluirPreparoId }: Props) {
  const [seq, setSeq] = useState(linhas.length)
  const [itens, setItens] = useState<Linha[]>(() =>
    linhas.map((l, i) => ({
      chave: i, tipo: l.insumoId ? 'insumo' : 'preparo', id: (l.insumoId ?? l.preparoId) as string,
      quantidade: txt(l.quantidade), fator: txt(l.fatorCorrecao),
    })))
  const [busca, setBusca] = useState('')
  const [erro, setErro] = useState<string | null>(null)
  const [salvando, setSalvando] = useState(false)

  const insumoPorId = useMemo(() => new Map(insumos.map((i) => [i.id, i])), [insumos])
  const preparoPorId = useMemo(() => new Map(preparos.map((p) => [p.id, p])), [preparos])
  // Preparo incompleto (falta preço em algum insumo) conta como sem preço.
  const custoCompleto = useMemo(() => new Map(custos.filter((c) => c.tipo === 'preparo' && c.completo).map((c) => [c.id, c.custo])), [custos])

  /** Preparos que usam, direta ou indiretamente, o preparo em edição: não podem entrar nele. */
  const proibidos = useMemo(() => {
    const out = new Set<string>()
    if (!excluirPreparoId) return out
    out.add(excluirPreparoId)
    for (let mudou = true; mudou;) {
      mudou = false
      for (const p of preparos)
        if (!out.has(p.id) && p.linhas.some((l) => l.preparoId && out.has(l.preparoId))) { out.add(p.id); mudou = true }
    }
    return out
  }, [excluirPreparoId, preparos])

  const opcoes = useMemo(() => {
    const q = normalizar(busca)
    if (!q) return []
    const ok = (n: string) => normalizar(n).includes(q)
    return [
      ...insumos.filter((i) => i.ativo && ok(i.nome)).map((i) => ({ tipo: 'insumo' as const, id: i.id, nome: i.nome, rotulo: `insumo, ${i.unidade}` })),
      ...preparos.filter((p) => p.ativo && !proibidos.has(p.id) && ok(p.nome)).map((p) => ({ tipo: 'preparo' as const, id: p.id, nome: p.nome, rotulo: 'preparo' })),
    ].slice(0, 8)
  }, [busca, insumos, preparos, proibidos])

  function nomeUnidade(l: Linha): { nome: string; base: string } {
    if (l.tipo === 'insumo') {
      const i = insumoPorId.get(l.id)
      return { nome: i?.nome ?? 'Insumo removido', base: i ? unidadeBase(i.unidade) : '' }
    }
    const p = preparoPorId.get(l.id)
    return { nome: p?.nome ?? 'Preparo removido', base: p?.unidade_rendimento ?? '' }
  }

  /** Centavos (fracionários) da linha, ou null se faltar preço. */
  function custoLinha(l: Linha): number | null {
    const q = num(l.quantidade)
    const f = num(l.fator)
    if (!(q > 0) || !(f > 0)) return null
    let unit: number | null = null
    if (l.tipo === 'insumo') {
      const i = insumoPorId.get(l.id)
      const p = i ? precoVigenteInsumo(i.precos) : null
      unit = i && p ? custoUnitarioBase(p.preco_cents, i.unidade) : null
    } else {
      unit = custoCompleto.get(l.id) ?? null
    }
    return unit === null ? null : q * f * unit
  }

  const custosLinhas = itens.map(custoLinha)
  const total = custosLinhas.reduce<number>((s, c) => s + (c ?? 0), 0)
  const faltaPreco = custosLinhas.some((c) => c === null)

  function adicionar(tipo: 'insumo' | 'preparo', id: string) {
    setItens((x) => [...x, { chave: seq, tipo, id, quantidade: '', fator: '1' }])
    setSeq((s) => s + 1)
    setBusca('')
  }
  const mudar = (chave: number, p: Partial<Linha>) => setItens((x) => x.map((l) => (l.chave === chave ? { ...l, ...p } : l)))

  async function salvar() {
    for (const l of itens) {
      const { nome } = nomeUnidade(l)
      if (!(num(l.quantidade) > 0)) return setErro(`Informe a quantidade de ${nome}.`)
      if (!(num(l.fator) >= 1)) return setErro(`O fator de correção de ${nome} deve ser 1 ou mais.`)
    }
    setErro(null)
    setSalvando(true)
    try { await onSalvar(itens.map((l, ordem) => ({
      ...(l.tipo === 'insumo' ? { insumoId: l.id } : { preparoId: l.id }),
      quantidade: num(l.quantidade), fatorCorrecao: num(l.fator), ordem,
    }))) } finally { setSalvando(false) }
  }

  return (
    <div className="editor-receita">
      <label className="rec-busca">Buscar insumo ou preparo
        <input value={busca} onChange={(e) => setBusca(e.target.value)} placeholder="Digite o nome" />
      </label>
      {opcoes.length > 0 && (
        <ul className="cfg-lista">
          {opcoes.map((o) => (
            <li key={`${o.tipo}${o.id}`}>
              <button type="button" onClick={() => adicionar(o.tipo, o.id)} aria-label={`Adicionar ${o.nome} (${o.rotulo})`}>{o.nome} <span className="muted">{o.rotulo}</span></button>
            </li>
          ))}
        </ul>
      )}
      {itens.length === 0 && <p className="muted">Nenhuma linha ainda. Busque um insumo ou preparo acima.</p>}
      <ul className="cfg-lista">
        {itens.map((l, i) => {
          const { nome, base } = nomeUnidade(l)
          const c = custosLinhas[i]
          return (
            <li key={l.chave}>
              <strong>{nome}</strong>
              <input inputMode="decimal" value={l.quantidade} onChange={(e) => mudar(l.chave, { quantidade: e.target.value })} aria-label={`Quantidade de ${nome}`} />
              <span className="muted">{base}</span>
              <input inputMode="decimal" value={l.fator} onChange={(e) => mudar(l.chave, { fator: e.target.value })} aria-label={`Fator de correção de ${nome}`} />
              <span>{c === null ? <span className="muted">sem preço</span> : formatBRL(Math.round(c))}</span>
              <button type="button" onClick={() => setItens((x) => x.filter((y) => y.chave !== l.chave))} aria-label={`Remover ${nome}`}>Remover</button>
            </li>
          )
        })}
      </ul>
      <p><strong>Total: {formatBRL(Math.round(total))}</strong>{faltaPreco && <span className="muted"> (faltam preços)</span>}</p>
      {erro && <p className="erro" role="alert">{erro}</p>}
      <button type="button" disabled={salvando} onClick={() => void salvar()}>Salvar receita</button>
    </div>
  )
}
