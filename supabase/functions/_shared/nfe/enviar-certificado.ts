// Cadastro do certificado A1 pelo Hub (spec: "Certificado A1"): só dona/suporte; guarda cifrado, nunca devolve o .pfx.
import type { SupabaseClient } from '@supabase/supabase-js'
import type { HttpResult } from '../http.ts'
import { abrirPfx, cifrar, conferirCertificado, ErroCertificado } from './certificado.ts'

const MAX_PFX_BYTES = 50 * 1024
// base64 de 50 KB tem ~68,3 mil caracteres: acima disso nem decodifica.
const MAX_PFX_B64 = Math.ceil((MAX_PFX_BYTES * 4) / 3) + 4

export interface LinhaCertificado {
  restaurantId: string
  pfxCifrado: string
  senhaCifrada: string
  cnpj: string
  titular: string
  validoAte: string
}

export interface CertStore {
  restaurante(id: string): Promise<{ cnpj: string | null; timezone: string } | null>
  salvar(l: LinhaCertificado): Promise<void>
  /** Apaga o certificado; da busca (fin_nfe_sync) limpa só status, erro e próxima busca: o NSU fica (não regride). */
  remover(restaurantId: string): Promise<void>
}

export interface DepsCertificado {
  podeAdmin: (restaurantId: string) => Promise<boolean>
  store: CertStore
  /** FIN_NFE_KEY: base64 de 32 bytes. */
  chave: string
  agora: () => Date
  log: (e: string, d: Record<string, unknown>) => void
}

const soDigitos = (s: string) => s.replace(/\D/g, '')
const erro = (status: number, error: string): HttpResult => ({ status, body: { error } })
const recusa = (motivo: string): HttpResult => ({ status: 422, body: { erro: motivo } })

export function diaNoFuso(data: Date, timeZone: string): string {
  const fmt = (tz: string) => new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(data)
  try {
    return fmt(timeZone)
  } catch {
    return fmt('America/Bahia')
  }
}

export async function handleCertificado(body: unknown, deps: DepsCertificado): Promise<HttpResult> {
  const b = body as { restaurantId?: unknown; acao?: unknown; pfxBase64?: unknown; senha?: unknown } | null
  if (!b || typeof b !== 'object' || typeof b.restaurantId !== 'string') return erro(400, 'invalid_request')
  if (b.acao !== 'enviar' && b.acao !== 'remover') return erro(400, 'invalid_request')
  if (b.acao === 'enviar' && (typeof b.pfxBase64 !== 'string' || typeof b.senha !== 'string' || !b.pfxBase64 || !b.senha)) {
    return erro(400, 'invalid_request')
  }
  const rid = b.restaurantId
  if (!(await deps.podeAdmin(rid))) return erro(403, 'forbidden')

  if (b.acao === 'remover') {
    await deps.store.remover(rid)
    deps.log('nfe_certificado_removido', { restaurantId: rid })
    return { status: 200, body: { ok: true } }
  }

  const pfxB64 = b.pfxBase64 as string
  if (pfxB64.length > MAX_PFX_B64) return recusa('Arquivo grande demais')
  let pfx: Uint8Array
  try {
    pfx = Uint8Array.from(atob(pfxB64), (c) => c.charCodeAt(0))
  } catch {
    return erro(400, 'invalid_request')
  }
  if (pfx.length > MAX_PFX_BYTES) return recusa('Arquivo grande demais')

  const restaurante = await deps.store.restaurante(rid)
  if (!restaurante) return erro(404, 'not_found')

  if (soDigitos(restaurante.cnpj ?? '').length < 8) return recusa('Cadastre o CNPJ do restaurante antes')

  const senha = b.senha as string
  try {
    const cert = abrirPfx(pfx, senha)
    const hoje = diaNoFuso(deps.agora(), restaurante.timezone)
    const motivo = conferirCertificado(cert, restaurante.cnpj ?? '', hoje)
    if (motivo) return recusa(motivo)
    await deps.store.salvar({
      restaurantId: rid,
      pfxCifrado: await cifrar(deps.chave, pfx),
      senhaCifrada: await cifrar(deps.chave, new TextEncoder().encode(senha)),
      cnpj: cert.cnpj,
      titular: cert.titular,
      validoAte: cert.validoAte,
    })
    deps.log('nfe_certificado_salvo', { restaurantId: rid })
    return { status: 200, body: { cnpj: cert.cnpj, titular: cert.titular, validoAte: cert.validoAte } }
  } catch (e) {
    if (e instanceof ErroCertificado) return recusa(e.message)
    throw e
  }
}

export function createSupabaseCertStore(db: SupabaseClient): CertStore {
  const falha = (o: string, e: { message: string } | null) => {
    if (e) throw new Error(`Supabase ${o}: ${e.message}`)
  }
  return {
    async restaurante(id) {
      const { data, error } = await db.from('restaurants').select('cnpj, timezone').eq('id', id).maybeSingle()
      falha('restaurante', error)
      return data ? { cnpj: (data.cnpj as string | null) ?? null, timezone: (data.timezone as string | null) ?? 'America/Bahia' } : null
    },
    async salvar(l) {
      const { error } = await db.from('fin_nfe_certificados').upsert({
        restaurant_id: l.restaurantId,
        pfx_cifrado: l.pfxCifrado,
        senha_cifrada: l.senhaCifrada,
        cnpj: l.cnpj,
        titular: l.titular,
        valido_ate: l.validoAte,
        created_at: new Date().toISOString(),
      })
      falha('salvar certificado', error)
    },
    async remover(restaurantId) {
      const c = await db.from('fin_nfe_certificados').delete().eq('restaurant_id', restaurantId)
      falha('remover certificado', c.error)
      // O NSU é do CNPJ, não do certificado: um certificado novo continua de onde parou.
      const s = await db.from('fin_nfe_sync').update({ ultimo_status: null, ultimo_erro: null, proxima_em: null }).eq('restaurant_id', restaurantId)
      falha('limpar busca', s.error)
    },
  }
}
