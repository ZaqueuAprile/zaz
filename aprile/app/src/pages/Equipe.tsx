import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react'
import { funcoesOferecidas, isPinRole, podeGerir, ROLE_LABEL, type Role } from '../lib/can'
import { useSession } from '../lib/session-context'
import { getSupabase } from '../lib/supabase'

interface Membro {
  id: string
  user_id: string | null
  role: Role
  name: string
  phone: string | null
  email: string | null
  active: boolean
}

const ERROS: Record<string, string> = {
  forbidden: 'Você não tem permissão para fazer essa alteração.',
  own_role: 'Você não pode mudar a sua própria função.',
  self_change: 'Você não pode desativar o seu próprio acesso.',
  already_member: 'Essa pessoa já faz parte da equipe deste restaurante.',
  invalid_email: 'E-mail inválido. Confira e tente de novo.',
  email_required: 'Informe o e-mail da pessoa.',
  pin_not_allowed: 'Esta função entra por e-mail, não por PIN.',
  pin_required: 'Informe um PIN de 6 dígitos.',
  role_kind_change: 'Não dá para trocar entre funções de PIN (Atendente, Cozinha) e de e-mail. Cadastre a pessoa de novo na função desejada.',
  invalid_pin: 'O PIN precisa ter exatamente 6 dígitos, sem sequências óbvias como 123456 ou 111111.',
  invalid_name: 'Informe o nome.',
  unauthorized: 'Sua sessão expirou. Entre de novo.',
  not_found: 'Essa pessoa não foi encontrada. Atualize a página.',
  invalid_request: 'Pedido inválido. Atualize a página e tente de novo.',
  invalid_action: 'Pedido inválido. Atualize a página e tente de novo.',
  invalid_restaurant: 'Restaurante inválido. Atualize a página e tente de novo.',
  invalid_role: 'Função inválida. Escolha uma das opções da lista.',
  invalid_phone: 'Telefone inválido. Confira e tente de novo.',
  invalid_member: 'Pessoa inválida. Atualize a página e tente de novo.',
  invalid_active: 'Pedido inválido. Atualize a página e tente de novo.',
  nothing_to_update: 'Não há nada para alterar.',
}
const ERRO_DESCONHECIDO = 'Não foi possível concluir agora. Tente de novo em instantes.'
const ERRO_REDE = 'Sem conexão com o servidor. Verifique a internet e tente de novo.'

async function codigoDoErro(error: unknown): Promise<string> {
  try {
    const ctx = (error as { context?: { json?: () => Promise<{ error?: string }> } }).context
    const body = await ctx?.json?.()
    return body?.error ?? ''
  } catch {
    return ''
  }
}

const PIN = /^\d{6}$/
const pinErro = (pin: string, rep: string): string | null => {
  if (!PIN.test(pin)) return 'O PIN precisa ter exatamente 6 dígitos.'
  if (pin !== rep) return 'Os PINs não conferem.'
  return null
}

/** `onde` recebe o erro; a confirmação vai para `ondeOk` (por padrão o mesmo lugar, e a página no caso do formulário que fecha). */
type Chamar = (onde: string, body: Record<string, unknown>, sucesso: string, ondeOk?: string) => Promise<boolean>

interface Msg { onde: string; erro: boolean; texto: string }

function Mensagem({ msg, onde }: { msg: Msg | null; onde: string }) {
  if (!msg || msg.onde !== onde) return null
  return msg.erro ? <p className="erro" role="alert">{msg.texto}</p> : <p className="ok" role="status">{msg.texto}</p>
}

export default function Equipe() {
  const { user, current } = useSession()
  const rid = current?.restaurantId
  const papel = current?.role ?? null
  const [membros, setMembros] = useState<Membro[] | null>(null)
  const [codigo, setCodigo] = useState('')
  const [falhou, setFalhou] = useState(false)
  const [msg, setMsg] = useState<Msg | null>(null)
  const [ocupado, setOcupado] = useState(false)
  const ocupadoRef = useRef(false)
  const [form, setForm] = useState(false)
  const [aberto, setAberto] = useState<string | null>(null)
  const [verDesativados, setVerDesativados] = useState(false)

  const carregar = useCallback(async () => {
    const sb = getSupabase()
    if (!sb || !rid) return
    try {
      const [m, r] = await Promise.all([
        sb.from('members_public').select('id, user_id, role, name, phone, email, active').eq('restaurant_id', rid).order('name'),
        sb.from('restaurants').select('code').eq('id', rid),
      ])
      if (m.error || r.error) throw m.error ?? r.error
      setMembros((m.data ?? []) as Membro[])
      setCodigo(((r.data ?? []) as Array<{ code: string }>)[0]?.code ?? '')
      setFalhou(false)
    } catch {
      setFalhou(true)
    }
  }, [rid])

  useEffect(() => {
    queueMicrotask(() => void carregar())
  }, [carregar])

  const chamar: Chamar = async (onde, body, sucesso, ondeOk) => {
    if (ocupadoRef.current) return false
    ocupadoRef.current = true
    setOcupado(true)
    setMsg(null)
    try {
      const sb = getSupabase()
      if (!sb) return false
      try {
        const { error } = await sb.functions.invoke('staff-admin', { body })
        if (error) {
          const code = await codigoDoErro(error)
          const temResposta = typeof (error as { context?: { json?: unknown } }).context?.json === 'function'
          setMsg({ onde, erro: true, texto: ERROS[code] ?? (temResposta ? ERRO_DESCONHECIDO : ERRO_REDE) })
          return false
        }
      } catch {
        setMsg({ onde, erro: true, texto: ERRO_REDE })
        return false
      }
      // O formulário de cadastro fecha ao dar certo; a confirmação fica na página.
      setMsg({ onde: ondeOk ?? (onde === 'novo' ? 'pagina' : onde), erro: false, texto: sucesso })
      await carregar()
      return true
    } finally {
      ocupadoRef.current = false
      setOcupado(false)
    }
  }

  const copiar = async () => {
    try {
      await navigator.clipboard.writeText(codigo)
      setMsg({ onde: 'codigo', erro: false, texto: 'Código copiado.' })
    } catch {
      setMsg({ onde: 'codigo', erro: true, texto: 'Não foi possível copiar. Selecione o código e copie à mão.' })
    }
  }

  const ativos = (membros ?? []).filter((m) => m.active)
  const inativos = (membros ?? []).filter((m) => !m.active)
  // Quem não gere ninguém (ex.: gerente olhando a dona) só vê a linha, sem ações.
  const linha = (m: Membro) => (
    <Linha
      key={m.id}
      m={m}
      euMesmo={!!user && m.user_id === user.id}
      papel={papel}
      aberto={aberto === m.id}
      ocupado={ocupado}
      msg={msg}
      onAbrir={() => setAberto(aberto === m.id ? null : m.id)}
      onFechar={() => setAberto(null)}
      chamar={chamar}
    />
  )

  return (
    <>
      <div className="head">
        <div>
          <h1>Equipe</h1>
          <p>Quem tem acesso ao Hub e como entra.</p>
        </div>
        <button type="button" className="btn" onClick={() => setForm(!form)} aria-expanded={form}>Adicionar pessoa</button>
      </div>

      {codigo && (
        <section className="card codigo" aria-label="Código do restaurante">
          <span className="muted">Código do restaurante</span>
          <div className="codigo-linha">
            <strong className="codigo-valor">{codigo}</strong>
            <button type="button" className="btn-line" onClick={() => void copiar()}>Copiar</button>
          </div>
          <p className="muted">A equipe usa este código, com o PIN pessoal, para entrar no tablet ou celular compartilhado.</p>
          <Mensagem msg={msg} onde="codigo" />
        </section>
      )}

      {form && <NovoMembro papel={papel} rid={rid ?? ''} chamar={chamar} ocupado={ocupado} msg={msg} onFeito={() => setForm(false)} />}
      <Mensagem msg={msg} onde="pagina" />

      {falhou && <p className="erro">Não foi possível carregar a equipe. <button type="button" className="link" onClick={() => void carregar()}>Tentar de novo</button></p>}
      {membros === null && !falhou && <p className="muted">Carregando...</p>}

      {membros && (
        <ul className="lista">{ativos.map(linha)}</ul>
      )}

      {inativos.length > 0 && (
        <div className="desativados">
          <button type="button" className="link" aria-expanded={verDesativados} onClick={() => setVerDesativados(!verDesativados)}>
            Desativados ({inativos.length})
          </button>
          {verDesativados && <ul className="lista">{inativos.map(linha)}</ul>}
        </div>
      )}
    </>
  )
}

function Linha({ m, euMesmo, papel, aberto, ocupado, msg, onAbrir, onFechar, chamar }: {
  m: Membro
  euMesmo: boolean
  papel: Role | null
  aberto: boolean
  ocupado: boolean
  msg: Msg | null
  onAbrir: () => void
  onFechar: () => void
  chamar: Chamar
}) {
  const gere = podeGerir(papel, m.role)
  const [nome, setNome] = useState(m.name)
  const [fone, setFone] = useState(m.phone ?? '')
  const [funcao, setFuncao] = useState<Role>(m.role)
  const [pin, setPin] = useState('')
  const [pin2, setPin2] = useState('')
  const [confirmando, setConfirmando] = useState(false)
  const [local, setLocal] = useState('')
  const painel = useRef<HTMLDivElement>(null)
  const cancelar = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    if (aberto) painel.current?.focus()
  }, [aberto])
  useEffect(() => {
    if (confirmando) cancelar.current?.focus()
  }, [confirmando])
  const opcoesFuncao = funcoesOferecidas(papel).filter((r) => isPinRole(r) === isPinRole(m.role))
  if (!opcoesFuncao.includes(m.role)) opcoesFuncao.unshift(m.role)
  const podeTrocar = !euMesmo && opcoesFuncao.length > 1

  const salvar = async (e: FormEvent) => {
    e.preventDefault()
    if (!nome.trim()) return setLocal('Informe o nome.')
    setLocal('')
    const body: Record<string, unknown> = { action: 'update', memberId: m.id, name: nome.trim(), phone: fone.trim() || null }
    if (podeTrocar && funcao !== m.role) body.role = funcao
    await chamar(m.id, body, 'Alterações salvas.')
  }
  const definirPin = async (e: FormEvent) => {
    e.preventDefault()
    const msg = pinErro(pin, pin2)
    if (msg) return setLocal(msg)
    setLocal('')
    if (await chamar(m.id, { action: 'update', memberId: m.id, pin }, 'PIN atualizado.')) {
      setPin('')
      setPin2('')
    }
  }
  const ativar = async (ativo: boolean) => {
    setConfirmando(false)
    if (await chamar(m.id, { action: 'update', memberId: m.id, active: ativo }, ativo ? `${m.name} foi reativada.` : `${m.name} foi desativada.`, 'pagina')) onFechar()
  }

  return (
    <li className={`pessoa${m.active ? '' : ' inativa'}`}>
      <div className="pessoa-topo">
        <span className="av" aria-hidden="true">{m.name.split(/\s+/).map((x) => x[0]).slice(0, 2).join('').toUpperCase()}</span>
        <span className="grow">
          <b>{m.name}{euMesmo && <span className="voce"> (você)</span>}</b>
          <small>{isPinRole(m.role) ? 'Entra com PIN' : m.email ?? 'Entra por e-mail'}{m.phone ? ` · ${m.phone}` : ''}</small>
        </span>
        <span className="pessoa-fim">
          <span className={`pill${m.active ? ' ok' : ''}`}>{ROLE_LABEL[m.role]}</span>
          {gere && (
            <button type="button" className="btn-line" aria-expanded={aberto} aria-label={`Editar ${m.name}`} onClick={onAbrir}>Editar</button>
          )}
        </span>
      </div>
      {gere && aberto && (
        <div className="pessoa-painel" ref={painel} tabIndex={-1} aria-label={`Editar ${m.name}`} role="group">
          <form onSubmit={(e) => void salvar(e)}>
            <label>Nome<input aria-label={`Nome de ${m.name}`} value={nome} onChange={(e) => setNome(e.target.value)} /></label>
            <label>Telefone (opcional)<input aria-label={`Telefone de ${m.name}`} type="tel" value={fone} onChange={(e) => setFone(e.target.value)} /></label>
            {podeTrocar && (
              <label>Função
                <select aria-label={`Função de ${m.name}`} value={funcao} onChange={(e) => setFuncao(e.target.value as Role)}>
                  {opcoesFuncao.map((r) => <option key={r} value={r}>{ROLE_LABEL[r]}</option>)}
                </select>
              </label>
            )}
            <button type="submit" className="btn" disabled={ocupado}>{ocupado ? 'Salvando…' : 'Salvar'}</button>
          </form>
          {isPinRole(m.role) && (
            <form onSubmit={(e) => void definirPin(e)}>
              <label>Novo PIN<input type="password" aria-label="Novo PIN" inputMode="numeric" autoComplete="off" maxLength={6} value={pin} onChange={(e) => setPin(e.target.value)} /></label>
              <label>Repita o novo PIN<input type="password" aria-label="Repita o novo PIN" inputMode="numeric" autoComplete="off" maxLength={6} value={pin2} onChange={(e) => setPin2(e.target.value)} /></label>
              <button type="submit" className="btn-line" disabled={ocupado}>{ocupado ? 'Salvando…' : 'Definir PIN'}</button>
            </form>
          )}
          {local && <p className="erro" role="alert">{local}</p>}
          <Mensagem msg={msg} onde={m.id} />
          {!euMesmo && (m.active ? (
            confirmando ? (
              <div className="confirma" role="alertdialog" aria-label={`Confirmar desativação de ${m.name}`}>
                <p>Desativar {m.name}? A pessoa perde o acesso na hora.</p>
                <div className="acoes">
                  <button type="button" className="btn perigo" disabled={ocupado} onClick={() => void ativar(false)}>{ocupado ? 'Salvando…' : 'Sim, desativar'}</button>
                  <button type="button" className="btn-line" ref={cancelar} onClick={() => setConfirmando(false)}>Cancelar</button>
                </div>
              </div>
            ) : (
              <button type="button" className="btn-line perigo-txt" disabled={ocupado} onClick={() => setConfirmando(true)}>Desativar</button>
            )
          ) : (
            <button type="button" className="btn-line" disabled={ocupado} onClick={() => void ativar(true)}>{ocupado ? 'Salvando…' : 'Reativar'}</button>
          ))}
        </div>
      )}
    </li>
  )
}

function NovoMembro({ papel, rid, chamar, ocupado, msg, onFeito }: { papel: Role | null; rid: string; chamar: Chamar; ocupado: boolean; msg: Msg | null; onFeito: () => void }) {
  const opcoes = funcoesOferecidas(papel)
  const [nome, setNome] = useState('')
  const [fone, setFone] = useState('')
  const [funcao, setFuncao] = useState<Role>(opcoes[0] ?? 'atendente')
  const [email, setEmail] = useState('')
  const [pin, setPin] = useState('')
  const [pin2, setPin2] = useState('')
  const [local, setLocal] = useState('')
  const porPin = isPinRole(funcao)

  const enviar = async (e: FormEvent) => {
    e.preventDefault()
    if (!nome.trim()) return setLocal('Informe o nome.')
    const body: Record<string, unknown> = { action: 'create', restaurantId: rid, name: nome.trim(), phone: fone.trim() || null, role: funcao }
    if (porPin) {
      const msg = pinErro(pin, pin2)
      if (msg) return setLocal(msg)
      body.pin = pin
    } else {
      if (!email.trim()) return setLocal('Informe o e-mail da pessoa.')
      body.email = email.trim()
    }
    setLocal('')
    const ok = await chamar('novo', body, porPin ? 'Pessoa cadastrada. Passe o PIN a ela em mãos.' : 'Pessoa cadastrada. Ela recebe um convite por e-mail.')
    if (ok) onFeito()
  }

  return (
    <form className="card novo" onSubmit={(e) => void enviar(e)}>
      <h2>Adicionar pessoa</h2>
      <label>Nome<input value={nome} onChange={(e) => setNome(e.target.value)} autoComplete="off" /></label>
      <label>Telefone (opcional)<input type="tel" value={fone} onChange={(e) => setFone(e.target.value)} /></label>
      <label>Função
        <select value={funcao} onChange={(e) => setFuncao(e.target.value as Role)}>
          {opcoes.map((r) => <option key={r} value={r}>{ROLE_LABEL[r]}</option>)}
        </select>
      </label>
      {porPin ? (
        <>
          <label>PIN de 6 dígitos<input type="password" inputMode="numeric" autoComplete="off" maxLength={6} value={pin} onChange={(e) => setPin(e.target.value)} /></label>
          <label>Repita o PIN<input type="password" inputMode="numeric" autoComplete="off" maxLength={6} value={pin2} onChange={(e) => setPin2(e.target.value)} /></label>
        </>
      ) : (
        <label>E-mail<input type="email" autoComplete="off" value={email} onChange={(e) => setEmail(e.target.value)} /></label>
      )}
      {local && <p className="erro" role="alert">{local}</p>}
      <Mensagem msg={msg} onde="novo" />
      <button type="submit" className="btn" disabled={ocupado}>{ocupado ? 'Salvando…' : 'Cadastrar'}</button>
    </form>
  )
}
