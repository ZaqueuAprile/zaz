// Entrada da Edge Function fin-nfe-sync: chamada a cada 15 minutos pelo pg_cron (sem JWT) com x-cron-secret.
// Para cada restaurante com certificado A1 e proxima_em vencida (no máximo 1 vez por hora), consulta a SEFAZ
// e importa as notas novas.
import { createClient } from '@supabase/supabase-js'
import { abrirPfx, decifrar, lerChave } from '../_shared/nfe/certificado.ts'
import { criarTransporteDeno } from '../_shared/nfe/dfe.ts'
import { sincronizarTodos } from '../_shared/nfe/sincronizar.ts'
import { createSupabaseNfeStore } from '../_shared/nfe/supabase-store.ts'
import { createSupabaseSyncStore } from '../_shared/nfe/supabase-sync-store.ts'

const env = (k: string) => {
  const v = Deno.env.get(k)
  if (!v) throw new Error(`Variável ${k} não configurada`)
  return v
}

function sameSecret(a: string, b: string): boolean {
  const x = new TextEncoder().encode(a)
  const y = new TextEncoder().encode(b)
  let diff = x.length ^ y.length
  for (let i = 0; i < Math.max(x.length, y.length); i++) diff |= (x[i] ?? 0) ^ (y[i] ?? 0)
  return diff === 0
}

const cronSecret = env('CRON_SECRET')
const chave = env('FIN_NFE_KEY')
lerChave(chave) // chave inválida derruba a função na partida
const db = createClient(env('SUPABASE_URL'), env('SUPABASE_SERVICE_ROLE_KEY'), { auth: { persistSession: false } })
const nfe = createSupabaseNfeStore(db)
const sync = createSupabaseSyncStore(db)
// Uma só porta com os dois conjuntos de métodos (NfeStore e SyncStore).
const store = { ...nfe, ...sync }
const log = (event: string, data: Record<string, unknown>) => console.log(JSON.stringify({ event, ...data }))

Deno.serve(async (req) => {
  if (req.method !== 'POST') return new Response('método não permitido', { status: 405 })
  if (!sameSecret(req.headers.get('x-cron-secret') ?? '', cronSecret)) return new Response('não autorizado', { status: 401 })
  const resultado = await sincronizarTodos({
    agora: new Date(),
    store,
    abrirCertificado: async (r) => {
      const pfx = await decifrar(chave, r.pfxCifrado)
      const senha = new TextDecoder().decode(await decifrar(chave, r.senhaCifrada))
      return abrirPfx(pfx, senha)
    },
    criarTransporte: (cert) => criarTransporteDeno(cert),
    log,
  })
  return Response.json(resultado)
})
