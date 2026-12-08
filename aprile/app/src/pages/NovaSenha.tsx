import { useState, type FormEvent } from 'react'
import logo from '../../../logo.png'
import { getSupabase } from '../lib/supabase'

export default function NovaSenha({ onSalva }: { onSalva?: () => void }) {
  const [senha, setSenha] = useState('')
  const [conf, setConf] = useState('')
  const [erro, setErro] = useState('')
  const [busy, setBusy] = useState(false)

  async function salvar(e: FormEvent) {
    e.preventDefault()
    if (senha.length < 8) return setErro('A senha precisa ter pelo menos 8 caracteres.')
    if (senha !== conf) return setErro('As senhas não são iguais.')
    const sb = getSupabase()
    if (!sb) return
    setBusy(true)
    setErro('')
    try {
      const { error } = await sb.auth.updateUser({ password: senha })
      if (error) setErro('Não foi possível salvar a senha. Peça um novo link e tente de novo.')
      else {
        onSalva?.()
        location.hash = '#/inicio'
      }
    } catch {
      setErro('Não foi possível salvar a senha agora. Tente de novo.')
    }
    setBusy(false)
  }

  return (
    <div className="login">
      <div className="card">
        <div className="brand">
          <img src={logo} alt="" width="40" />
          <div><b>Hub Aprile</b><small>Criar nova senha</small></div>
        </div>
        <form onSubmit={salvar}>
          <label>Nova senha<input type="password" autoComplete="new-password" required value={senha} onChange={(e) => setSenha(e.target.value)} /></label>
          <label>Repita a nova senha<input type="password" autoComplete="new-password" required value={conf} onChange={(e) => setConf(e.target.value)} /></label>
          <button className="btn" disabled={busy}>Salvar senha</button>
        </form>
        {erro && <p className="erro" role="alert">{erro}</p>}
      </div>
    </div>
  )
}
