// SyncStore real: Supabase pela service role.
import type { SupabaseClient } from '@supabase/supabase-js'
import { type EstadoSync, NSU_ZERO, type SyncStore } from './sync-store.ts'

type DbError = { message: string } | null
const falha = (o: string, e: DbError) => {
  if (e) throw new Error(`Supabase ${o}: ${e.message}`)
}
const data = (v: unknown): Date | null => (v ? new Date(v as string) : null)

export function createSupabaseSyncStore(db: SupabaseClient): SyncStore {
  return {
    async restaurantesComCertificado() {
      const certs = await db.from('fin_nfe_certificados').select('restaurant_id, pfx_cifrado, senha_cifrada')
      falha('certificados', certs.error)
      const linhas = (certs.data ?? []) as Record<string, string>[]
      if (linhas.length === 0) return []
      const ids = linhas.map((l) => l.restaurant_id)
      const rest = await db.from('restaurants').select('id, cnpj, timezone').in('id', ids)
      falha('restaurantes', rest.error)
      const sets = await db.from('fin_settings').select('restaurant_id, uf').in('restaurant_id', ids)
      falha('fin_settings', sets.error)
      const tz = new Map(((rest.data ?? []) as Record<string, string | null>[]).map((r) => [r.id as string, r.timezone]))
      const uf = new Map(((sets.data ?? []) as Record<string, string | null>[]).map((r) => [r.restaurant_id as string, r.uf]))
      // O destinatário da consulta e da Ciência é o CNPJ do restaurante, não o do certificado (que pode ser da matriz).
      const cnpj = new Map(((rest.data ?? []) as Record<string, string | null>[]).map((r) => [r.id as string, (r.cnpj ?? '').replace(/\D/g, '')]))
      return linhas.filter((l) => cnpj.get(l.restaurant_id)).map((l) => ({
        restaurantId: l.restaurant_id,
        cnpj: cnpj.get(l.restaurant_id) as string,
        uf: uf.get(l.restaurant_id) ?? 'BA',
        timezone: tz.get(l.restaurant_id) ?? 'America/Bahia',
        pfxCifrado: l.pfx_cifrado,
        senhaCifrada: l.senha_cifrada,
      }))
    },

    async lerSync(restaurantId) {
      const { data: r, error } = await db.from('fin_nfe_sync')
        .select('ult_nsu, max_nsu, ultima_em, proxima_em, ultimo_status, ultimo_erro, notas_ultima')
        .eq('restaurant_id', restaurantId).maybeSingle()
      falha('lerSync', error)
      if (!r) return null
      return {
        ultNsu: (r.ult_nsu as string | null) ?? NSU_ZERO,
        maxNsu: (r.max_nsu as string | null) ?? NSU_ZERO,
        ultimaEm: data(r.ultima_em),
        proximaEm: data(r.proxima_em),
        ultimoStatus: (r.ultimo_status as string | null) ?? null,
        ultimoErro: (r.ultimo_erro as string | null) ?? null,
        notasUltima: Number(r.notas_ultima ?? 0),
      } satisfies EstadoSync
    },

    async gravarSync(restaurantId, c) {
      const row: Record<string, unknown> = { restaurant_id: restaurantId }
      if (c.ultNsu !== undefined) row.ult_nsu = c.ultNsu
      if (c.maxNsu !== undefined) row.max_nsu = c.maxNsu
      if (c.ultimaEm !== undefined) row.ultima_em = c.ultimaEm?.toISOString() ?? null
      if (c.proximaEm !== undefined) row.proxima_em = c.proximaEm?.toISOString() ?? null
      if (c.ultimoStatus !== undefined) row.ultimo_status = c.ultimoStatus
      if (c.ultimoErro !== undefined) row.ultimo_erro = c.ultimoErro
      if (c.notasUltima !== undefined) row.notas_ultima = c.notasUltima
      const { error } = await db.from('fin_nfe_sync').upsert(row, { onConflict: 'restaurant_id' })
      falha('gravarSync', error)
    },

    async resumosSemCiencia(restaurantId, limite) {
      const { data: r, error } = await db.from('fin_nfe').select('chave')
        .eq('restaurant_id', restaurantId).eq('situacao', 'resumo').eq('origem', 'sefaz').is('ciencia_em', null)
        .order('created_at', { ascending: true }).limit(limite)
      falha('resumosSemCiencia', error)
      return ((r ?? []) as { chave: string }[]).map((x) => x.chave)
    },

    async marcarCiencia(restaurantId, chaves, em) {
      if (chaves.length === 0) return
      const { error } = await db.from('fin_nfe').update({ ciencia_em: em.toISOString() })
        .eq('restaurant_id', restaurantId).in('chave', chaves)
      falha('marcarCiencia', error)
    },
  }
}
