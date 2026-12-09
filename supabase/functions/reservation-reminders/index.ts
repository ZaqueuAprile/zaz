// Entrada da Edge Function reservation-reminders: chamada pelo cron do Supabase a cada 15 minutos.
// Sem JWT; exige o cabeçalho x-cron-secret igual à variável CRON_SECRET.
import { createClient } from '@supabase/supabase-js'
import { createReminderDeps, runReminders } from '../_shared/bot/reminders.ts'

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
const db = createClient(env('SUPABASE_URL'), env('SUPABASE_SERVICE_ROLE_KEY'), { auth: { persistSession: false } })
const uazapiBase = env('UAZAPI_BASE_URL')
const log = (event: string, data: Record<string, unknown>) => console.log(JSON.stringify({ event, ...data }))

Deno.serve(async (req) => {
  if (req.method !== 'POST') return new Response('método não permitido', { status: 405 })
  if (!sameSecret(req.headers.get('x-cron-secret') ?? '', cronSecret)) return new Response('não autorizado', { status: 401 })
  const sent = await runReminders(createReminderDeps(db, uazapiBase, log))
  return Response.json({ sent })
})
