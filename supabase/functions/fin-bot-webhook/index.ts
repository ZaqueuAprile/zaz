// Entrada da Edge Function: recebe o webhook da uazapi (instância do bot de comprovantes) e entrega para handleFinBotWebhook.
import Anthropic from '@anthropic-ai/sdk'
import { createClient } from '@supabase/supabase-js'
import { ANTHROPIC_OPTIONS } from '../_shared/bot/brain.ts'
import { createUazapiClient } from '../_shared/bot/uazapi.ts'
import { criarLeitor } from '../_shared/finbot/leitura.ts'
import { handleFinBotWebhook } from '../_shared/finbot/processar.ts'
import { createSupabaseFinBotStore } from '../_shared/finbot/supabase-store.ts'

const env = (k: string) => {
  const v = Deno.env.get(k)
  if (!v) throw new Error(`Variável ${k} não configurada`)
  return v
}

const db = createClient(env('SUPABASE_URL'), env('SUPABASE_SERVICE_ROLE_KEY'), { auth: { persistSession: false } })
const anthropic = new Anthropic({ apiKey: env('ANTHROPIC_API_KEY'), ...ANTHROPIC_OPTIONS })
const secret = env('FIN_BOT_WEBHOOK_SECRET')
const deps = {
  store: createSupabaseFinBotStore(db),
  uazapi: createUazapiClient(env('UAZAPI_BASE_URL'), env('FIN_BOT_INSTANCE_TOKEN')),
  ler: criarLeitor(anthropic, Deno.env.get('FIN_BOT_MODEL') ?? 'claude-sonnet-5-5'),
  now: () => new Date(),
  waitUntil: (p: Promise<unknown>) => EdgeRuntime.waitUntil(p),
  log: (event: string, data: Record<string, unknown>) => console.log(JSON.stringify({ event, ...data })),
}

Deno.serve(async (req) => {
  if (req.method !== 'POST') return new Response('método não permitido', { status: 405 })
  if (new URL(req.url).searchParams.get('k') !== secret) return new Response('não autorizado', { status: 401 })
  try {
    await handleFinBotWebhook(await req.json(), deps)
  } catch (e) {
    // Só o nome do erro: a mensagem pode carregar conteúdo do cliente. A uazapi não deve reenviar.
    deps.log('fin_bot_webhook_erro', { erro: e instanceof Error ? e.name : 'desconhecido' })
  }
  return new Response('ok', { status: 200 })
})
