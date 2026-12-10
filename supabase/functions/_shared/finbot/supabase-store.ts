// FinBotStore real: Supabase pela service role (o bot não tem usuário logado).
import type { SupabaseClient } from '@supabase/supabase-js'
import { normalizar, type ContaBot } from './conta.ts'
import type { FinBotStore, NovoLancamento } from './store.ts'

const BUCKET = 'fin-comprovantes'
const DIA_MS = 86_400_000

type DbError = { message: string; code?: string } | null

function fail(what: string, e: DbError): void {
  if (e) throw new Error(`Supabase ${what}: ${e.message}`)
}

function somaDias(data: string, dias: number): string {
  return new Date(Date.parse(data) + dias * DIA_MS).toISOString().slice(0, 10)
}

export interface Classificacao {
  contas: ContaBot[]
  aliases: Map<string, string>
  historico: { textoNorm: string; accountId: string }[]
}

/** Contas, apelidos e histórico confirmado do restaurante, para sugerir a conta de um lançamento (usado pelo bot e pelas notas). */
export async function carregarClassificacao(db: SupabaseClient, restaurantId: string): Promise<Classificacao> {
  const [contasRes, aliasRes, histRes] = await Promise.all([
    db.from('fin_accounts').select('id, name, parent_id, level, dre_group, partner_kind, active').eq('restaurant_id', restaurantId),
    db.from('fin_aliases').select('text_norm, account_id').eq('restaurant_id', restaurantId),
    db.from('fin_entries').select('account_id, supplier, description').eq('restaurant_id', restaurantId)
      .eq('status', 'confirmado').not('account_id', 'is', null).order('created_at', { ascending: false }).limit(500),
  ])
  fail('classificacao contas', contasRes.error)
  fail('classificacao apelidos', aliasRes.error)
  fail('classificacao histórico', histRes.error)

  type Linha = { id: string; name: string; parent_id: string | null; level: 'conta' | 'folha'; dre_group: string; partner_kind: string | null; active: boolean }
  const linhas = (contasRes.data ?? []) as Linha[]
  const porId = new Map(linhas.map((l) => [l.id, l]))
  // Espelha fin_is_partner_account: partner_kind ou grupo 'retirada' na folha ou na conta acima.
  const ehSocio = (l: Linha) => {
    const pai = l.parent_id ? porId.get(l.parent_id) : undefined
    return l.partner_kind !== null || pai?.partner_kind != null || l.dre_group === 'retirada' || pai?.dre_group === 'retirada'
  }
  const contas: ContaBot[] = linhas.map((l) => ({
    id: l.id, dreGroup: l.dre_group, partner: ehSocio(l), active: l.active, level: l.level, nome: l.name,
  }))

  const aliases = new Map<string, string>()
  for (const a of aliasRes.data ?? []) aliases.set(a.text_norm as string, a.account_id as string)

  // Do mais antigo para o mais recente: sugerirConta desempata pelo último.
  const historico = [...(histRes.data ?? [])].reverse().map((e) => ({
    // Mesmo texto do histórico do app (pages/fin/Lancar.tsx): descrição e fornecedor.
    textoNorm: normalizar(`${e.description ?? ''} ${e.supplier ?? ''}`),
    accountId: e.account_id as string,
  }))
  return { contas, aliases, historico }
}

export function createSupabaseFinBotStore(db: SupabaseClient): FinBotStore {
  return {
    async group(jid) {
      const { data, error } = await db.from('fin_bot_groups').select('restaurant_id, active, name, linked_at').eq('group_jid', jid).maybeSingle()
      fail('group', error)
      if (!data) return null
      const linkedAt = data.linked_at as string | null
      return {
        restaurantId: (data.restaurant_id as string | null) ?? null,
        active: data.active as boolean,
        name: (data.name as string | null) ?? '',
        linkedAt: linkedAt ? new Date(linkedAt) : null,
      }
    },

    async registerGroup(jid, name) {
      // Nunca sobrescreve o vínculo com o restaurante: se já existe (23505), só dá o nome a quem não tem.
      const { error } = await db.from('fin_bot_groups').insert({ group_jid: jid, name })
      if (error?.code === '23505') {
        if (!name) return
        const r = await db.from('fin_bot_groups').update({ name }).eq('group_jid', jid).eq('name', '')
        fail('registerGroup nome', r.error)
        return
      }
      fail('registerGroup', error)
    },

    async restaurant(id) {
      const { data, error } = await db.from('restaurants').select('timezone').eq('id', id).maybeSingle()
      fail('restaurant', error)
      return data ? { timezone: data.timezone as string } : null
    },

    async insertMessage(m) {
      const { data, error } = await db.from('fin_bot_messages').insert({
        external_id: m.externalId, group_jid: m.groupJid, restaurant_id: m.restaurantId, sender_phone: m.senderPhone,
        sender_name: m.senderName, kind: m.kind, text: m.text,
      }).select('id').single()
      if (error?.code === '23505') return null
      fail('insertMessage', error)
      return data!.id as string
    },

    async updateMessage(id, patch) {
      const row: Record<string, unknown> = {}
      if (patch.status !== undefined) {
        row.status = patch.status
        if (patch.status !== 'recebida') row.processed_at = new Date().toISOString()
      }
      if (patch.error !== undefined) row.error = patch.error
      if (patch.mediaPath !== undefined) row.media_path = patch.mediaPath
      if (patch.entryId !== undefined) row.entry_id = patch.entryId
      if (patch.duplicateOf !== undefined) row.duplicate_of = patch.duplicateOf
      if (Object.keys(row).length === 0) return
      const { error } = await db.from('fin_bot_messages').update(row).eq('id', id)
      fail('updateMessage', error)
    },

    async uploadReceipt(path, bytes, mimetype) {
      const { error } = await db.storage.from(BUCKET).upload(path, bytes, { upsert: true, contentType: mimetype })
      fail('uploadReceipt', error)
    },

    classificacao: (restaurantId) => carregarClassificacao(db, restaurantId),

    async findDuplicate({ restaurantId, kind, amountCents, data }) {
      const de = somaDias(data, -3)
      const ate = somaDias(data, 3)
      const base = () =>
        db.from('fin_entries').select('id').eq('restaurant_id', restaurantId).eq('kind', kind).eq('amount_cents', amountCents)
          .neq('status', 'descartado')
          .order('created_at', { ascending: false })
      for (const col of ['competence_on', 'paid_on']) {
        const { data: rows, error } = await base().gte(col, de).lte(col, ate).limit(1)
        fail('findDuplicate', error)
        if (rows && rows.length > 0) return rows[0].id as string
      }
      return null
    },

    async insertEntry(e: NovoLancamento) {
      const { data, error } = await db.from('fin_entries').insert({
        restaurant_id: e.restaurantId, kind: e.kind, amount_cents: e.amountCents, description: e.description, supplier: e.supplier,
        account_id: e.accountId, competence_on: e.competenceOn, due_on: e.dueOn, paid_on: e.paidOn, payment_method: e.paymentMethod,
        receipt_path: e.receiptPath, status: e.status, origin: e.origin,
      }).select('id').single()
      if (error) {
        if (error.code === 'FIN01' || error.message.includes('FIN01') || error.message.includes('mes_fechado')) return { erro: 'mes_fechado' as const }
        return { erro: 'outro' as const, detalhe: error.code ?? 'desconhecido' }
      }
      return { id: data!.id as string }
    },
  }
}
