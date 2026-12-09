// Entrada da Edge Function staff-pin-login (sem JWT): lista quem entra por PIN e faz o login por PIN.
import { createClient } from '@supabase/supabase-js'
import { serveJson } from '../_shared/http.ts'
import { staffPinLogin } from '../_shared/staff-pin-login.ts'
import { createPinLoginOps, createStaffStore } from '../_shared/staff-supabase.ts'

const env = (k: string) => {
  const v = Deno.env.get(k)
  if (!v) throw new Error(`Variável ${k} não configurada`)
  return v
}

const db = createClient(env('SUPABASE_URL'), env('SUPABASE_SERVICE_ROLE_KEY'), { auth: { persistSession: false } })
const store = createStaffStore(db)
const ops = createPinLoginOps(db)
const origin = Deno.env.get('HUB_ORIGIN')

Deno.serve((req) => serveJson(req, origin, (body) => staffPinLogin(store, ops, body, new Date())))
