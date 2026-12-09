// Entrada da Edge Function fin-nfe-xml (exige JWT): o Hub envia XMLs de NF-e para lançar em Finanças.
import { createClient } from '@supabase/supabase-js'
import { handleEnviarXml } from '../_shared/nfe/enviar-xml.ts'
import { createSupabaseNfeStore } from '../_shared/nfe/supabase-store.ts'
import { serveJson } from '../_shared/http.ts'

const env = (k: string) => {
  const v = Deno.env.get(k)
  if (!v) throw new Error(`Variável ${k} não configurada`)
  return v
}

const url = env('SUPABASE_URL')
const anonKey = env('SUPABASE_ANON_KEY')
const db = createClient(url, env('SUPABASE_SERVICE_ROLE_KEY'), { auth: { persistSession: false } })
const store = createSupabaseNfeStore(db)
const origin = Deno.env.get('HUB_ORIGIN')
const log = (event: string, d: Record<string, unknown>) => console.log(JSON.stringify({ event, ...d }))

Deno.serve((req) =>
  serveJson(req, origin, async (body) => {
    // Quem manda é o usuário do JWT: a permissão (dona/suporte) é checada no banco com o cliente dele.
    const authorization = req.headers.get('Authorization') ?? ''
    const usuario = createClient(url, anonKey, {
      auth: { persistSession: false },
      global: { headers: { Authorization: authorization } },
    })
    const podeAdmin = async (rid: string) => {
      const { data, error } = await usuario.rpc('fin_can_admin', { rid })
      return !error && data === true
    }
    return handleEnviarXml(body, { podeAdmin, store, log })
  }))
