import { useEffect, useState } from 'react'
import {
  atualizarConta, atualizarRecorrencia, atualizarSocio, config as carregarConfig, contas as carregarContas, mensagemErro,
  membrosAtivos, meses as carregarMeses, novaFolha, novoSocio, recorrencias as carregarRecorrencias, salvarConfig, salvarMes,
  socios as carregarSocios, desligarGrupo, gruposBot, ligarGrupo, type ErroApi, type GrupoBot,
} from '../../fin/api'
import {
  cnpjDoRestaurante, enviarCertificado, removerCertificado, salvarCnpj, statusCertificado, type StatusCertificado,
} from '../../fin/apiNfe'
import { DRE_GROUP_LABEL } from '../../fin/grupos'
import { hojeNoFuso, mesAtual, PADRAO_FUSO } from '../../fin/mes'
import { METAS_PADRAO, type Meta } from '../../fin/metas'
import { formatBRL, parseBRL } from '../../fin/money'
import { useSession } from '../../lib/session-context'

interface Socio { id: string; name: string; active: boolean }
interface Conta { id: string; parent_id: string | null; level: string; name: string; dre_group: string; affects_cash: boolean; sort: number; active: boolean }
interface Fixa { id: string; description: string; amount_cents: number; due_day: number; active: boolean }
interface Cfg { gerente_liberada?: boolean; metas?: Record<string, Meta>; opening_balance_cents?: number; opening_balance_on?: string | null }
interface Carga { chave: string; falhou: boolean; socios: Socio[]; contas: Conta[]; fixas: Fixa[]; cfg: Cfg | null }
type Aviso = { ok: boolean; texto: string } | null

const NOME_META: Record<string, string> = {
  cmv: 'CMV', cmo: 'CMO', aluguel: 'Aluguel', utilidades: 'Utilidades', marketing: 'Marketing', administrativas: 'Administrativas',
  manutencao: 'Manutenção', impostos: 'Impostos', tarifas: 'Tarifas', lucro: 'Lucro',
}
const ORDEM_GRUPOS = Object.keys(DRE_GROUP_LABEL)
const MSG_SALVO = 'Salvo.'
const reais = (cents: number) => formatBRL(cents).replace('R$ ', '')

function MostraAviso({ aviso }: { aviso: Aviso }) {
  if (!aviso) return null
  return aviso.ok ? <p className="ok" role="status">{aviso.texto}</p> : <p className="erro" role="alert">{aviso.texto}</p>
}
const falha = (e: ErroApi | null) => ({ ok: false, texto: mensagemErro(e) })

export default function Configurar({ rid, timezone = PADRAO_FUSO }: { rid: string; timezone?: string }) {
  const [carga, setCarga] = useState<Carga | null>(null)
  const [recarga, setRecarga] = useState(0)
  const { current } = useSession()
  const chave = `${rid}|${recarga}`

  useEffect(() => {
    let vivo = true
    void (async () => {
      const [s, ct, cf, fx] = await Promise.all([carregarSocios(rid), carregarContas(rid), carregarConfig(rid), carregarRecorrencias(rid)])
      if (!vivo) return
      setCarga({
        chave, falhou: [s, ct, cf, fx].some((r) => r.error),
        socios: (s.data as Socio[] | null) ?? [], contas: (ct.data as Conta[] | null) ?? [],
        fixas: ((fx.data as Fixa[] | null) ?? []).map((f) => ({ ...f, amount_cents: Number(f.amount_cents) })),
        cfg: cf.data as Cfg | null,
      })
    })()
    return () => { vivo = false }
  }, [rid, chave])

  const recarregar = () => setRecarga((n) => n + 1)
  if (!carga) return <p className="muted">Carregando...</p>
  if (carga.falhou) return <p className="erro" role="alert">Não foi possível carregar as configurações.</p>

  return (
    <div className="configurar">
      <SecaoSocios rid={rid} socios={carga.socios} contas={carga.contas} recarregar={recarregar} />
      <SecaoPlano rid={rid} contas={carga.contas} recarregar={recarregar} />
      <SecaoMetas rid={rid} cfg={carga.cfg} />
      <SecaoFixas fixas={carga.fixas} recarregar={recarregar} />
      <SecaoSaldo rid={rid} cfg={carga.cfg} />
      <SecaoMes rid={rid} timezone={timezone} />
      <SecaoGerente rid={rid} cfg={carga.cfg} />
      <SecaoNotas rid={rid} timezone={timezone} suporte={current?.role === 'suporte'} />
      {current?.role === 'suporte' && <SecaoGrupo rid={rid} timezone={timezone} />}
    </div>
  )
}

function SecaoSocios({ rid, socios, contas, recarregar }: { rid: string; socios: Socio[]; contas: Conta[]; recarregar: () => void }) {
  const [novo, setNovo] = useState('')
  const [nomes, setNomes] = useState<Record<string, string>>({})
  const [aviso, setAviso] = useState<Aviso>(null)
  const [ocupado, setOcupado] = useState(false)
  const contaProLabore = contas.find((c) => c.level === 'conta' && c.dre_group === 'retirada' && c.name === 'Pró-labore')
    ?? contas.find((c) => c.level === 'conta' && c.dre_group === 'retirada')
  const folhaDe = (nome: string) =>
    contas.find((c) => c.level === 'folha' && c.parent_id === contaProLabore?.id && c.name === `Pró-labore ${nome}`)
  // Sócios ativos sem a folha de pró-labore: vem do banco, então sobrevive a recarregar a página.
  const semFolha = contaProLabore ? socios.filter((s) => s.active && !folhaDe(s.name)) : []

  async function criarFolha(nome: string) {
    if (!contaProLabore) return { data: null, error: { message: 'sem conta' } }
    const irmas = contas.filter((c) => c.parent_id === contaProLabore.id)
    return novaFolha({
      restaurant_id: rid, parent_id: contaProLabore.id, name: `Pró-labore ${nome}`, dre_group: contaProLabore.dre_group,
      affects_cash: contaProLabore.affects_cash, sort: Math.max(0, ...irmas.map((c) => c.sort)) + 1, partner_kind: 'pro_labore',
    })
  }

  async function adicionar() {
    const nome = novo.trim()
    if (!nome) return setAviso({ ok: false, texto: 'Informe o nome do sócio.' })
    if (!contaProLabore) return setAviso({ ok: false, texto: 'Não achei a conta Pró-labore no plano de contas. O sócio não foi criado.' })
    setOcupado(true)
    const s = await novoSocio(rid, nome)
    if (s.error) { setOcupado(false); return setAviso(falha(s.error)) }
    const f = await criarFolha(nome)
    setOcupado(false)
    setNovo('')
    setAviso(f.error
      ? { ok: false, texto: `O sócio foi salvo, mas a folha Pró-labore ${nome} não foi criada.` }
      : { ok: true, texto: MSG_SALVO })
    recarregar()
  }

  async function tentarDeNovo(nome: string) {
    setOcupado(true)
    const f = await criarFolha(nome)
    setOcupado(false)
    if (f.error) return setAviso({ ok: false, texto: `A folha Pró-labore ${nome} ainda não foi criada. ${mensagemErro(f.error)}` })
    setAviso({ ok: true, texto: MSG_SALVO })
    recarregar()
  }

  async function mudar(s: Socio, patch: { name?: string; active?: boolean }) {
    const r = await atualizarSocio(s.id, patch)
    if (r.error) return setAviso(falha(r.error))
    const folha = patch.name && patch.name !== s.name ? folhaDe(s.name) : undefined
    if (folha && patch.name) {
      const r2 = await atualizarConta(folha.id, { name: `Pró-labore ${patch.name}` })
      if (r2.error) {
        setAviso({ ok: false, texto: `O nome do sócio foi salvo, mas a folha ${folha.name} não foi renomeada. Renomeie em Plano de contas.` })
        return recarregar()
      }
    }
    setAviso({ ok: true, texto: MSG_SALVO })
    recarregar()
  }

  return (
    <section aria-label="Sócios" className="cfg-secao">
      <h2>Sócios</h2>
      <form className="livro-filtros" onSubmit={(e) => { e.preventDefault(); void adicionar() }}>
        <label>Novo sócio<input value={novo} onChange={(e) => setNovo(e.target.value)} /></label>
        <button type="submit" disabled={ocupado}>Adicionar sócio</button>
      </form>
      {socios.length === 0 && <p className="muted">Nenhum sócio cadastrado.</p>}
      <ul className="cfg-lista">
        {socios.map((s) => (
          <li key={s.id}>
            <input aria-label={`Nome do sócio ${s.name}`} value={nomes[s.id] ?? s.name} onChange={(e) => setNomes((n) => ({ ...n, [s.id]: e.target.value }))} />
            <button type="button" onClick={() => void mudar(s, { name: (nomes[s.id] ?? s.name).trim() })} disabled={!(nomes[s.id] ?? s.name).trim()}>Salvar nome de {s.name}</button>
            <button type="button" onClick={() => void mudar(s, { active: !s.active })}>{s.active ? 'Desativar' : 'Reativar'} {s.name}</button>
            {!s.active && <span className="muted">Inativo</span>}
          </li>
        ))}
      </ul>
      {semFolha.map((s) => (
        <p key={s.id} className="erro" role="alert">
          A folha Pró-labore {s.name} ainda não foi criada.{' '}
          <button type="button" onClick={() => void tentarDeNovo(s.name)} disabled={ocupado}>Tentar criar a folha de {s.name} de novo</button>
        </p>
      ))}
      <MostraAviso aviso={aviso} />
    </section>
  )
}

function LinhaConta({ conta, tipo, onMudar }: { conta: Conta; tipo: 'conta' | 'folha'; onMudar: (id: string, patch: { name?: string; active?: boolean }) => void }) {
  const [nome, setNome] = useState(conta.name)
  return (
    <li className={conta.active ? undefined : 'cfg-inativa'}>
      <input aria-label={`Nome da ${tipo} ${conta.name}`} value={nome} onChange={(e) => setNome(e.target.value)} />
      <button type="button" disabled={!nome.trim() || nome.trim() === conta.name} onClick={() => onMudar(conta.id, { name: nome.trim() })}>Salvar nome da {tipo} {conta.name}</button>
      <button type="button" onClick={() => onMudar(conta.id, { active: !conta.active })}>{conta.active ? 'Esconder' : 'Mostrar'} {tipo} {conta.name}</button>
    </li>
  )
}

function SecaoPlano({ rid, contas, recarregar }: { rid: string; contas: Conta[]; recarregar: () => void }) {
  const [novas, setNovas] = useState<Record<string, string>>({})
  const [aviso, setAviso] = useState<Aviso>(null)

  async function mudar(id: string, patch: { name?: string; active?: boolean }) {
    const r = await atualizarConta(id, patch)
    if (r.error) return setAviso(falha(r.error))
    setAviso({ ok: true, texto: MSG_SALVO })
    recarregar()
  }
  async function adicionar(conta: Conta) {
    const nome = (novas[conta.id] ?? '').trim()
    if (!nome) return setAviso({ ok: false, texto: 'Informe o nome da folha.' })
    const irmas = contas.filter((c) => c.parent_id === conta.id)
    const r = await novaFolha({
      restaurant_id: rid, parent_id: conta.id, name: nome, dre_group: conta.dre_group, affects_cash: conta.affects_cash,
      sort: Math.max(0, ...irmas.map((c) => c.sort)) + 1,
    })
    if (r.error) return setAviso(falha(r.error))
    setNovas((n) => ({ ...n, [conta.id]: '' }))
    setAviso({ ok: true, texto: MSG_SALVO })
    recarregar()
  }

  return (
    <section aria-label="Plano de contas" className="cfg-secao">
      <h2>Plano de contas</h2>
      {ORDEM_GRUPOS.map((g) => {
        const doGrupo = contas.filter((c) => c.level === 'conta' && c.dre_group === g).sort((a, b) => a.sort - b.sort)
        if (!doGrupo.length) return null
        return (
          <div key={g}>
            <h3>{DRE_GROUP_LABEL[g as keyof typeof DRE_GROUP_LABEL]}</h3>
            {doGrupo.map((c) => (
              <div key={c.id} className="cfg-conta">
                <ul className="cfg-lista"><LinhaConta conta={c} tipo="conta" onMudar={(id, p) => void mudar(id, p)} /></ul>
                <ul className="cfg-lista cfg-folhas">
                  {contas.filter((f) => f.parent_id === c.id).sort((a, b) => a.sort - b.sort).map((f) => (
                    <LinhaConta key={f.id} conta={f} tipo="folha" onMudar={(id, p) => void mudar(id, p)} />
                  ))}
                </ul>
                <div className="livro-filtros">
                  <label>Nova folha em {c.name}<input value={novas[c.id] ?? ''} onChange={(e) => setNovas((n) => ({ ...n, [c.id]: e.target.value }))} /></label>
                  <button type="button" onClick={() => void adicionar(c)}>Adicionar folha em {c.name}</button>
                </div>
              </div>
            ))}
          </div>
        )
      })}
      <MostraAviso aviso={aviso} />
    </section>
  )
}

const numTexto = (n: number | null | undefined) => (n === null || n === undefined ? '' : String(n).replace('.', ','))

function SecaoMetas({ rid, cfg }: { rid: string; cfg: Cfg | null }) {
  const [vals, setVals] = useState<Record<string, [string, string]>>(() =>
    Object.fromEntries(Object.entries(METAS_PADRAO).map(([k, pad]) => {
      const m = cfg?.metas?.[k] ?? pad
      return [k, [numTexto(m[0]), numTexto(m[1])] as [string, string]]
    })),
  )
  const [aviso, setAviso] = useState<Aviso>(null)

  async function salvar() {
    const metas: Record<string, Meta> = { ...(cfg?.metas ?? {}) }
    for (const k of Object.keys(METAS_PADRAO)) {
      const par: Meta = [null, null]
      for (const i of [0, 1] as const) {
        const t = vals[k][i].trim()
        if (t === '') continue
        const n = Number(t.replace(',', '.'))
        if (!/^\d+([.,]\d+)?$/.test(t) || !Number.isFinite(n)) return setAviso({ ok: false, texto: `Em ${NOME_META[k]}, use só números.` })
        par[i] = n
      }
      if (par[0] !== null && par[1] !== null && par[0] > par[1]) return setAviso({ ok: false, texto: `Em ${NOME_META[k]}, o mínimo não pode ser maior que o máximo.` })
      metas[k] = par
    }
    const r = await salvarConfig(rid, { metas })
    setAviso(r.error ? falha(r.error) : { ok: true, texto: MSG_SALVO })
  }

  return (
    <section aria-label="Metas" className="cfg-secao">
      <h2>Metas</h2>
      <p className="muted">Faixa em % da receita. Deixe em branco para &quot;sem limite&quot;.</p>
      <div className="cfg-metas">
        {Object.keys(METAS_PADRAO).map((k) => (
          <div key={k} className="livro-filtros">
            <label>{NOME_META[k]} mínimo (%)<input inputMode="decimal" value={vals[k][0]} onChange={(e) => setVals((v) => ({ ...v, [k]: [e.target.value, v[k][1]] }))} /></label>
            <label>{NOME_META[k]} máximo (%)<input inputMode="decimal" value={vals[k][1]} onChange={(e) => setVals((v) => ({ ...v, [k]: [v[k][0], e.target.value] }))} /></label>
          </div>
        ))}
      </div>
      <button type="button" onClick={() => void salvar()}>Salvar metas</button>
      <MostraAviso aviso={aviso} />
    </section>
  )
}

function LinhaFixa({ f, onMudar, onAviso }: { f: Fixa; onMudar: (id: string, patch: Record<string, unknown>) => Promise<void>; onAviso: (a: Aviso) => void }) {
  const [desc, setDesc] = useState(f.description)
  const [valor, setValor] = useState(reais(f.amount_cents))
  const [dia, setDia] = useState(String(f.due_day))
  function salvar() {
    const cents = parseBRL(valor)
    const d = Number(dia)
    if (!desc.trim()) return onAviso({ ok: false, texto: 'Informe a descrição.' })
    if (cents === null || cents <= 0) return onAviso({ ok: false, texto: `Informe um valor válido para ${f.description}.` })
    if (!Number.isInteger(d) || d < 1 || d > 28) return onAviso({ ok: false, texto: 'O dia do vencimento vai de 1 a 28.' })
    void onMudar(f.id, { description: desc.trim(), amount_cents: cents, due_day: d })
  }
  return (
    <li className={f.active ? undefined : 'cfg-inativa'}>
      <input aria-label={`Descrição de ${f.description}`} value={desc} onChange={(e) => setDesc(e.target.value)} />
      <input aria-label={`Valor de ${f.description}`} inputMode="decimal" value={valor} onChange={(e) => setValor(e.target.value)} />
      <input aria-label={`Dia do vencimento de ${f.description}`} inputMode="numeric" value={dia} onChange={(e) => setDia(e.target.value)} />
      <button type="button" onClick={salvar}>Salvar {f.description}</button>
      <button type="button" onClick={() => void onMudar(f.id, { active: !f.active })}>{f.active ? 'Desativar' : 'Reativar'} {f.description}</button>
    </li>
  )
}

function SecaoFixas({ fixas, recarregar }: { fixas: Fixa[]; recarregar: () => void }) {
  const [aviso, setAviso] = useState<Aviso>(null)
  async function mudar(id: string, patch: Record<string, unknown>) {
    const r = await atualizarRecorrencia(id, patch)
    if (r.error) return setAviso(falha(r.error))
    setAviso({ ok: true, texto: MSG_SALVO })
    recarregar()
  }
  return (
    <section aria-label="Despesas fixas" className="cfg-secao">
      <h2>Despesas fixas</h2>
      {fixas.length === 0 && <p className="muted">Nenhuma despesa fixa. Crie uma em Lançar, marcando &quot;repetir todo mês&quot;.</p>}
      <ul className="cfg-lista">{fixas.map((f) => <LinhaFixa key={f.id} f={f} onMudar={mudar} onAviso={setAviso} />)}</ul>
      <MostraAviso aviso={aviso} />
    </section>
  )
}

function SecaoSaldo({ rid, cfg }: { rid: string; cfg: Cfg | null }) {
  const [valor, setValor] = useState(cfg?.opening_balance_on || cfg?.opening_balance_cents ? reais(Number(cfg?.opening_balance_cents ?? 0)) : '')
  const [data, setData] = useState(cfg?.opening_balance_on ?? '')
  const [aviso, setAviso] = useState<Aviso>(null)
  async function salvar() {
    const vazio = valor.trim() === ''
    const cents = vazio ? 0 : parseBRL(valor)
    if (cents === null) return setAviso({ ok: false, texto: 'Informe um valor válido.' })
    if (!vazio && !data) return setAviso({ ok: false, texto: 'Informe a data do saldo inicial.' })
    const r = await salvarConfig(rid, { opening_balance_cents: cents, opening_balance_on: vazio ? null : data })
    setAviso(r.error ? falha(r.error) : { ok: true, texto: MSG_SALVO })
  }
  return (
    <section aria-label="Saldo inicial" className="cfg-secao">
      <h2>Saldo inicial</h2>
      <div className="livro-filtros">
        <label>Valor do saldo inicial<input inputMode="decimal" value={valor} placeholder="0,00" onChange={(e) => setValor(e.target.value)} /></label>
        <label>Data do saldo inicial<input type="date" value={data} onChange={(e) => setData(e.target.value)} /></label>
      </div>
      <button type="button" onClick={() => void salvar()}>Salvar saldo inicial</button>
      <MostraAviso aviso={aviso} />
    </section>
  )
}

interface LinhaMes { staff_count: number | null; orders: number | null; ticket_salao_cents: number | null; ticket_delivery_cents: number | null }

function SecaoMes({ rid, timezone }: { rid: string; timezone: string }) {
  const [mes, setMes] = useState(() => mesAtual(timezone))
  const [pronto, setPronto] = useState<string | null>(null)
  const [f, setF] = useState({ staff: '', pedidos: '', salao: '', delivery: '' })
  const [aviso, setAviso] = useState<Aviso>(null)

  useEffect(() => {
    let vivo = true
    void (async () => {
      const [m, quem] = await Promise.all([carregarMeses(rid, mes, mes), membrosAtivos(rid)])
      if (!vivo) return
      const linha = ((m.data as LinhaMes[] | null) ?? [])[0]
      const equipe = quem.data?.length ?? 0
      const dinheiro = (c: number | null | undefined) => (c === null || c === undefined ? '' : reais(Number(c)))
      setF({
        staff: linha?.staff_count != null ? String(linha.staff_count) : equipe > 0 ? String(equipe) : '',
        pedidos: linha?.orders != null ? String(linha.orders) : '',
        salao: dinheiro(linha?.ticket_salao_cents), delivery: dinheiro(linha?.ticket_delivery_cents),
      })
      setPronto(mes)
      setAviso(m.error ? { ok: false, texto: 'Não foi possível carregar o mês.' } : null)
    })()
    return () => { vivo = false }
  }, [rid, mes])

  async function salvar() {
    const inteiro = (t: string) => (t.trim() === '' ? null : /^\d+$/.test(t.trim()) ? Number(t.trim()) : undefined)
    const dinheiro = (t: string) => (t.trim() === '' ? null : (() => { const c = parseBRL(t); return c === null || c < 0 ? undefined : c })())
    const staff = inteiro(f.staff), pedidos = inteiro(f.pedidos), salao = dinheiro(f.salao), delivery = dinheiro(f.delivery)
    if (staff === undefined || pedidos === undefined) return setAviso({ ok: false, texto: 'Funcionários e pedidos aceitam só números inteiros.' })
    if (salao === undefined || delivery === undefined) return setAviso({ ok: false, texto: 'Informe valores válidos para os tickets.' })
    const r = await salvarMes(rid, mes, { staff_count: staff, orders: pedidos, ticket_salao_cents: salao, ticket_delivery_cents: delivery })
    setAviso(r.error ? falha(r.error) : { ok: true, texto: MSG_SALVO })
  }

  return (
    <section aria-label="Mês" className="cfg-secao">
      <h2>Mês</h2>
      <div className="livro-filtros">
        <label>Mês<input type="month" value={mes.slice(0, 7)} onChange={(e) => e.target.value && setMes(`${e.target.value}-01`)} /></label>
        <label>Nº de funcionários<input inputMode="numeric" value={f.staff} disabled={pronto !== mes} onChange={(e) => setF({ ...f, staff: e.target.value })} /></label>
        <label>Pedidos<input inputMode="numeric" value={f.pedidos} disabled={pronto !== mes} onChange={(e) => setF({ ...f, pedidos: e.target.value })} /></label>
        <label>Ticket médio do salão<input inputMode="decimal" value={f.salao} disabled={pronto !== mes} onChange={(e) => setF({ ...f, salao: e.target.value })} /></label>
        <label>Ticket médio do delivery<input inputMode="decimal" value={f.delivery} disabled={pronto !== mes} onChange={(e) => setF({ ...f, delivery: e.target.value })} /></label>
      </div>
      <button type="button" disabled={pronto !== mes} onClick={() => void salvar()}>Salvar mês</button>
      <MostraAviso aviso={aviso} />
    </section>
  )
}

function SecaoGerente({ rid, cfg }: { rid: string; cfg: Cfg | null }) {
  const [liberada, setLiberada] = useState(!!cfg?.gerente_liberada)
  const [aviso, setAviso] = useState<Aviso>(null)
  async function salvar() {
    const r = await salvarConfig(rid, { gerente_liberada: liberada })
    setAviso(r.error ? falha(r.error) : { ok: true, texto: MSG_SALVO })
  }
  return (
    <section aria-label="Gerente" className="cfg-secao">
      <h2>Gerente</h2>
      <label className="cfg-check"><input type="checkbox" checked={liberada} onChange={(e) => setLiberada(e.target.checked)} />Liberar o financeiro para a gerente</label>
      <button type="button" onClick={() => void salvar()}>Salvar acesso da gerente</button>
      <MostraAviso aviso={aviso} />
    </section>
  )
}

function SecaoGrupo({ rid, timezone }: { rid: string; timezone: string }) {
  const [grupos, setGrupos] = useState<GrupoBot[] | null>(null)
  const [recarga, setRecarga] = useState(0)
  const [aviso, setAviso] = useState<Aviso>(null)
  const [ocupado, setOcupado] = useState(false)

  useEffect(() => {
    let vivo = true
    void (async () => {
      const r = await gruposBot()
      if (!vivo) return
      setGrupos(r.data ?? [])
      if (r.error) setAviso({ ok: false, texto: 'Não foi possível carregar os grupos.' })
    })()
    return () => { vivo = false }
  }, [rid, recarga])

  async function agir(acao: Promise<{ error: ErroApi | null }>) {
    setOcupado(true)
    const r = await acao
    setOcupado(false)
    setAviso(r.error ? falha(r.error) : null)
    if (!r.error) setRecarga((n) => n + 1)
  }
  const desde = (iso: string | null) => {
    if (!iso) return ''
    const [a, m, d] = hojeNoFuso(timezone, new Date(iso)).split('-')
    return `desde ${d}/${m}/${a}`
  }
  function desligar(g: GrupoBot) {
    if (window.confirm(`Desligar o grupo ${g.name || g.group_jid} deste restaurante?`)) void agir(desligarGrupo(g.group_jid))
  }

  const ligados = (grupos ?? []).filter((g) => g.restaurant_id === rid)
  const livres = (grupos ?? []).filter((g) => g.restaurant_id === null)
  return (
    <section aria-label="Grupo do WhatsApp" className="cfg-secao">
      <h2>Grupo do WhatsApp</h2>
      {grupos && ligados.length === 0 && livres.length === 0 &&
        <p className="muted">Nenhum grupo ainda. Adicione o número da Aprile ao grupo do financeiro e mande uma mensagem.</p>}
      {ligados.length > 0 && (
        <>
          <h3>Ligados a este restaurante</h3>
          <ul className="cfg-lista">
            {ligados.map((g) => (
              <li key={g.group_jid}>
                <span>{g.name || g.group_jid}</span> <span className="muted">{desde(g.linked_at)}</span>{' '}
                <button type="button" disabled={ocupado} onClick={() => desligar(g)}>Desligar</button>
              </li>
            ))}
          </ul>
        </>
      )}
      {livres.length > 0 && (
        <>
          <h3>Sem restaurante</h3>
          <ul className="cfg-lista">
            {livres.map((g) => (
              <li key={g.group_jid}>
                <span>{g.name || g.group_jid}</span>{' '}
                <button type="button" disabled={ocupado} onClick={() => void agir(ligarGrupo(g.group_jid, rid))}>Ligar a este restaurante</button>
              </li>
            ))}
          </ul>
        </>
      )}
      <MostraAviso aviso={aviso} />
    </section>
  )
}

const UFS = ['AC', 'AL', 'AP', 'AM', 'BA', 'CE', 'DF', 'ES', 'GO', 'MA', 'MT', 'MS', 'MG', 'PA', 'PB', 'PR', 'PE', 'PI', 'RJ', 'RN', 'RS', 'RO', 'RR', 'SC', 'SP', 'SE', 'TO']
const DIAS_AVISO_CERT = 30
const MSG_SEM_CNPJ = 'Cadastre o CNPJ do restaurante em Configurar.'

const cnpjBonito = (c: string) => {
  const d = c.replace(/\D/g, '')
  return d.length === 14 ? `${d.slice(0, 2)}.${d.slice(2, 5)}.${d.slice(5, 8)}/${d.slice(8, 12)}-${d.slice(12)}` : c
}
const dataBr = (d: string) => `${d.slice(8, 10)}/${d.slice(5, 7)}/${d.slice(0, 4)}`
const diasEntre = (de: string, ate: string) => Math.round((Date.parse(`${ate}T00:00:00Z`) - Date.parse(`${de}T00:00:00Z`)) / 86_400_000)
function quandoBusca(iso: string, timezone: string): string {
  const f = (tz: string) => new Intl.DateTimeFormat('pt-BR', { timeZone: tz, day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(new Date(iso))
  try { return f(timezone).replace(', ', ' ') } catch { return f(PADRAO_FUSO).replace(', ', ' ') }
}

function SecaoNotas({ rid, timezone, suporte }: { rid: string; timezone: string; suporte: boolean }) {
  const [cnpj, setCnpj] = useState<string | null | undefined>(undefined)
  const [uf, setUf] = useState('BA')
  const [campoCnpj, setCampoCnpj] = useState('')
  const [campoUf, setCampoUf] = useState('BA')
  const [status, setStatus] = useState<StatusCertificado | null>(null)
  const [arquivo, setArquivo] = useState<File | null>(null)
  const [senha, setSenha] = useState('')
  const [aviso, setAviso] = useState<Aviso>(null)
  const [ocupado, setOcupado] = useState(false)
  const [recarga, setRecarga] = useState(0)
  const [falhou, setFalhou] = useState(false)

  useEffect(() => {
    let vivo = true
    void (async () => {
      const [r, c, st] = await Promise.all([cnpjDoRestaurante(rid), carregarConfig(rid), statusCertificado(rid)])
      if (!vivo) return
      setFalhou(!!r.error || !!st.error)
      const digitos = (r.data?.cnpj ?? '').replace(/\D/g, '')
      const ufAtual = (c.data as { uf?: string } | null)?.uf || 'BA'
      setCnpj(digitos || null)
      setUf(ufAtual)
      setCampoCnpj(digitos ? cnpjBonito(digitos) : '')
      setCampoUf(ufAtual)
      setStatus(st.data)
    })()
    return () => { vivo = false }
  }, [rid, recarga])

  const recarregar = () => setRecarga((n) => n + 1)
  if (cnpj === undefined) return null
  if (falhou) {
    return (
      <section aria-label="Notas da SEFAZ" className="cfg-secao">
        <h2>Notas da SEFAZ</h2>
        <p className="erro" role="alert">Não foi possível carregar.</p>
        <button type="button" className="btn-line" onClick={() => { setCnpj(undefined); recarregar() }}>Tentar de novo</button>
      </section>
    )
  }

  async function gravarCnpj() {
    setOcupado(true)
    const r = await salvarCnpj(rid, campoCnpj, campoUf)
    setOcupado(false)
    if (r.error) {
      const invalido = r.error.message === 'cnpj_invalido' || r.error.message === 'uf_invalida'
      return setAviso({ ok: false, texto: invalido ? 'CNPJ ou UF inválidos.' : mensagemErro(r.error) })
    }
    setAviso({ ok: true, texto: MSG_SALVO })
    recarregar()
  }

  async function enviar() {
    if (!arquivo || !senha) return setAviso({ ok: false, texto: 'Escolha o arquivo e digite a senha.' })
    setOcupado(true)
    const r = await enviarCertificado(rid, arquivo, senha)
    setOcupado(false)
    setSenha('')
    if (r.error) return setAviso({ ok: false, texto: r.error.message || 'Não foi possível enviar. Tente de novo.' })
    setArquivo(null)
    setAviso({ ok: true, texto: 'Certificado salvo.' })
    recarregar()
  }

  async function remover() {
    if (!window.confirm('Remover o certificado? A busca automática de notas para.')) return
    setOcupado(true)
    const r = await removerCertificado(rid)
    setOcupado(false)
    if (r.error) return setAviso({ ok: false, texto: r.error.message || 'Não foi possível remover.' })
    setAviso({ ok: true, texto: 'Certificado removido.' })
    recarregar()
  }

  const hoje = hojeNoFuso(timezone)
  const dias = status?.valido_ate ? diasEntre(hoje, status.valido_ate) : null
  return (
    <section aria-label="Notas da SEFAZ" className="cfg-secao">
      <h2>Notas da SEFAZ</h2>
      {!cnpj && <p className="muted">{MSG_SEM_CNPJ}</p>}
      {suporte ? (
        <form className="livro-filtros" onSubmit={(e) => { e.preventDefault(); void gravarCnpj() }}>
          <label>CNPJ<input value={campoCnpj} onChange={(e) => setCampoCnpj(e.target.value)} inputMode="numeric" /></label>
          <label>UF
            <select value={campoUf} onChange={(e) => setCampoUf(e.target.value)}>{UFS.map((u) => <option key={u} value={u}>{u}</option>)}</select>
          </label>
          <button type="submit" disabled={ocupado}>Salvar CNPJ</button>
        </form>
      ) : cnpj ? <p>{`CNPJ ${cnpjBonito(cnpj)} · UF ${uf}`}</p> : <p className="muted">Peça à Aprile para cadastrar o CNPJ.</p>}
      {cnpj && (
        <>
          <h3>Certificado digital (A1)</h3>
          {status?.cnpj && (
            <div>
              <p>{`Titular: ${status.titular ?? ''}`}</p>
              <p>{`CNPJ do certificado: ${cnpjBonito(status.cnpj)}`}</p>
              {status.valido_ate && <p>{`Válido até ${dataBr(status.valido_ate)}`}</p>}
              {dias !== null && dias < 0 && status.valido_ate && <p className="erro" role="alert">{`Certificado vencido em ${dataBr(status.valido_ate)}. A busca está parada.`}</p>}
              {dias !== null && dias >= 0 && dias <= DIAS_AVISO_CERT && status.valido_ate && <p className="aviso" role="status">{`Certificado vence em ${dataBr(status.valido_ate)}`}</p>}
              <button type="button" className="btn-line perigo-txt" disabled={ocupado} onClick={() => void remover()}>Remover certificado</button>
              <p>{status.ultima_em ? `Última busca: ${quandoBusca(status.ultima_em, timezone)} — ${status.notas_ultima === 1 ? '1 nota nova' : `${status.notas_ultima} notas novas`}` : 'Nenhuma busca ainda'}</p>
              {status.ultimo_erro && <p className="erro">{status.ultimo_erro}</p>}
            </div>
          )}
          <form className="livro-filtros" onSubmit={(e) => { e.preventDefault(); void enviar() }}>
            <label>Certificado (.pfx ou .p12)
              <input type="file" accept=".pfx,.p12" onChange={(e) => setArquivo(e.target.files?.[0] ?? null)} />
            </label>
            <label>Senha do certificado
              <input type="password" value={senha} autoComplete="off" onChange={(e) => setSenha(e.target.value)} />
            </label>
            <button type="submit" disabled={ocupado}>Enviar certificado</button>
          </form>
        </>
      )}
      <MostraAviso aviso={aviso} />
    </section>
  )
}
