// Notas fiscais de compra (SEFAZ): leitura das notas, envio de XML e certificado A1 pelas Edge Functions.
// A senha e o .pfx só passam por functions.invoke; não ficam em estado nem em log.
import { getSupabase } from '../lib/supabase'
import { com, type Entrada, type ErroApi, type Resposta } from './api'

export type SituacaoNota = 'resumo' | 'lancada' | 'cancelada' | 'recusada'

export interface Nota {
  id: string
  restaurant_id: string
  chave: string
  numero: string | null
  emitida_em: string | null
  emitente_nome: string | null
  valor_cents: number | null
  situacao: SituacaoNota
  motivo: string | null
  origem: 'xml' | 'sefaz'
  alerta_dispensado: boolean
  created_at?: string
  /** Quantos lançamentos (parcelas) a nota gerou; só na lista do mês. */
  parcelas?: number
  /** Status de cada lançamento ligado à nota; só na lista do mês. */
  statusLancamentos?: string[]
}

export interface ItemNota {
  id: string
  n: number
  descricao: string | null
  unidade: string | null
  quantidade: number | string | null
  valor_cents: number | null
  codigo?: string | null
  valor_unit_cents?: number | null
}

export interface LancamentoDaNota {
  parcela: number
  entry: Entrada | null
}

export interface NotaDetalhe {
  nota: Nota
  itens: ItemNota[]
  lancamentos: LancamentoDaNota[]
}

export interface ResultadoXml { nome: string; texto: string }

export interface StatusCertificado {
  cnpj: string | null
  titular: string | null
  valido_ate: string | null
  ultima_em: string | null
  proxima_em: string | null
  ultimo_status: string | null
  ultimo_erro: string | null
  notas_ultima: number
}

export interface DadosCertificado { cnpj: string; titular: string; validoAte: string }

export interface LigacaoNota {
  entry_id: string; nfe_id: string; numero: string | null; emitente_nome: string | null
  /** Valor total da nota (todas as parcelas). */
  valor_cents?: number | null
  /** Lançamento parecido que já existia quando a nota foi lançada ("Parece repetido de …"). */
  duplicate_of: string | null
}

const COLUNAS_ITEM = 'id, nfe_id, n, codigo, descricao, unidade, quantidade, valor_unit_cents, valor_cents'
const COLUNAS_NOTA = 'id, restaurant_id, chave, numero, emitida_em, emitente_nome, valor_cents, situacao, motivo, origem, alerta_dispensado, created_at'
export const MAX_XMLS = 50
export const MSG_MUITOS_ARQUIVOS = `No máximo ${MAX_XMLS} arquivos por vez.`
export const MSG_ERRO_ENVIO = 'Não foi possível enviar. Tente de novo.'

type NotaComContagem = Nota & { fin_nfe_lancamentos?: Array<{ fin_entries: { status: string } | null }> | null }

/** Notas do mês [from, to]: pela data de emissão; sem emissão, pela data em que chegaram ao Hub. Com as parcelas. */
export async function notas(rid: string, from: string, to: string): Promise<Resposta<Nota[]>> {
  const depois = new Date(Date.parse(`${to}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10)
  const r = await com<NotaComContagem[]>((sb) =>
    sb.from('fin_nfe').select(`${COLUNAS_NOTA}, fin_nfe_lancamentos(fin_entries!fin_nfe_lancamentos_entry_id_fkey(status))`).eq('restaurant_id', rid)
      .or(`and(emitida_em.gte.${from},emitida_em.lte.${to}),and(emitida_em.is.null,created_at.gte.${from},created_at.lt.${depois})`)
      .order('emitida_em', { ascending: false, nullsFirst: false }).order('created_at', { ascending: false }),
  )
  if (r.error) return { data: null, error: r.error }
  return {
    data: (r.data ?? []).map(({ fin_nfe_lancamentos: l, ...n }) => {
      const statusLancamentos = (l ?? []).flatMap((x) => (x.fin_entries ? [x.fin_entries.status] : []))
      return { ...n, parcelas: (l ?? []).length, statusLancamentos }
    }),
    error: null,
  }
}

export async function nota(id: string): Promise<Resposta<NotaDetalhe>> {
  const n = await com<Nota>((sb) => sb.from('fin_nfe').select(COLUNAS_NOTA).eq('id', id).maybeSingle())
  if (n.error || !n.data) return { data: null, error: n.error ?? { message: 'nao_encontrada' } }
  const [it, lig] = await Promise.all([
    com<ItemNota[]>((sb) => sb.from('fin_nfe_itens').select(COLUNAS_ITEM).eq('nfe_id', id).order('n')),
    com<Array<{ parcela: number; entry_id: string }>>((sb) => sb.from('fin_nfe_lancamentos').select('parcela, entry_id').eq('nfe_id', id).order('parcela')),
  ])
  if (it.error || lig.error) return { data: null, error: it.error ?? lig.error }
  const links = lig.data ?? []
  const ids = links.map((l) => l.entry_id)
  const es = ids.length ? await com<Entrada[]>((sb) => sb.from('fin_entries').select('*').in('id', ids)) : null
  if (es?.error) return { data: null, error: es.error }
  const porId = new Map((es?.data ?? []).map((e) => [e.id, e]))
  return {
    data: { nota: n.data, itens: it.data ?? [], lancamentos: links.map((l) => ({ parcela: l.parcela, entry: porId.get(l.entry_id) ?? null })) },
    error: null,
  }
}

/** Desfaz um descarte feito por engano: o lançamento da nota volta para a fila da Conferir. */
export const voltarParaConferir = (entryId: string) =>
  com((sb) => sb.from('fin_entries').update({ status: 'a_conferir' }).eq('id', entryId).eq('status', 'descartado'))

/** Notas canceladas depois de aprovadas, ainda não dispensadas. */
export const alertasCancelada = (rid: string) =>
  com<Nota[]>((sb) =>
    sb.from('fin_nfe').select(COLUNAS_NOTA).eq('restaurant_id', rid).eq('situacao', 'cancelada').eq('alerta_dispensado', false)
      .order('cancelada_em', { ascending: false }),
  )

export const dispensarAlerta = (id: string) => com((sb) => sb.rpc('fin_nfe_dismiss_alert', { p_id: id }))

/** Nota de origem de cada lançamento (para o "Ver nota" da Conferir). */
export async function notasDosLancamentos(ids: string[]): Promise<Resposta<LigacaoNota[]>> {
  type Linha = { numero: string | null; emitente_nome: string | null; valor_cents: number | null }
  const r = await com<Array<{ entry_id: string; nfe_id: string; duplicate_of: string | null; fin_nfe: Linha | Linha[] | null }>>((sb) =>
    sb.from('fin_nfe_lancamentos').select('entry_id, nfe_id, duplicate_of, fin_nfe(numero, emitente_nome, valor_cents)').in('entry_id', ids),
  )
  if (r.error) return { data: null, error: r.error }
  return {
    data: (r.data ?? []).map((l) => {
      const n = Array.isArray(l.fin_nfe) ? l.fin_nfe[0] : l.fin_nfe
      return {
        entry_id: l.entry_id, nfe_id: l.nfe_id, numero: n?.numero ?? null, emitente_nome: n?.emitente_nome ?? null, valor_cents: n?.valor_cents ?? null,
        duplicate_of: l.duplicate_of ?? null,
      }
    }),
    error: null,
  }
}

/** Itens de várias notas de uma vez (para mostrar na Conferir), agrupados pela nota. */
export async function itensDasNotas(nfeIds: string[]): Promise<Resposta<Map<string, ItemNota[]>>> {
  const r = await com<Array<ItemNota & { nfe_id: string }>>((sb) => sb.from('fin_nfe_itens').select(COLUNAS_ITEM).in('nfe_id', nfeIds).order('n'))
  if (r.error) return { data: null, error: r.error }
  const m = new Map<string, ItemNota[]>()
  for (const i of r.data ?? []) m.set(i.nfe_id, [...(m.get(i.nfe_id) ?? []), i])
  return { data: m, error: null }
}

export const cnpjDoRestaurante = (rid: string) =>
  com<{ cnpj: string | null }>((sb) => sb.from('restaurants').select('cnpj').eq('id', rid).maybeSingle())

export const salvarCnpj = (rid: string, cnpj: string, uf: string) =>
  com((sb) => sb.rpc('fin_set_cnpj', { rid, p_cnpj: cnpj, p_uf: uf }))

/** Linha única; sem certificado vem tudo nulo (cnpj nulo). */
export async function statusCertificado(rid: string): Promise<Resposta<StatusCertificado>> {
  const r = await com<StatusCertificado[] | StatusCertificado>((sb) => sb.rpc('fin_nfe_cert_status', { rid }))
  if (r.error) return { data: null, error: r.error }
  const linha = Array.isArray(r.data) ? r.data[0] : r.data
  return { data: linha ?? null, error: null }
}

function lerTexto(file: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const fr = new FileReader()
    fr.onload = () => resolve(String(fr.result ?? ''))
    fr.onerror = () => reject(fr.error)
    fr.readAsText(file)
  })
}

function lerBase64(file: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const fr = new FileReader()
    fr.onload = () => resolve(String(fr.result ?? '').replace(/^data:[^,]*,/, ''))
    fr.onerror = () => reject(fr.error)
    fr.readAsDataURL(file)
  })
}

async function textoDoErro(error: unknown, campo: 'erro' | 'error'): Promise<string> {
  try {
    const ctx = (error as { context?: { json?: () => Promise<Record<string, unknown>> } }).context
    const v = (await ctx?.json?.())?.[campo]
    return typeof v === 'string' ? v : ''
  } catch {
    return ''
  }
}

export async function enviarXmls(rid: string, files: File[]): Promise<Resposta<ResultadoXml[]>> {
  if (files.length > MAX_XMLS) return { data: null, error: { message: MSG_MUITOS_ARQUIVOS } }
  const sb = getSupabase()
  if (!sb) return { data: null, error: { message: 'config' } }
  try {
    const arquivos = await Promise.all(files.map(async (f) => ({ nome: f.name, xml: await lerTexto(f) })))
    const r = await sb.functions.invoke('fin-nfe-xml', { body: { restaurantId: rid, arquivos } })
    if (r.error) {
      const code = await textoDoErro(r.error, 'error')
      return { data: null, error: { message: code === 'too_many_files' ? MSG_MUITOS_ARQUIVOS : MSG_ERRO_ENVIO } }
    }
    return { data: ((r.data as { resultados?: ResultadoXml[] } | null)?.resultados ?? []), error: null }
  } catch {
    return { data: null, error: { message: MSG_ERRO_ENVIO } }
  }
}

/** Devolve titular/CNPJ/validade; a recusa da função (422) volta como texto em português em error.message. */
export async function enviarCertificado(rid: string, file: File, senha: string): Promise<Resposta<DadosCertificado>> {
  const sb = getSupabase()
  if (!sb) return { data: null, error: { message: 'config' } }
  try {
    const pfxBase64 = await lerBase64(file)
    const r = await sb.functions.invoke('fin-nfe-certificado', { body: { restaurantId: rid, acao: 'enviar', pfxBase64, senha } })
    if (r.error) {
      const motivo = await textoDoErro(r.error, 'erro')
      return { data: null, error: { message: motivo || MSG_ERRO_ENVIO } }
    }
    return { data: r.data as DadosCertificado, error: null }
  } catch {
    return { data: null, error: { message: MSG_ERRO_ENVIO } }
  }
}

export async function removerCertificado(rid: string): Promise<Resposta<null>> {
  const sb = getSupabase()
  if (!sb) return { data: null, error: { message: 'config' } }
  try {
    const r = await sb.functions.invoke('fin-nfe-certificado', { body: { restaurantId: rid, acao: 'remover' } })
    return r.error ? { data: null, error: { message: 'Não foi possível remover.' } as ErroApi } : { data: null, error: null }
  } catch {
    return { data: null, error: { message: 'Não foi possível remover.' } }
  }
}
