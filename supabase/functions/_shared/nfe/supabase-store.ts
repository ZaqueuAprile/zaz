// NfeStore real: Supabase pela service role (a importação roda sem usuário logado, ou com o do Hub já checado).
import type { SupabaseClient } from '@supabase/supabase-js'
import { carregarClassificacao } from '../finbot/supabase-store.ts'
import { type AjusteNota, codigoDeDado, ErroDocumento, type NfeStore, type NotaGravada, type NovaNota, type SituacaoNota, type StatusLancamento } from './store.ts'

const BUCKET = 'fin-comprovantes'
const DIA_MS = 86_400_000
const RESERVA_MS = 2 * 60_000

type DbError = { message: string; code?: string } | null

function fail(what: string, e: DbError): void {
  if (!e) return
  // Dado que o banco recusa (ex.: item repetido, valor fora da regra): o documento, não a conexão.
  if (codigoDeDado(e.code)) throw new ErroDocumento(e.code as string)
  throw new Error(`Supabase ${what}: ${e.message}`)
}

const somaDias = (data: string, dias: number) => new Date(Date.parse(data) + dias * DIA_MS).toISOString().slice(0, 10)
const ehMesFechado = (e: NonNullable<DbError>) => e.code === 'FIN01' || e.message.includes('FIN01') || e.message.includes('mes_fechado')

const COLUNAS = 'id, restaurant_id, chave, numero, serie, emitida_em, emitente_cnpj, emitente_nome, valor_cents, situacao, motivo, origem, xml_path, alerta_dispensado, cancelada_em'

function paraNota(r: Record<string, unknown>): NotaGravada {
  return {
    id: r.id as string,
    restaurantId: r.restaurant_id as string,
    chave: r.chave as string,
    numero: (r.numero as string | null) ?? null,
    serie: (r.serie as string | null) ?? null,
    emitidaEm: (r.emitida_em as string | null) ?? null,
    emitenteCnpj: (r.emitente_cnpj as string | null) ?? null,
    emitenteNome: (r.emitente_nome as string | null) ?? null,
    valorCents: r.valor_cents === null || r.valor_cents === undefined ? null : Number(r.valor_cents),
    situacao: r.situacao as SituacaoNota,
    motivo: (r.motivo as string | null) ?? null,
    origem: r.origem as 'xml' | 'sefaz',
    xmlPath: (r.xml_path as string | null) ?? null,
    alertaDispensado: r.alerta_dispensado as boolean,
    canceladaEm: (r.cancelada_em as string | null) ?? null,
  }
}

function paraLinha(n: AjusteNota): Record<string, unknown> {
  const row: Record<string, unknown> = {}
  if (n.numero !== undefined) row.numero = n.numero
  if (n.serie !== undefined) row.serie = n.serie
  if (n.emitidaEm !== undefined) row.emitida_em = n.emitidaEm
  if (n.emitenteCnpj !== undefined) row.emitente_cnpj = n.emitenteCnpj
  if (n.emitenteNome !== undefined) row.emitente_nome = n.emitenteNome
  if (n.valorCents !== undefined) row.valor_cents = n.valorCents
  if (n.situacao !== undefined) row.situacao = n.situacao
  if (n.motivo !== undefined) row.motivo = n.motivo
  if (n.origem !== undefined) row.origem = n.origem
  if (n.xmlPath !== undefined) row.xml_path = n.xmlPath
  if (n.alertaDispensado !== undefined) row.alerta_dispensado = n.alertaDispensado
  if (n.canceladaEm !== undefined) row.cancelada_em = n.canceladaEm
  return row
}

export function createSupabaseNfeStore(db: SupabaseClient): NfeStore {
  return {
    async restaurante(id) {
      const { data, error } = await db.from('restaurants').select('cnpj').eq('id', id).maybeSingle()
      fail('restaurante', error)
      if (!data) return null
      // O destinatário da nota vem só com dígitos; o cadastro pode ter pontuação.
      return { cnpj: ((data.cnpj as string | null) ?? '').replace(/\D/g, '') || null }
    },

    async notaPorChave(restaurantId, chave) {
      const { data, error } = await db.from('fin_nfe').select(COLUNAS).eq('restaurant_id', restaurantId).eq('chave', chave).maybeSingle()
      fail('notaPorChave', error)
      return data ? paraNota(data as Record<string, unknown>) : null
    },

    async inserirNota(n: NovaNota) {
      const { data, error } = await db.from('fin_nfe').insert({ restaurant_id: n.restaurantId, chave: n.chave, ...paraLinha(n) }).select('id').single()
      if (error?.code === '23505') return null
      fail('inserirNota', error)
      return { id: data!.id as string }
    },

    async reivindicar(nfeId, agora) {
      const { data, error } = await db.from('fin_nfe')
        .update({ processando_ate: new Date(agora.getTime() + RESERVA_MS).toISOString() })
        .eq('id', nfeId)
        .or(`processando_ate.is.null,processando_ate.lt.${agora.toISOString()}`)
        .select('id')
      fail('reivindicar', error)
      return (data ?? []).length > 0
    },

    async liberar(nfeId) {
      const { error } = await db.from('fin_nfe').update({ processando_ate: null }).eq('id', nfeId)
      fail('liberar', error)
    },

    async atualizarNota(id, ajuste) {
      const row = paraLinha(ajuste)
      if (Object.keys(row).length === 0) return
      let q = db.from('fin_nfe').update(row).eq('id', id)
      // Não sobrescreve um cancelamento que chegou no meio da importação.
      if (ajuste.situacao === 'lancada') q = q.in('situacao', ['resumo', 'recusada'])
      const { error } = await q
      fail('atualizarNota', error)
    },

    async gravarItens(nfeId, itens) {
      const del = await db.from('fin_nfe_itens').delete().eq('nfe_id', nfeId)
      fail('gravarItens limpar', del.error)
      if (itens.length === 0) return
      const { error } = await db.from('fin_nfe_itens').insert(itens.map((i) => ({
        nfe_id: nfeId, n: i.n, codigo: i.codigo, descricao: i.descricao, ncm: i.ncm, cfop: i.cfop, unidade: i.unidade,
        quantidade: i.quantidade, valor_unit_cents: i.valorUnitCents, valor_cents: i.valorCents,
      })))
      fail('gravarItens', error)
    },

    async precosDosInsumos(nfeId) {
      const { error } = await db.rpc('fin_insumos_da_nota', { p_nfe_id: nfeId })
      fail('fin_insumos_da_nota', error)
    },

    async parcelasLigadas(nfeId) {
      const { data, error } = await db.from('fin_nfe_lancamentos').select('parcela, entry_id').eq('nfe_id', nfeId)
      fail('parcelasLigadas', error)
      return (data ?? []).map((l) => ({ parcela: l.parcela as number, entryId: l.entry_id as string }))
    },

    async ligarLancamento(nfeId, entryId, parcela, duplicateOf) {
      const { error } = await db.from('fin_nfe_lancamentos').insert({ nfe_id: nfeId, entry_id: entryId, parcela, duplicate_of: duplicateOf })
      fail('ligarLancamento', error)
    },

    async salvarXml(path, xml) {
      const bytes = new TextEncoder().encode(xml)
      const { error } = await db.storage.from(BUCKET).upload(path, bytes, { upsert: true, contentType: 'application/xml' })
      fail('salvarXml', error)
    },

    classificacao: (restaurantId) => carregarClassificacao(db, restaurantId),

    async findDuplicate({ restaurantId, kind, amountCents, data, ignorar }) {
      const de = somaDias(data, -3)
      const ate = somaDias(data, 3)
      const base = () => {
        let q = db.from('fin_entries').select('id').eq('restaurant_id', restaurantId).eq('kind', kind).eq('amount_cents', amountCents)
          .neq('status', 'descartado')
        if (ignorar.length > 0) q = q.not('id', 'in', `(${ignorar.join(',')})`)
        return q.order('created_at', { ascending: false })
      }
      for (const col of ['competence_on', 'paid_on']) {
        const { data: rows, error } = await base().gte(col, de).lte(col, ate).limit(1)
        fail('findDuplicate', error)
        if (rows && rows.length > 0) return rows[0].id as string
      }
      return null
    },

    async insertEntry(e) {
      const { data, error } = await db.from('fin_entries').insert({
        restaurant_id: e.restaurantId, kind: e.kind, amount_cents: e.amountCents, description: e.description, supplier: e.supplier,
        account_id: e.accountId, competence_on: e.competenceOn, due_on: e.dueOn, paid_on: e.paidOn, payment_method: e.paymentMethod,
        receipt_path: e.receiptPath, status: e.status, origin: e.origin,
      }).select('id').single()
      if (error) {
        if (ehMesFechado(error)) return { erro: 'mes_fechado' as const }
        return { erro: 'outro' as const, detalhe: error.code ?? 'desconhecido' }
      }
      return { id: data!.id as string }
    },

    async statusDosLancamentos(nfeId) {
      const ids = await idsDosLancamentos(db, nfeId)
      if (ids.length === 0) return []
      const { data, error } = await db.from('fin_entries').select('status').in('id', ids)
      fail('statusDosLancamentos', error)
      return (data ?? []).map((l) => l.status as StatusLancamento)
    },

    async descartarAConferir(nfeId) {
      let mesFechado = false
      // Um a um: um lançamento de mês fechado (FIN01) não pode impedir o descarte dos demais.
      for (const id of await idsDosLancamentos(db, nfeId)) {
        const { error } = await db.from('fin_entries').update({ status: 'descartado' }).eq('id', id).eq('status', 'a_conferir')
        if (error && ehMesFechado(error)) mesFechado = true
        else fail('descartarAConferir', error)
      }
      return { mesFechado }
    },
  }
}

async function idsDosLancamentos(db: SupabaseClient, nfeId: string): Promise<string[]> {
  const { data, error } = await db.from('fin_nfe_lancamentos').select('entry_id').eq('nfe_id', nfeId)
  fail('lançamentos da nota', error)
  return (data ?? []).map((l) => l.entry_id as string)
}
