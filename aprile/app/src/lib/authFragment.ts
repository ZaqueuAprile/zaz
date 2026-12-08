// Link de convite ou de nova senha chega como #access_token=...&type=invite|recovery.
// Lido uma vez, antes de o supabase-js consumir (e limpar) o fragmento e antes do roteador.
function ler(): 'invite' | 'recovery' | null {
  try {
    const h = location.hash.replace(/^#/, '')
    if (!h.includes('access_token=')) return null
    const t = new URLSearchParams(h).get('type')
    return t === 'invite' || t === 'recovery' ? t : null
  } catch {
    return null
  }
}

let pendente = ler()

/** Devolve o tipo do link (uma única vez) para levar a pessoa a criar a senha. */
export function consumirTipoAuth(): 'invite' | 'recovery' | null {
  const t = pendente
  pendente = null
  return t
}
