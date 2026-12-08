import { useCallback, useEffect, useState, type FormEvent } from 'react'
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
}
const ERRO_PADRAO = 'Não foi possível concluir agora. Verifique a conexão e tente de novo.'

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

type Chamar = (body: Record<string, unknown>, sucesso: string) => Promise<boolean>

export default function Equipe() {
  const { user, current } = useSession()
  const rid = current?.restaurantId
  const papel = current?.role ?? null
  const [membros, setMembros] = useState<Membro[] | null>(null)
  const [codigo, setCodigo] = useState('')
  const [falhou, setFalhou] = useState(false)
  const [aviso, setAviso] = useState('')
  const [erro, setErro] = useState('')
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

  const chamar: Chamar = async (body, sucesso) => {
    setErro('')
    setAviso('')
    const sb = getSupabase()
    if (!sb) return false
    try {
      const { error } = await sb.functions.invoke('staff-admin', { body })
      if (error) {
        const code = await codigoDoErro(error)
        setErro(ERROS[code] ?? ERRO_PADRAO)
        return false
      }
    } catch {
      setErro(ERRO_PADRAO)
      return false
    }
    setAviso(sucesso)
    await carregar()
    return true
  }

  const copiar = async () => {
    try {
      await navigator.clipboard.writeText(codigo)
      setAviso('Código copiado.')
    } catch {
      setErro('Não foi possível copiar. Selecione o código e copie à mão.')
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
      onAbrir={() => setAberto(aberto === m.id ? null : m.id)}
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
        </section>
      )}

      <div aria-live="polite">
        {erro && <p className="erro" role="alert">{erro}</p>}
        {aviso && <p className="ok" role="status">{aviso}</p>}
      </div>

      {form && <NovoMembro papel={papel} rid={rid ?? ''} chamar={chamar} onFeito={() => setForm(false)} />}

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

function Linha({ m, euMesmo, papel, aberto, onAbrir, chamar }: {
  m: Membro
  euMesmo: boolean
  papel: Role | null
  aberto: boolean
  onAbrir: () => void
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
  const opcoesFuncao = funcoesOferecidas(papel).filter((r) => isPinRole(r) === isPinRole(m.role))
  if (!opcoesFuncao.includes(m.role)) opcoesFuncao.unshift(m.role)
  const podeTrocar = !euMesmo && opcoesFuncao.length > 1

  const salvar = async (e: FormEvent) => {
    e.preventDefault()
    if (!nome.trim()) return setLocal('Informe o nome.')
    setLocal('')
    const body: Record<string, unknown> = { action: 'update', memberId: m.id, name: nome.trim(), phone: fone.trim() || null }
    if (podeTrocar && funcao !== m.role) body.role = funcao
    await chamar(body, 'Alterações salvas.')
  }
  const definirPin = async (e: FormEvent) => {
    e.preventDefault()
    const msg = pinErro(pin, pin2)
    if (msg) return setLocal(msg)
    setLocal('')
    if (await chamar({ action: 'update', memberId: m.id, pin }, 'PIN atualizado.')) {
      setPin('')
      setPin2('')
    }
  }
  const ativar = async (ativo: boolean) => {
    setConfirmando(false)
    await chamar({ action: 'update', memberId: m.id, active: ativo }, ativo ? 'Pessoa reativada.' : 'Pessoa desativada.')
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
        <div className="pessoa-painel">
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
            <button type="submit" className="btn">Salvar</button>
          </form>
          {isPinRole(m.role) && (
            <form onSubmit={(e) => void definirPin(e)}>
              <label>Novo PIN<input aria-label="Novo PIN" inputMode="numeric" autoComplete="off" maxLength={6} value={pin} onChange={(e) => setPin(e.target.value)} /></label>
              <label>Repita o novo PIN<input aria-label="Repita o novo PIN" inputMode="numeric" autoComplete="off" maxLength={6} value={pin2} onChange={(e) => setPin2(e.target.value)} /></label>
              <button type="submit" className="btn-line">Definir PIN</button>
            </form>
          )}
          {local && <p className="erro" role="alert">{local}</p>}
          {!euMesmo && (m.active ? (
            confirmando ? (
              <div className="confirma">
                <p>Desativar {m.name}? A pessoa perde o acesso na hora.</p>
                <div className="acoes">
                  <button type="button" className="btn perigo" onClick={() => void ativar(false)}>Sim, desativar</button>
                  <button type="button" className="btn-line" onClick={() => setConfirmando(false)}>Cancelar</button>
                </div>
              </div>
            ) : (
              <button type="button" className="btn-line perigo-txt" onClick={() => setConfirmando(true)}>Desativar</button>
            )
          ) : (
            <button type="button" className="btn-line" onClick={() => void ativar(true)}>Reativar</button>
          ))}
        </div>
      )}
    </li>
  )
}

function NovoMembro({ papel, rid, chamar, onFeito }: { papel: Role | null; rid: string; chamar: Chamar; onFeito: () => void }) {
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
    const ok = await chamar(body, porPin ? 'Pessoa cadastrada. Passe o PIN a ela em mãos.' : 'Pessoa cadastrada. Ela recebe um convite por e-mail.')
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
          <label>PIN de 6 dígitos<input inputMode="numeric" autoComplete="off" maxLength={6} value={pin} onChange={(e) => setPin(e.target.value)} /></label>
          <label>Repita o PIN<input inputMode="numeric" autoComplete="off" maxLength={6} value={pin2} onChange={(e) => setPin2(e.target.value)} /></label>
        </>
      ) : (
        <label>E-mail<input type="email" autoComplete="off" value={email} onChange={(e) => setEmail(e.target.value)} /></label>
      )}
      {local && <p className="erro" role="alert">{local}</p>}
      <button type="submit" className="btn">Cadastrar</button>
    </form>
  )
}
