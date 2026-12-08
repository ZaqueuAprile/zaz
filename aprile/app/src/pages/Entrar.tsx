import { useEffect, useRef, useState, type FormEvent } from 'react'
import logo from '../../../logo.png'
import { chamarLoginPin, getSupabase, mensagemPin } from '../lib/supabase'

type Aba = 'email' | 'pin'
interface Pessoa { id: string; name: string }

export default function Entrar({ onEntrou }: { onEntrou?: () => void }) {
  const [aba, setAba] = useState<Aba>('email')
  const [erro, setErro] = useState('')
  const [busy, setBusy] = useState(false)
  const [email, setEmail] = useState('')
  const [senha, setSenha] = useState('')
  const [codigo, setCodigo] = useState('')
  const [pessoas, setPessoas] = useState<Pessoa[] | null>(null)
  const [pessoa, setPessoa] = useState('')
  const [pin, setPin] = useState('')
  const caixa = useRef<HTMLDivElement>(null)
  const primeira = useRef(true)
  useEffect(() => {
    if (primeira.current) {
      primeira.current = false
      return
    }
    caixa.current?.querySelector('input')?.focus()
  }, [aba])

  function trocar(a: Aba) {
    setAba(a)
    setErro('')
  }

  async function entrarEmail(e: FormEvent) {
    e.preventDefault()
    const sb = getSupabase()
    if (!sb) return
    setBusy(true)
    setErro('')
    try {
      const { error } = await sb.auth.signInWithPassword({ email: email.trim(), password: senha })
      if (!error) onEntrou?.()
      else if (error.code === 'invalid_credentials' || error.status === 400) setErro('E-mail ou senha incorretos.')
      else setErro('Não foi possível entrar agora. Verifique a conexão e tente de novo.')
    } catch {
      setErro('Não foi possível entrar agora. Verifique a conexão e tente de novo.')
    }
    setBusy(false)
  }

  async function buscarNomes(e: FormEvent) {
    e.preventDefault()
    setBusy(true)
    setErro('')
    try {
      const r = await chamarLoginPin({ code: codigo.trim(), list: true })
      const lista = (r.body.members as Pessoa[] | undefined) ?? []
      if (r.status === 200 && lista.length) {
        setPessoas(lista)
        setPessoa(lista[0].id)
      } else if (r.status === 200) setErro('Nenhum funcionário com PIN neste restaurante.')
      else setErro(mensagemPin(r.status, r.body.error))
    } catch {
      setErro('Não foi possível entrar agora. Tente de novo.')
    }
    setBusy(false)
  }

  async function entrarPin(e: FormEvent) {
    e.preventDefault()
    const sb = getSupabase()
    if (!sb) return
    setBusy(true)
    setErro('')
    try {
      const r = await chamarLoginPin({ code: codigo.trim(), memberId: pessoa, pin })
      if (r.status !== 200 || typeof r.body.token_hash !== 'string') {
        setErro(mensagemPin(r.status, r.body.error))
        setPin('')
      } else {
        const { error } = await sb.auth.verifyOtp({ token_hash: r.body.token_hash, type: 'magiclink' })
        if (error) setErro('Não foi possível entrar agora. Tente de novo.')
        else onEntrou?.()
      }
    } catch {
      setErro('Não foi possível entrar agora. Tente de novo.')
    }
    setBusy(false)
  }

  async function esqueci() {
    const sb = getSupabase()
    if (!sb || !email.trim()) return setErro('Digite seu e-mail para receber o link de nova senha.')
    // O endereço do app, sem #, precisa estar na lista de redirecionamentos permitidos do Supabase.
    const { error } = await sb.auth.resetPasswordForEmail(email.trim(), { redirectTo: location.href.split('#')[0] })
    setErro(error ? 'Não foi possível enviar o link agora.' : 'Enviamos um link de nova senha para o seu e-mail.')
  }

  return (
    <div className="login">
      <div className="card" ref={caixa}>
        <div className="brand">
          <img src={logo} alt="" width="40" />
          <div>
            <b>Hub Aprile</b>
            <small>Entrar</small>
          </div>
        </div>
        <div className="tabs">
          <button type="button" aria-pressed={aba === 'email'} onClick={() => trocar('email')}>E-mail</button>
          <button type="button" aria-pressed={aba === 'pin'} onClick={() => trocar('pin')}>Código e PIN</button>
        </div>
        {aba === 'email' ? (
          <form onSubmit={entrarEmail}>
            <label>E-mail<input type="email" autoComplete="username" required value={email} onChange={(e) => setEmail(e.target.value)} /></label>
            <label>Senha<input type="password" autoComplete="current-password" required value={senha} onChange={(e) => setSenha(e.target.value)} /></label>
            <button className="btn" disabled={busy}>Entrar</button>
            <button type="button" className="link" onClick={esqueci}>Esqueci a senha</button>
          </form>
        ) : !pessoas ? (
          <form onSubmit={buscarNomes}>
            <label>Código do restaurante<input autoComplete="off" autoCapitalize="characters" spellCheck={false} required value={codigo} onChange={(e) => setCodigo(e.target.value)} /></label>
            <button className="btn" disabled={busy}>Continuar</button>
          </form>
        ) : (
          <form onSubmit={entrarPin}>
            <label>Seu nome
              <select value={pessoa} onChange={(e) => setPessoa(e.target.value)}>
                {pessoas.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
              </select>
            </label>
            <label>PIN de 6 dígitos<input type="password" inputMode="numeric" pattern="[0-9]{6}" maxLength={6} autoComplete="off" required value={pin} onChange={(e) => setPin(e.target.value.replace(/\D/g, ''))} /></label>
            <button className="btn" disabled={busy}>Entrar</button>
            <button type="button" className="link" onClick={() => { setPessoas(null); setPin(''); setErro('') }}>Trocar código</button>
          </form>
        )}
        {erro && <p className="erro" role="alert">{erro}</p>}
      </div>
    </div>
  )
}
