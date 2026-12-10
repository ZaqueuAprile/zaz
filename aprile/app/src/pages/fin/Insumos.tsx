import { useCallback, useEffect, useMemo, useState } from 'react'
import {
  custos as carregarCustos, desligar, insumos as carregarInsumos, itensSemInsumo as carregarItens, ligacoes as carregarLigacoes, ligarItem,
  mensagemFicha, preparos as carregarPreparos, precosOrdenados, salvarInsumo, salvarLinhas, salvarPrecoManual, salvarPreparo,
  type CustoFicha, type Insumo, type ItemSemInsumo, type Ligacao, type LinhaReceita, type Preparo, type UnidadeRendimento,
} from '../../fin/apiFicha'
import type { ErroApi } from '../../fin/api'
import { hojeNoFuso, PADRAO_FUSO } from '../../fin/mes'
import { formatBRL, formatPct, parseBRL } from '../../fin/money'
import { normalizar, sugerirLigacao, textoConta, type SugestaoLigacao, type UnidadeInsumo } from '../../fin/unidades'
import EditorReceita from '../../components/fin/EditorReceita'

interface Carga {
  chave: string; falhou: boolean; insumos: Insumo[]; preparos: Preparo[]; custos: CustoFicha[]; itens: ItemSemInsumo[]; ligacoes: Ligacao[]
}

const ddmm = (d: string) => `${d.slice(8, 10)}/${d.slice(5, 7)}`
const NOVO = '__novo'
const normUn = (u: string | null) => (u ?? '').trim().toUpperCase()
const chaveItem = (i: ItemSemInsumo) => `${i.emitente_cnpj}|${i.codigo}|${normUn(i.unidade)}`
const chaveLigacao = (l: Ligacao) => `${l.emitente_cnpj}|${l.codigo}|${l.unidade_nota}`
const unLigacao = (l: Ligacao) => l.unidade_nota || 'sem unidade'
const rotuloLigacao = (l: Ligacao) => `${l.descricao || l.codigo} (${unLigacao(l)})`
const fatorTexto = (f: number) => String(f).replace('.', ',')
const num = (t: string) => Number(t.trim().replace(',', '.'))

function Aviso({ aviso }: { aviso: { ok: boolean; texto: string } | null }) {
  if (!aviso) return null
  return aviso.ok ? <p className="ok" role="status">{aviso.texto}</p> : <p className="erro" role="alert">{aviso.texto}</p>
}

export default function Insumos({ rid, timezone = PADRAO_FUSO }: { rid: string; timezone?: string }) {
  const [carga, setCarga] = useState<Carga | null>(null)
  const [recarga, setRecarga] = useState(0)
  const [aviso, setAviso] = useState<{ ok: boolean; texto: string } | null>(null)
  const chave = `${rid}|${recarga}`
  const recarregar = useCallback(() => setRecarga((n) => n + 1), [])

  useEffect(() => {
    let vivo = true
    void (async () => {
      const [i, p, c, it, lg] = await Promise.all([
        carregarInsumos(rid), carregarPreparos(rid), carregarCustos(rid), carregarItens(rid), carregarLigacoes(rid),
      ])
      if (!vivo) return
      setCarga({
        chave, falhou: !!(i.error || p.error || c.error || it.error || lg.error),
        insumos: i.data ?? [], preparos: p.data ?? [], custos: c.data ?? [], itens: it.data ?? [], ligacoes: lg.data ?? [],
      })
    })()
    return () => { vivo = false }
  }, [rid, chave])

  const pronto = carga?.chave === chave ? carga : null
  if (!pronto) return <p className="muted">Carregando...</p>
  if (pronto.falhou) return <p className="erro" role="alert">Não foi possível carregar os insumos.</p>

  return (
    <div className="configurar">
      <Aviso aviso={aviso} />
      <SecaoInsumos rid={rid} timezone={timezone} insumos={pronto.insumos} onAviso={setAviso} onMudou={recarregar} />
      <SecaoItens rid={rid} itens={pronto.itens} insumos={pronto.insumos} onAviso={setAviso} onMudou={recarregar} />
      <SecaoLigacoes rid={rid} ligacoes={pronto.ligacoes} insumos={pronto.insumos} onAviso={setAviso} onMudou={recarregar} />
      <SecaoPreparos rid={rid} preparos={pronto.preparos} insumos={pronto.insumos} custos={pronto.custos} onAviso={setAviso} onMudou={recarregar} />
    </div>
  )
}

type Comum = { rid: string; onAviso: (a: { ok: boolean; texto: string } | null) => void; onMudou: () => void }

function origemTexto(p: { origem: 'manual' | 'nota'; desde: string; fornecedor: string | null }): string {
  if (p.origem === 'manual') return 'digitado'
  return p.fornecedor ? `nota de ${p.fornecedor} em ${ddmm(p.desde)}` : `nota em ${ddmm(p.desde)}`
}

function SecaoInsumos({ rid, timezone, insumos, onAviso, onMudou }: Comum & { timezone: string; insumos: Insumo[] }) {
  const [edicao, setEdicao] = useState<{ id?: string; nome: string; unidade: UnidadeInsumo; ativo: boolean } | null>(null)
  const [preco, setPreco] = useState<{ id: string; valor: string } | null>(null)

  async function gravarInsumo() {
    if (!edicao || !edicao.nome.trim()) return onAviso({ ok: false, texto: 'Informe o nome do insumo.' })
    const r = await salvarInsumo(rid, edicao)
    if (r.error) return onAviso({ ok: false, texto: mensagemFicha(r.error) })
    onAviso({ ok: true, texto: 'Insumo salvo.' })
    setEdicao(null)
    onMudou()
  }

  async function gravarPreco(i: Insumo) {
    const cents = parseBRL(preco?.valor ?? '')
    if (cents === null || cents < 0) return onAviso({ ok: false, texto: 'Informe um preço válido.' })
    const r = await salvarPrecoManual(rid, i.id, hojeNoFuso(timezone), cents)
    if (r.error) return onAviso({ ok: false, texto: mensagemFicha(r.error) })
    onAviso({ ok: true, texto: 'Preço registrado.' })
    setPreco(null)
    onMudou()
  }

  return (
    <section aria-label="Insumos" className="cfg-secao">
      <h2>Insumos</h2>
      {insumos.length === 0 && <p className="muted">Nenhum insumo cadastrado.</p>}
      <ul className="cfg-lista">
        {insumos.map((i) => {
          const ord = precosOrdenados(i.precos)
          const atual = ord[0]
          const anterior = ord[1]
          const variacao = atual && anterior && anterior.preco_cents > 0 ? (atual.preco_cents - anterior.preco_cents) / anterior.preco_cents : null
          return (
            <li key={i.id} className={i.ativo ? undefined : 'cfg-inativa'}>
              <strong>{i.nome}</strong>
              {atual ? (
                <>
                  <span>{formatBRL(atual.preco_cents)} por {i.unidade}</span>
                  <span className="muted">{origemTexto(atual)}</span>
                  {variacao !== null && <span className="muted">{variacao > 0 ? '+' : ''}{formatPct(variacao)}</span>}
                </>
              ) : <span className="muted">sem preço</span>}
              {!i.ativo && <span className="muted">Inativo</span>}
              <button type="button" onClick={() => setEdicao({ id: i.id, nome: i.nome, unidade: i.unidade, ativo: i.ativo })} aria-label={`Editar ${i.nome}`}>Editar</button>
              <button type="button" onClick={() => setPreco({ id: i.id, valor: '' })} aria-label={`Registrar preço de ${i.nome}`}>Registrar preço</button>
              {preco?.id === i.id && (
                <span className="livro-filtros">
                  <label>Preço de {i.nome} (R$ por {i.unidade})
                    <input inputMode="decimal" value={preco.valor} onChange={(e) => setPreco({ id: i.id, valor: e.target.value })} aria-label={`Preço de ${i.nome} (R$ por ${i.unidade})`} />
                  </label>
                  <button type="button" onClick={() => void gravarPreco(i)} aria-label={`Salvar preço de ${i.nome}`}>Salvar preço</button>
                  <button type="button" onClick={() => setPreco(null)}>Cancelar</button>
                </span>
              )}
            </li>
          )
        })}
      </ul>
      {edicao ? (
        <div className="livro-filtros">
          <label>Nome do insumo
            <input value={edicao.nome} onChange={(e) => setEdicao({ ...edicao, nome: e.target.value })} />
          </label>
          <label>Unidade do insumo
            <select value={edicao.unidade} disabled={!!edicao.id} onChange={(e) => setEdicao({ ...edicao, unidade: e.target.value as UnidadeInsumo })}>
              <option value="kg">kg</option><option value="L">L</option><option value="un">un</option>
            </select>
          </label>
          {edicao.id && <span className="muted">A unidade não muda depois de criado o insumo.</span>}
          {edicao.id && <label className="cfg-check"><input type="checkbox" checked={edicao.ativo} onChange={(e) => setEdicao({ ...edicao, ativo: e.target.checked })} />Ativo</label>}
          <button type="button" onClick={() => void gravarInsumo()}>Salvar insumo</button>
          <button type="button" onClick={() => setEdicao(null)}>Cancelar</button>
        </div>
      ) : <button type="button" onClick={() => setEdicao({ nome: '', unidade: 'kg', ativo: true })}>Novo insumo</button>}
    </section>
  )
}

function SecaoItens({ rid, itens, insumos, onAviso, onMudou }: Comum & { itens: ItemSemInsumo[]; insumos: Insumo[] }) {
  const [aberto, setAberto] = useState<{ chave: string; insumo: string; nome: string; unidade: UnidadeInsumo | ''; fator: string } | null>(null)
  const [ocupado, setOcupado] = useState(false)
  const ativos = useMemo(() => insumos.filter((i) => i.ativo), [insumos])
  // O mesmo produto pode vir em mais de uma unidade (ex.: CX e UN); aí o nome leva a unidade.
  const repetidos = useMemo(() => {
    const vistos = new Map<string, number>()
    for (const i of itens) vistos.set(`${i.emitente_cnpj}|${i.codigo}`, (vistos.get(`${i.emitente_cnpj}|${i.codigo}`) ?? 0) + 1)
    return vistos
  }, [itens])
  const nomeItem = (i: ItemSemInsumo) =>
    (repetidos.get(`${i.emitente_cnpj}|${i.codigo}`) ?? 0) > 1 ? `${i.descricao || i.codigo} (${normUn(i.unidade) || 'sem unidade'})` : i.descricao || i.codigo

  const sugestoes = useMemo(() => new Map(itens.map((i) => [chaveItem(i), sugerirLigacao(i, ativos)])), [itens, ativos])
  const seguras = itens.filter((i) => sugestoes.get(chaveItem(i))?.segura)

  function abrir(item: ItemSemInsumo) {
    const sug = sugestoes.get(chaveItem(item)) ?? sugerirLigacao(item, ativos)
    setAberto({
      chave: chaveItem(item), insumo: sug.insumoId ?? NOVO, nome: sug.nomeNovo, unidade: sug.unidade,
      fator: sug.fator === null ? '' : fatorTexto(sug.fator),
    })
  }

  function textoSugestao(item: ItemSemInsumo, s: SugestaoLigacao): string {
    if (s.acao === 'ignorar') return 'Sugestão: ignorar (não é comida nem bebida)'
    const un = normUn(item.unidade) || 'un'
    const existente = ativos.find((i) => i.id === s.insumoId)
    if (s.fator === null) return `Sugestão: ${existente ? existente.nome : `${s.nomeNovo} em ${s.unidade}`} · confira quantas vêm em 1 ${un}`
    return `Sugestão: ${existente ? existente.nome : `criar ${s.nomeNovo}`} · 1 ${un} = ${fatorTexto(s.fator)} ${s.unidade}`
  }

  /** Aplica as sugestões seguras: ignora o que não é ingrediente e liga o resto, criando cada insumo novo uma vez só. */
  async function aplicarSeguras() {
    if (ocupado || seguras.length === 0) return
    if (!window.confirm(`Aplicar ${seguras.length} sugestões? Os itens de comida e bebida são ligados e os demais ignorados. Dá para desfazer em Ligações.`)) return
    setOcupado(true)
    let ok = 0
    let falhas = 0
    const criados = new Map<string, string>()
    try {
      for (const item of seguras) {
        const s = sugestoes.get(chaveItem(item))!
        let insumoId: string | null = null
        if (s.acao === 'ligar') {
          insumoId = s.insumoId
          const chave = `${normalizar(s.nomeNovo)}|${s.unidade}`
          if (!insumoId) insumoId = criados.get(chave) ?? null
          if (!insumoId) {
            const c = await salvarInsumo(rid, { nome: s.nomeNovo, unidade: s.unidade, ativo: true })
            if (c.error || !c.data?.id) { falhas++; continue }
            insumoId = c.data.id
            criados.set(chave, insumoId)
          }
        }
        const r = await ligarItem(rid, item.emitente_cnpj, item.codigo, item.unidade, insumoId, s.acao === 'ligar' ? s.fator : null)
        if (r.error) falhas++
        else ok++
      }
    } finally { setOcupado(false) }
    const texto = `${ok} ${ok === 1 ? 'item resolvido' : 'itens resolvidos'}.${falhas ? ` ${falhas} não deram certo; confira um a um.` : ''}`
    onAviso({ ok: falhas === 0, texto })
    onMudou()
  }

  async function ignorar(item: ItemSemInsumo) {
    if (!window.confirm(`Ignorar ${nomeItem(item)}? Ele deixa de aparecer aqui e não gera preço. Dá para desfazer em Ligações.`)) return
    const r = await ligarItem(rid, item.emitente_cnpj, item.codigo, item.unidade, null, null)
    if (r.error) return onAviso({ ok: false, texto: mensagemFicha(r.error) })
    onAviso({ ok: true, texto: 'Item ignorado.' })
    onMudou()
  }

  async function ligar(item: ItemSemInsumo) {
    if (!aberto || ocupado) return
    setOcupado(true)
    try { await ligarEmSerie(item) } finally { setOcupado(false) }
  }

  async function ligarEmSerie(item: ItemSemInsumo) {
    if (!aberto) return
    const fator = num(aberto.fator)
    let insumoId = aberto.insumo
    let criou = false
    if (insumoId === NOVO) {
      if (!aberto.nome.trim() || !aberto.unidade) return onAviso({ ok: false, texto: 'Informe o nome e a unidade do novo insumo.' })
      const c = await salvarInsumo(rid, { nome: aberto.nome, unidade: aberto.unidade, ativo: true })
      if (c.error || !c.data?.id) return onAviso({ ok: false, texto: mensagemFicha(c.error) })
      insumoId = c.data.id
      criou = true
    }
    const r = await ligarItem(rid, item.emitente_cnpj, item.codigo, item.unidade, insumoId, fator)
    // O insumo novo já existe: recarrega para a nova tentativa usá-lo em vez de criar o mesmo nome de novo.
    if (r.error && criou) onMudou()
    if (r.error) return onAviso({ ok: false, texto: mensagemFicha(r.error) })
    onAviso({ ok: true, texto: 'Item ligado.' })
    setAberto(null)
    onMudou()
  }

  return (
    <section aria-label="Itens de notas sem insumo" className="cfg-secao">
      <h2>Itens de notas sem insumo</h2>
      {itens.length === 0 && <p className="muted">Nenhum item de nota sem insumo.</p>}
      {seguras.length > 0 && (
        <div className="acoes">
          <button type="button" className="btn" disabled={ocupado} onClick={() => void aplicarSeguras()}>{`Aplicar sugestões seguras (${seguras.length})`}</button>
          <span className="muted">Liga comida e bebida com a conversão certa e ignora o que não é ingrediente. O resto fica para você conferir.</span>
        </div>
      )}
      <ul className="cfg-lista">
        {itens.map((item) => {
          const nome = nomeItem(item)
          const sel = aberto?.chave === chaveItem(item) ? aberto : null
          const un = sel?.insumo === NOVO ? sel.unidade : (insumos.find((i) => i.id === sel?.insumo)?.unidade ?? '')
          const fator = sel ? num(sel.fator) : 0
          const fatorOk = Number.isFinite(fator) && fator > 0
          const ok = !!sel && fatorOk && !!sel.insumo && (sel.insumo !== NOVO || (!!sel.nome.trim() && !!sel.unidade))
          return (
            <li key={chaveItem(item)}>
              <strong>{nome}</strong>
              <span className="muted">{item.emitente_nome ?? item.emitente_cnpj} · {item.unidade ?? 'un'} · {formatBRL(item.valor_unit_cents)}</span>
              {sugestoes.get(chaveItem(item)) && <span className="sugestao">{textoSugestao(item, sugestoes.get(chaveItem(item))!)}</span>}
              <button type="button" onClick={() => abrir(item)} aria-label={`Ligar ${nome}`}>Ligar</button>
              <button type="button" onClick={() => void ignorar(item)} aria-label={`Ignorar ${nome}`}>Ignorar</button>
              {sel && (
                <span className="livro-filtros">
                  <label>Insumo de {nome}
                    <select value={sel.insumo} onChange={(e) => setAberto({ ...sel, insumo: e.target.value })} aria-label={`Insumo de ${nome}`}>
                      <option value="">Escolha...</option>
                      {ativos.map((i) => <option key={i.id} value={i.id}>{i.nome} ({i.unidade})</option>)}
                      <option value={NOVO}>Criar insumo</option>
                    </select>
                  </label>
                  {sel.insumo === NOVO && (
                    <>
                      <label>Nome do novo insumo
                        <input value={sel.nome} onChange={(e) => setAberto({ ...sel, nome: e.target.value })} aria-label="Nome do novo insumo" />
                      </label>
                      <label>Unidade do novo insumo
                        <select value={sel.unidade} onChange={(e) => setAberto({ ...sel, unidade: e.target.value as UnidadeInsumo })} aria-label="Unidade do novo insumo">
                          <option value="">Escolha...</option><option value="kg">kg</option><option value="L">L</option><option value="un">un</option>
                        </select>
                      </label>
                    </>
                  )}
                  <label>Quantas unidades do insumo vêm em 1 {item.unidade ?? 'un'} da nota
                    <input inputMode="decimal" value={sel.fator} onChange={(e) => setAberto({ ...sel, fator: e.target.value })} aria-label={`Fator de ${nome}`} />
                  </label>
                  {fatorOk && un && <span className="muted">{textoConta(item.unidade ?? 'un', fator, un, item.valor_unit_cents)}</span>}
                  <button type="button" disabled={!ok || ocupado} onClick={() => void ligar(item)}>Confirmar ligação</button>
                  <button type="button" onClick={() => setAberto(null)}>Cancelar</button>
                </span>
              )}
            </li>
          )
        })}
      </ul>
    </section>
  )
}

function SecaoLigacoes({ rid, ligacoes, insumos, onAviso, onMudou }: Comum & { ligacoes: Ligacao[]; insumos: Insumo[] }) {
  const [edicao, setEdicao] = useState<{ chave: string; fator: string } | null>(null)
  const [ocupado, setOcupado] = useState(false)

  async function agir(f: () => Promise<{ error: ErroApi | null }>, ok: string) {
    if (ocupado) return
    setOcupado(true)
    try {
      const r = await f()
      if (r.error) return onAviso({ ok: false, texto: mensagemFicha(r.error) })
      onAviso({ ok: true, texto: ok })
      setEdicao(null)
      onMudou()
    } finally { setOcupado(false) }
  }

  const salvarFator = (l: Ligacao, fator: number) =>
    agir(() => ligarItem(rid, l.emitente_cnpj, l.codigo, l.unidade_nota, l.insumo_id, fator), 'Fator alterado.')

  function desfazer(l: Ligacao) {
    if (!window.confirm(`Desligar ${rotuloLigacao(l)}? Ele volta para os itens sem insumo; os preços já registrados ficam.`)) return
    void agir(() => desligar(rid, l), 'Ligação desfeita.')
  }

  return (
    <section aria-label="Ligações" className="cfg-secao">
      <h2>Ligações</h2>
      {ligacoes.length === 0 && <p className="muted">Nenhum item de nota ligado ou ignorado.</p>}
      <ul className="cfg-lista">
        {ligacoes.map((l) => {
          const rotulo = rotuloLigacao(l)
          const un = unLigacao(l)
          const insumoUn = insumos.find((i) => i.id === l.insumo_id)?.unidade
          const sel = edicao?.chave === chaveLigacao(l) ? edicao : null
          const novo = sel ? num(sel.fator) : 0
          const novoOk = Number.isFinite(novo) && novo > 0
          return (
            <li key={chaveLigacao(l)}>
              <strong>{l.descricao || l.codigo}</strong>
              <span className="muted">{l.emitente_nome ?? l.emitente_cnpj} · código {l.codigo} · {un}</span>
              {l.insumo_id && l.fator !== null
                ? <span>{l.insumo_nome} · 1 {un} = {fatorTexto(l.fator)}{insumoUn ? ` ${insumoUn}` : ''}</span>
                : <span className="muted">ignorado</span>}
              {l.insumo_id && l.fator !== null && (
                <button type="button" onClick={() => setEdicao({ chave: chaveLigacao(l), fator: fatorTexto(l.fator as number) })} aria-label={`Alterar fator de ${rotulo}`}>Alterar fator</button>
              )}
              <button type="button" disabled={ocupado} onClick={() => desfazer(l)} aria-label={`Desligar ${rotulo}`}>Desligar</button>
              {sel && (
                <span className="livro-filtros">
                  <label>Quantas unidades do insumo vêm em 1 {un} da nota
                    <input inputMode="decimal" value={sel.fator} onChange={(e) => setEdicao({ ...sel, fator: e.target.value })} aria-label={`Novo fator de ${rotulo}`} />
                  </label>
                  <button type="button" disabled={!novoOk || ocupado} onClick={() => void salvarFator(l, novo)}>Salvar fator</button>
                  <button type="button" onClick={() => setEdicao(null)}>Cancelar</button>
                </span>
              )}
            </li>
          )
        })}
      </ul>
    </section>
  )
}

const POR: Record<UnidadeRendimento, { mult: number; un: string }> = { g: { mult: 1000, un: 'kg' }, mL: { mult: 1000, un: 'L' }, un: { mult: 1, un: 'un' } }

function SecaoPreparos({ rid, preparos, insumos, custos, onAviso, onMudou }: Comum & { preparos: Preparo[]; insumos: Insumo[]; custos: CustoFicha[] }) {
  const [edicao, setEdicao] = useState<{ id?: string; nome: string; rendimento: string; unidade: UnidadeRendimento } | null>(null)
  const preparoEmEdicao = preparos.find((p) => p.id === edicao?.id)

  async function gravar() {
    if (!edicao) return
    const rend = num(edicao.rendimento)
    if (!edicao.nome.trim() || !(rend > 0)) return onAviso({ ok: false, texto: 'Informe o nome e o rendimento do preparo.' })
    const r = await salvarPreparo(rid, { id: edicao.id, nome: edicao.nome, rendimento: rend, unidadeRendimento: edicao.unidade })
    if (r.error) return onAviso({ ok: false, texto: mensagemFicha(r.error) })
    onAviso({ ok: true, texto: 'Preparo salvo.' })
    setEdicao(r.data?.id ? { ...edicao, id: r.data.id } : edicao.id ? edicao : null)
    onMudou()
  }

  async function gravarLinhas(id: string, linhas: LinhaReceita[]) {
    const r = await salvarLinhas(rid, { preparoId: id }, linhas)
    onAviso(r.error ? { ok: false, texto: mensagemFicha(r.error) } : { ok: true, texto: 'Receita salva.' })
    onMudou()
  }

  return (
    <section aria-label="Preparos" className="cfg-secao">
      <h2>Preparos</h2>
      {preparos.length === 0 && <p className="muted">Nenhum preparo cadastrado.</p>}
      <ul className="cfg-lista">
        {preparos.map((p) => {
          const c = custos.find((x) => x.tipo === 'preparo' && x.id === p.id)
          const f = POR[p.unidade_rendimento]
          return (
            <li key={p.id} className={p.ativo ? undefined : 'cfg-inativa'}>
              <strong>{p.nome}</strong>
              <span className="muted">rende {String(p.rendimento).replace('.', ',')} {p.unidade_rendimento}</span>
              {c && c.custo !== null
                ? <span>{formatBRL(Math.round(c.custo * f.mult))} por {f.un}{c.completo ? '' : ' (incompleto)'}</span>
                : <span className="muted">sem receita</span>}
              <button type="button" onClick={() => setEdicao({ id: p.id, nome: p.nome, rendimento: String(p.rendimento).replace('.', ','), unidade: p.unidade_rendimento })} aria-label={`Editar ${p.nome}`}>Editar</button>
            </li>
          )
        })}
      </ul>
      {edicao ? (
        <div>
          <div className="livro-filtros">
            <label>Nome do preparo
              <input value={edicao.nome} onChange={(e) => setEdicao({ ...edicao, nome: e.target.value })} />
            </label>
            <label>Rendimento
              <input inputMode="decimal" value={edicao.rendimento} onChange={(e) => setEdicao({ ...edicao, rendimento: e.target.value })} />
            </label>
            <label>Unidade do rendimento
              <select value={edicao.unidade} onChange={(e) => setEdicao({ ...edicao, unidade: e.target.value as UnidadeRendimento })}>
                <option value="g">g</option><option value="mL">mL</option><option value="un">un</option>
              </select>
            </label>
            <button type="button" onClick={() => void gravar()}>Salvar preparo</button>
            <button type="button" onClick={() => setEdicao(null)}>Fechar</button>
          </div>
          {edicao.id && preparoEmEdicao ? (
            <EditorReceita
              key={`${edicao.id}|${JSON.stringify(preparoEmEdicao.linhas)}`}
              insumos={insumos} preparos={preparos} custos={custos} linhas={preparoEmEdicao.linhas}
              excluirPreparoId={edicao.id} onSalvar={(l) => gravarLinhas(edicao.id as string, l)}
            />
          ) : <p className="muted">Salve o preparo para montar a receita.</p>}
        </div>
      ) : <button type="button" onClick={() => setEdicao({ nome: '', rendimento: '', unidade: 'g' })}>Novo preparo</button>}
    </section>
  )
}
