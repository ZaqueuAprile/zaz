// Leitura do plano de contas, apelidos aprendidos e sócios de um restaurante (cliente de serviço).
import type { SupabaseClient } from '@supabase/supabase-js'
import { contasDeDb, type ContaDb } from '../../aprile/app/src/fin/dados.ts'
import type { PlanoRestaurante } from './ligacao.ts'

/** Todas as linhas do restaurante, em páginas de 1000; `ordem` precisa existir na tabela (ex.: text_norm em fin_aliases). */
export async function todas<T>(db: SupabaseClient, tabela: string, cols: string, rid: string, ordem = 'id'): Promise<T[]> {
  const out: T[] = []
  for (let a = 0; ; a += 1000) {
    const { data, error } = await db.from(tabela).select(cols).eq('restaurant_id', rid).order(ordem).range(a, a + 999)
    if (error) throw new Error(`Não consegui ler ${tabela}: ${error.message}`)
    out.push(...(data as unknown as T[]))
    if (!data || data.length < 1000) return out
  }
}

export async function carregarPlano(db: SupabaseClient, rid: string): Promise<PlanoRestaurante> {
  const contas = await todas<ContaDb & { active: boolean }>(db, 'fin_accounts', 'id,parent_id,level,name,dre_group,partner_kind,sort,active', rid)
  if (!contas.length) throw new Error('Esse restaurante não tem plano de contas (confira o id do restaurante).')
  const aliases = await todas<{ text_norm: string; account_id: string }>(db, 'fin_aliases', 'text_norm,account_id', rid, 'text_norm')
  const socios = await todas<{ id: string; name: string }>(db, 'fin_partners', 'id,name', rid)
  return {
    contas: contasDeDb(contas.filter((c) => c.active)),
    aliases: new Map(aliases.map((a) => [a.text_norm, a.account_id])),
    socios: socios.map((s) => ({ id: s.id, name: s.name })),
  }
}
