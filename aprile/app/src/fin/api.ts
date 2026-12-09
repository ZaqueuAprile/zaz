import { getSupabase } from '../lib/supabase'
import { mesAtual, PADRAO_FUSO } from './mes'

export interface ErroApi { code?: string; message?: string }
export interface Resposta<T = unknown> { data: T | null; error: ErroApi | null }

export const MSG_MES_FECHADO = 'Esse mês está fechado. Peça à dona para reabrir.'
export const MSG_SOCIO = 'Escolha o sócio desse lançamento.'
export const MSG_ERRO = 'Não foi possível salvar. Tente de novo.'

export const MSG_GRUPO_OUTRO = 'Esse grupo já é de outro restaurante.'
export const MSG_SO_DONA_APROVA = 'Só a dona ou a Aprile aprovam.'
export const MSG_CONTA_ANTES = 'Escolha a conta antes de aprovar.'

export function mensagemErro(error: ErroApi | null | undefined): string {
  if (error?.code === 'FIN01') return MSG_MES_FECHADO
  if (error?.code === 'FIN02') return MSG_SOCIO
  if (error?.code === 'FINB1') return MSG_GRUPO_OUTRO
  if (error?.code === 'FINB2') return MSG_SO_DONA_APROVA
  // Confirmado sem conta (check fin_entries_confirmado_com_conta); as outras checagens ficam na mensagem geral.
  if (error?.code === '23514' && error.message?.includes('fin_entries_confirmado_com_conta')) return MSG_CONTA_ANTES
  return MSG_ERRO
}

const SEM_CONFIG: Resposta<never> = { data: null, error: { message: 'config' } }

export async function com<T = unknown>(f: (sb: NonNullable<ReturnType<typeof getSupabase>>) => PromiseLike<{ data: unknown; error: unknown }>): Promise<Resposta<T>> {
  const sb = getSupabase()
  if (!sb) return SEM_CONFIG
  try {
    const r = await f(sb)
    return { data: (r.data ?? null) as T | null, error: (r.error ?? null) as ErroApi | null }
  } catch (e) {
    return { data: null, error: { message: e instanceof Error ? e.message : String(e) } }
  }
}

export interface FiltroLancamentos {
  from?: string
  to?: string
  status?: 'a_conferir' | 'confirmado' | 'descartado'
  kind?: 'entrada' | 'saida'
  accountId?: string
}

export interface LancamentoInput {
  id?: string
  restaurant_id: string
  kind: 'entrada' | 'saida'
  amount_cents: number
  description?: string
  supplier?: string | null
  account_id: string
  partner_id?: string | null
  competence_on: string
  due_on?: string | null
  paid_on?: string | null
  payment_method?: string | null
  status?: 'a_conferir' | 'confirmado' | 'descartado'
  receipt_path?: string | null
}

export interface Entrada {
  id: string
  restaurant_id: string
  kind: 'entrada' | 'saida'
  amount_cents: number
  description: string
  supplier: string | null
  account_id: string | null
  partner_id: string | null
  competence_on: string
  due_on: string | null
  paid_on: string | null
  payment_method: string | null
  status: 'a_conferir' | 'confirmado' | 'descartado'
  receipt_path: string | null
  created_at: string
  origin?: 'manual' | 'importacao' | 'bot' | 'sefaz' | 'recorrencia'
}

export type Situacao = 'todos' | 'pagos' | 'a_pagar' | 'a_conferir'

export interface LinhaVenda { payment_method: string; channel: string; amount_cents: number; orders?: number | null }

export const contas = (rid: string) =>
  com((sb) => sb.from('fin_accounts').select('*').eq('restaurant_id', rid).order('sort'))

export const socios = (rid: string) =>
  com((sb) => sb.from('fin_partners').select('*').eq('restaurant_id', rid).order('name'))

export const lancamentos = (rid: string, filtro: FiltroLancamentos = {}) =>
  com((sb) => {
    let q = sb.from('fin_entries').select('*').eq('restaurant_id', rid)
    if (filtro.from) q = q.gte('competence_on', filtro.from)
    if (filtro.to) q = q.lte('competence_on', filtro.to)
    if (filtro.status) q = q.eq('status', filtro.status)
    if (filtro.kind) q = q.eq('kind', filtro.kind)
    if (filtro.accountId) q = q.eq('account_id', filtro.accountId)
    return q.order('competence_on', { ascending: false }).order('created_at', { ascending: false })
  })

/**
 * Lançamentos do Livro caixa no período [from, to]. A data de um lançamento pago é o dia do pagamento (paid_on);
 * a de um a pagar é a competência. Descartados nunca entram.
 */
export const lancamentosLivro = (rid: string, p: { from: string; to: string; accountId?: string; situacao: Situacao }) =>
  com((sb) => {
    let q = sb.from('fin_entries').select('*').eq('restaurant_id', rid)
    if (p.accountId) q = q.eq('account_id', p.accountId)
    const pagoNoPeriodo = `and(paid_on.gte.${p.from},paid_on.lte.${p.to})`
    const abertoNoPeriodo = `and(paid_on.is.null,competence_on.gte.${p.from},competence_on.lte.${p.to})`
    if (p.situacao === 'pagos') q = q.eq('status', 'confirmado').gte('paid_on', p.from).lte('paid_on', p.to)
    else if (p.situacao === 'a_pagar') q = q.eq('status', 'confirmado').is('paid_on', null).gte('competence_on', p.from).lte('competence_on', p.to)
    else if (p.situacao === 'a_conferir') q = q.eq('status', 'a_conferir').or(`${pagoNoPeriodo},${abertoNoPeriodo}`)
    else q = q.neq('status', 'descartado').or(`${pagoNoPeriodo},${abertoNoPeriodo}`)
    return q.order('created_at', { ascending: true })
  })

export const marcarPago = (id: string, dia: string) => com((sb) => sb.from('fin_entries').update({ paid_on: dia }).eq('id', id))

export const aprovarLancamento = (id: string, userId: string, agora: Date = new Date()) =>
  com((sb) =>
    sb.from('fin_entries').update({ status: 'confirmado', reviewed_by: userId, reviewed_at: agora.toISOString() }).eq('id', id),
  )

/** Endereço do comprovante, válido por 60 segundos. */
export const urlComprovante = (path: string) =>
  com<{ signedUrl: string }>((sb) => sb.storage.from('fin-comprovantes').createSignedUrl(path, 60))

export const salvarLancamento = (input: LancamentoInput) =>
  com((sb) => {
    const { id, ...resto } = input
    return id ? sb.from('fin_entries').update(resto).eq('id', id).select().single() : sb.from('fin_entries').insert(resto).select().single()
  })

export const excluirLancamento = (id: string) => com((sb) => sb.from('fin_entries').delete().eq('id', id))

/** Despesa fixa gerada pela recorrência não é apagada (voltaria na próxima geração): fica descartada. */
export const descartarLancamento = (id: string) => com((sb) => sb.from('fin_entries').update({ status: 'descartado' }).eq('id', id))

export const totaisMes = (rid: string, from: string, to: string) =>
  com((sb) => sb.rpc('fin_month_totals', { rid, p_from: from, p_to: to }))

export const vendasDias = (rid: string, from: string, to: string) =>
  com((sb) => sb.rpc('fin_sales_days', { rid, p_from: from, p_to: to }))

/**
 * Substitui as vendas do dia digitadas por forma: apaga as linhas do dia e grava as informadas. As linhas
 * importadas sem forma ('nao_informado') não aparecem no formulário e ficam como estão.
 * Não é atômico: se a gravação falhar depois de apagar, o dia fica sem linhas até salvar de novo.
 */
export const salvarVendaDia = (rid: string, day: string, linhas: LinhaVenda[]) =>
  com(async (sb) => {
    const apagou = await sb.from('fin_sales_daily').delete().eq('restaurant_id', rid).eq('day', day).neq('payment_method', 'nao_informado')
    if (apagou.error || !linhas.length) return apagou
    return sb.from('fin_sales_daily').insert(linhas.map((l) => ({ restaurant_id: rid, day, ...l })))
  })

export const caixaDias = (rid: string, from: string, to: string) =>
  com((sb) => sb.rpc('fin_cash_days', { rid, p_from: from, p_to: to }))

export const saldoCaixa = (rid: string, until: string) => com((sb) => sb.rpc('fin_cash_balance', { rid, p_until: until }))

export const contasAPagar = (rid: string) => com((sb) => sb.rpc('fin_open_payables', { rid }))

export const movimentosSocios = (rid: string, from: string, to: string) =>
  com((sb) => sb.rpc('fin_partner_moves', { rid, p_from: from, p_to: to }))

export const meses = (rid: string, from: string, to: string) =>
  com((sb) => sb.from('fin_months').select('*').eq('restaurant_id', rid).gte('month', from).lte('month', to).order('month'))

export const fecharMes = (rid: string, month: string) => com((sb) => sb.rpc('fin_close_month', { rid, p_month: month }))

export const reabrirMes = (rid: string, month: string, motivo: string) =>
  com((sb) => sb.rpc('fin_reopen_month', { rid, p_month: month, p_reason: motivo }))

export const garantirRecorrencias = (rid: string, month: string) =>
  com((sb) => sb.rpc('fin_ensure_recurring', { rid, p_month: month }))

export const config = (rid: string) => com((sb) => sb.from('fin_settings').select('*').eq('restaurant_id', rid).maybeSingle())

export const salvarConfig = (rid: string, patch: Record<string, unknown>) =>
  com((sb) => sb.from('fin_settings').upsert({ restaurant_id: rid, ...patch }, { onConflict: 'restaurant_id' }))

export const cardapio = (rid: string) =>
  com((sb) => sb.from('menu_items').select('*, menu_item_prices(*)').eq('restaurant_id', rid).order('name'))

export const vendasCardapio = (rid: string) =>
  com((sb) => sb.from('menu_sales').select('item_id, period_start, period_end, quantity, amount_cents').eq('restaurant_id', rid))

export const salvarPreco = (itemId: string, since: string, priceCents: number, costCents: number | null) =>
  com((sb) =>
    sb.from('menu_item_prices').upsert({ item_id: itemId, since, price_cents: priceCents, cost_cents: costCents }, { onConflict: 'item_id,since' }),
  )

/** Prato novo: cria o item e grava o primeiro preço (sem custo). Se o preço falhar, o prato fica sem preço. */
export async function novoPrato(rid: string, p: { nome: string; categoria: string; precoCents: number }, hoje: string): Promise<Resposta> {
  const c = await com<{ id: string }>((sb) =>
    sb.from('menu_items').insert({ restaurant_id: rid, name: p.nome, category: p.categoria, active: true }).select('id').maybeSingle())
  if (c.error || !c.data) return { data: null, error: c.error ?? { message: 'sem id' } }
  return com((sb) => sb.from('menu_item_prices').insert({ item_id: c.data!.id, since: hoje, price_cents: p.precoCents, cost_cents: null }))
}

/** Envia o comprovante e devolve o nome (sem o bucket), que é o que vai em fin_entries.receipt_path. */
export async function enviarComprovante(rid: string, file: File, timezone: string = PADRAO_FUSO, agora: Date = new Date()): Promise<Resposta<string>> {
  const sb = getSupabase()
  if (!sb) return SEM_CONFIG
  const nome = file.name.replace(/[^A-Za-z0-9._-]/g, '-')
  const [yyyy, mm] = mesAtual(timezone, agora).split('-')
  const path = `${rid}/${yyyy}/${mm}/${crypto.randomUUID()}-${nome}`
  try {
    const { error } = await sb.storage.from('fin-comprovantes').upload(path, file, { contentType: file.type || undefined })
    return error ? { data: null, error: error as ErroApi } : { data: path, error: null }
  } catch (e) {
    return { data: null, error: { message: e instanceof Error ? e.message : String(e) } }
  }
}

export const aliases = (rid: string) =>
  com((sb) => sb.from('fin_aliases').select('text_norm, account_id').eq('restaurant_id', rid))

export const upsertAlias = (rid: string, textNorm: string, accountId: string) =>
  com((sb) => sb.from('fin_aliases').upsert({ restaurant_id: rid, text_norm: textNorm, account_id: accountId }, { onConflict: 'restaurant_id,text_norm' }))

/** Últimos lançamentos confirmados (do mais recente ao mais antigo), para sugerir a conta. */
export const historicoLancamentos = (rid: string, limite = 500) =>
  com((sb) =>
    sb.from('fin_entries').select('description, supplier, account_id').eq('restaurant_id', rid).eq('status', 'confirmado')
      .order('created_at', { ascending: false }).limit(limite),
  )

export interface RecorrenciaInput {
  restaurant_id: string
  description: string
  supplier?: string | null
  account_id: string
  partner_id?: string | null
  amount_cents: number
  due_day: number
  payment_method?: string | null
  starts_on: string
}

export const salvarRecorrencia = (input: RecorrenciaInput) => com((sb) => sb.from('fin_recurring').insert(input))

export interface FolhaInput {
  restaurant_id: string
  parent_id: string
  name: string
  dre_group: string
  affects_cash: boolean
  sort: number
  partner_kind?: 'pro_labore'
}

export const novoSocio = (rid: string, name: string) =>
  com<{ id: string }>((sb) => sb.from('fin_partners').insert({ restaurant_id: rid, name }).select().single())

export const atualizarSocio = (id: string, patch: { name?: string; active?: boolean }) =>
  com((sb) => sb.from('fin_partners').update(patch).eq('id', id))

/** Cria uma folha (level 'folha') dentro de uma conta. partner_kind só é aceito para o pró-labore de sócio. */
export const novaFolha = (input: FolhaInput) =>
  com((sb) => sb.from('fin_accounts').insert({ level: 'folha', active: true, ...input }))

/** Só nome e situação mudam: grupo, nível e tipo de sócio ficam como estão. */
export const atualizarConta = (id: string, patch: { name?: string; active?: boolean }) =>
  com((sb) => sb.from('fin_accounts').update(patch).eq('id', id))

export const recorrencias = (rid: string) =>
  com((sb) => sb.from('fin_recurring').select('*').eq('restaurant_id', rid).order('description'))

export const atualizarRecorrencia = (
  id: string,
  patch: { description?: string; amount_cents?: number; due_day?: number; active?: boolean },
) => com((sb) => sb.from('fin_recurring').update(patch).eq('id', id))

export interface MesPatch { staff_count?: number | null; orders?: number | null; ticket_salao_cents?: number | null; ticket_delivery_cents?: number | null }

/**
 * Grava os dados do mês. O app só pode alterar estas colunas (fechar/reabrir é por função), então não usa
 * upsert com update de restaurant_id/month: cria a linha se faltar e depois altera só os dados.
 */
export const salvarMes = (rid: string, month: string, patch: MesPatch) =>
  com(async (sb) => {
    const criou = await sb.from('fin_months').upsert({ restaurant_id: rid, month, ...patch }, { onConflict: 'restaurant_id,month', ignoreDuplicates: true })
    if (criou.error) return criou
    return sb.from('fin_months').update(patch).eq('restaurant_id', rid).eq('month', month)
  })

export const membrosAtivos = (rid: string) =>
  com<Array<{ id: string }>>((sb) => sb.from('members_public').select('id').eq('restaurant_id', rid).eq('active', true))

export interface MensagemBot {
  id: string
  external_id: string
  sender_name: string
  sender_phone: string
  kind: 'imagem' | 'pdf' | 'texto'
  text: string
  media_path: string | null
  status: 'recebida' | 'lancada' | 'ignorada' | 'erro'
  error: string | null
  entry_id: string | null
  duplicate_of: string | null
  created_at: string
}

/** Fila do Conferir: lançamentos a conferir, do mais antigo para o mais novo. */
export const filaConferir = (rid: string) =>
  com<Entrada[]>((sb) => sb.from('fin_entries').select('*').eq('restaurant_id', rid).eq('status', 'a_conferir').order('created_at', { ascending: true }))

/** Lançamentos por id (para o aviso de possível duplicado). */
export const lancamentosPorId = (ids: string[]) =>
  com<Entrada[]>((sb) => sb.from('fin_entries').select('*').in('id', ids))

export const mensagensBot = (rid: string, desde: string) =>
  com<MensagemBot[]>((sb) => sb.from('fin_bot_messages').select('*').eq('restaurant_id', rid).gte('created_at', desde).order('created_at', { ascending: true }))

/** Mensagens do bot ligadas a estes lançamentos (sem limite de data). */
export const mensagensDosLancamentos = (rid: string, entryIds: string[]) =>
  com<MensagemBot[]>((sb) => sb.from('fin_bot_messages').select('*').eq('restaurant_id', rid).in('entry_id', entryIds).order('created_at', { ascending: false }))

export const dispensarMensagem = (id: string) => com((sb) => sb.rpc('fin_bot_dismiss', { p_id: id }))

export const contarConferir = (rid: string) =>
  com<number>(async (sb) => {
    const r = await sb.from('fin_entries').select('id', { count: 'exact', head: true }).eq('restaurant_id', rid).eq('status', 'a_conferir')
    return { data: r.count ?? 0, error: r.error }
  })

export interface GrupoBot { group_jid: string; name: string; restaurant_id: string | null; linked_at: string | null }

/** Grupos do WhatsApp que a RLS deixa ver: ligados aos restaurantes do suporte e os sem restaurante. */
export const gruposBot = () =>
  com<GrupoBot[]>((sb) => sb.from('fin_bot_groups').select('group_jid, name, restaurant_id, linked_at').order('created_at', { ascending: true }))
export const ligarGrupo = (groupJid: string, rid: string) =>
  com((sb) => sb.rpc('fin_bot_link_group', { p_group_jid: groupJid, rid }))
export const desligarGrupo = (groupJid: string) =>
  com((sb) => sb.rpc('fin_bot_unlink_group', { p_group_jid: groupJid }))
