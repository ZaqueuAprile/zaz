// Entrada da Edge Function fin-nfe-certificado (exige JWT): a dona/suporte envia ou remove o certificado A1.
import { createClient } from '@supabase/supabase-js'
import { lerChave } from '../_shared/nfe/certificado.ts'
import { createSupabaseCertStore, handleCertificado } from '../_shared/nfe/enviar-certificado.ts'
import { serveJson } from '../_shared/http.ts'

const env = (k: string) => {
  const v = Deno.env.get(k)
  if (!v) throw new Error(`Variável ${k} não configurada`)
  return v
}

const url = env('SUPABASE_URL')
const anonKey = env('SUPABASE_ANON_KEY')
const chave = env('FIN_NFE_KEY')
lerChave(chave) // chave inválida derruba a função na partida, não no primeiro envio
const db = createClient(url, env('SUPABASE_SERVICE_ROLE_KEY'), { auth: { persistSession: false } })
const store = createSupabaseCertStore(db)
const origin = Deno.env.get('HUB_ORIGIN')
const log = (event: string, d: Record<string, unknown>) => console.log(JSON.stringify({ event, ...d }))

Deno.serve((req) =>
  serveJson(req, origin, async (body) => {
    const authorization = req.headers.get('Authorization') ?? ''
    const usuario = createClient(url, anonKey, {
      auth: { persistSession: false },
      global: { headers: { Authorization: authorization } },
    })
    const podeAdmin = async (rid: string) => {
      const { data, error } = await usuario.rpc('fin_can_admin', { rid })
      return !error && data === true
    }
    return handleCertificado(body, { podeAdmin, store, chave, agora: () => new Date(), log })
  }))
