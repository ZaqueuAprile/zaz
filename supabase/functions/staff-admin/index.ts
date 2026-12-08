// Entrada da Edge Function staff-admin (exige JWT): cria e atualiza membros da equipe.
import { createClient } from '@supabase/supabase-js'
import { serveJson } from '../_shared/http.ts'
import { staffAdmin } from '../_shared/staff-admin.ts'
import { createStaffAdminOps } from '../_shared/staff-supabase.ts'

const env = (k: string) => {
  const v = Deno.env.get(k)
  if (!v) throw new Error(`Variável ${k} não configurada`)
  return v
}

const db = createClient(env('SUPABASE_URL'), env('SUPABASE_SERVICE_ROLE_KEY'), { auth: { persistSession: false } })
const ops = createStaffAdminOps(db)
const origin = Deno.env.get('HUB_ORIGIN')

Deno.serve((req) => serveJson(req, origin, (body) => staffAdmin(ops, req.headers.get('Authorization'), body)))
