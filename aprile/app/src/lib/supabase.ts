import { createClient, type SupabaseClient } from '@supabase/supabase-js'
import { fetchComSalvamento, salvamento } from './salvamento'

export function supabaseConfig(): { url: string; anonKey: string } | null {
  const url = import.meta.env.VITE_SUPABASE_URL as string | undefined
  const anonKey = import.meta.env.VITE_SUPABASE_ANON_KEY as string | undefined
  return url && anonKey ? { url, anonKey } : null
}

let client: SupabaseClient | null = null

/** Cliente do Supabase com a chave pública (anon); null quando o app não foi configurado. */
export function getSupabase(): SupabaseClient | null {
  const cfg = supabaseConfig()
  if (!cfg) return null
  client ??= createClient(cfg.url, cfg.anonKey, { global: { fetch: fetchComSalvamento((...a) => fetch(...a), salvamento) } })
  return client
}

/** Chama a Edge Function pública de login por PIN. */
export async function chamarLoginPin(body: Record<string, unknown>): Promise<{ status: number; body: Record<string, unknown> }> {
  const cfg = supabaseConfig()
  if (!cfg) throw new Error('config')
  const res = await fetch(`${cfg.url}/functions/v1/staff-pin-login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', apikey: cfg.anonKey, Authorization: `Bearer ${cfg.anonKey}` },
    body: JSON.stringify(body),
  })
  let json: Record<string, unknown> = {}
  try {
    json = (await res.json()) as Record<string, unknown>
  } catch {
    /* corpo vazio */
  }
  return { status: res.status, body: json }
}

export function mensagemPin(status: number, error: unknown): string {
  if (status === 423 && error === 'restaurant_locked') return 'Muitas tentativas neste restaurante. O login por PIN fica bloqueado por 15 minutos.'
  if (status === 423) return 'Seu acesso foi bloqueado por 15 minutos por excesso de tentativas. Tente de novo mais tarde.'
  if (status === 401) return 'Código ou PIN incorreto.'
  return 'Não foi possível entrar agora. Tente de novo.'
}
