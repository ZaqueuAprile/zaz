// Ficha técnica por ingrediente: insumos, preços, preparos, linhas de receita e custos (só dona/suporte).
import { com, MSG_ERRO, type ErroApi, type Resposta } from './api'
import type { UnidadeInsumo } from './unidades'

export const MSG_CICLO = 'Um preparo não pode usar a si mesmo.'
export const MSG_NOME_REPETIDO = 'Já existe um cadastro com esse nome.'
export const MSG_UNIDADE_EM_USO = 'A unidade não pode mudar: este insumo já tem preço, receita ou ligação com nota. Crie outro insumo.'

export function mensagemFicha(error: ErroApi | null | undefined): string {
  if (error?.message?.includes('ciclo_preparo')) return MSG_CICLO
  if (error?.message?.includes('unidade_em_uso')) return MSG_UNIDADE_EM_USO
  if (error?.code === '23505') return MSG_NOME_REPETIDO
  return MSG_ERRO
}

export type UnidadeRendimento = 'g' | 'mL' | 'un'
export type OrigemPreco = 'manual' | 'nota'

export interface PrecoInsumo {
  desde: string
  preco_cents: number
  origem: OrigemPreco
  nfe_item_id: string | null
  /** Fornecedor da nota de origem (preço 'nota'), se o Hub conseguiu seguir o vínculo. */
  fornecedor: string | null
}

export interface Insumo { id: string; nome: string; unidade: UnidadeInsumo; ativo: boolean; precos: PrecoInsumo[] }

export interface LinhaReceita {
  insumoId?: string
  preparoId?: string
  quantidade: number
  fatorCorrecao: number
  ordem: number
}

export interface Preparo {
  id: string
  nome: string
  rendimento: number
  unidade_rendimento: UnidadeRendimento
  ativo: boolean
  linhas: LinhaReceita[]
}

export interface CustoFicha {
  tipo: 'prato' | 'preparo'
  id: string
  nome: string
  custo: number | null
  completo: boolean
  faltando: string[] | null
}

/** Item de nota sem ligação para a sua unidade. O banco só lista itens com valor unitário. */
export interface ItemSemInsumo {
  emitente_cnpj: string
  emitente_nome: string | null
  codigo: string
  descricao: string | null
  unidade: string | null
  valor_unit_cents: number
  emitida_em: string | null
  /** NCM do item na nota mais recente; usado para sugerir ligar (comida/bebida) ou ignorar. */
  ncm?: string | null
}

/** Ligação feita (produto da nota + unidade da nota → insumo, ou ignorado quando `insumo_id` é nulo). */
export interface Ligacao {
  emitente_cnpj: string
  emitente_nome: string | null
  codigo: string
  /** Unidade da nota já normalizada (maiúsculas, sem espaços); '' se a nota não trazia unidade. */
  unidade_nota: string
  descricao: string | null
  insumo_id: string | null
  insumo_nome: string | null
  fator: number | null
}

export type DonoReceita = { menuItemId: string } | { preparoId: string }

const um = <T>(x: T | T[] | null | undefined): T | null => (Array.isArray(x) ? (x[0] ?? null) : (x ?? null))

type PrecoBruto = {
  desde: string; preco_cents: number | string; origem: OrigemPreco; nfe_item_id: string | null
  fin_nfe_itens?: { fin_nfe?: { emitente_nome: string | null } | Array<{ emitente_nome: string | null }> | null } | Array<unknown> | null
}

export async function insumos(rid: string): Promise<Resposta<Insumo[]>> {
  const r = await com<Array<Omit<Insumo, 'precos'> & { fin_insumo_precos: PrecoBruto[] | null }>>((sb) =>
    sb.from('fin_insumos')
      .select('id, nome, unidade, ativo, fin_insumo_precos(desde, preco_cents, origem, nfe_item_id, fin_nfe_itens(fin_nfe(emitente_nome)))')
      .eq('restaurant_id', rid).order('nome'),
  )
  if (r.error) return { data: null, error: r.error }
  return {
    data: (r.data ?? []).map(({ fin_insumo_precos, ...i }) => ({
      ...i,
      precos: (fin_insumo_precos ?? []).map((p) => {
        const item = um(p.fin_nfe_itens as { fin_nfe?: unknown } | null)
        const nota = um(item?.fin_nfe as { emitente_nome: string | null } | Array<{ emitente_nome: string | null }> | null)
        return { desde: p.desde, preco_cents: Number(p.preco_cents), origem: p.origem, nfe_item_id: p.nfe_item_id, fornecedor: nota?.emitente_nome ?? null }
      }),
    })),
    error: null,
  }
}

export const salvarInsumo = (rid: string, i: { id?: string; nome: string; unidade: UnidadeInsumo; ativo: boolean }) =>
  com<{ id: string }>((sb) => {
    const dados = { nome: i.nome.trim(), unidade: i.unidade, ativo: i.ativo }
    return i.id
      ? sb.from('fin_insumos').update(dados).eq('restaurant_id', rid).eq('id', i.id)
      : sb.from('fin_insumos').insert({ restaurant_id: rid, ...dados }).select('id').maybeSingle()
  })

export const salvarPrecoManual = (rid: string, insumoId: string, desde: string, precoCents: number) =>
  com((sb) =>
    sb.from('fin_insumo_precos').upsert(
      { restaurant_id: rid, insumo_id: insumoId, desde, preco_cents: precoCents, origem: 'manual' },
      { onConflict: 'insumo_id,desde,origem' },
    ),
  )

type LinhaBruta = { insumo_id: string | null; componente_preparo_id: string | null; quantidade: number | string; fator_correcao: number | string; ordem: number }
const deBruta = (l: LinhaBruta): LinhaReceita => ({
  ...(l.insumo_id ? { insumoId: l.insumo_id } : { preparoId: l.componente_preparo_id ?? undefined }),
  quantidade: Number(l.quantidade), fatorCorrecao: Number(l.fator_correcao), ordem: l.ordem,
})
const COLUNAS_LINHA = 'insumo_id, componente_preparo_id, quantidade, fator_correcao, ordem'

export async function preparos(rid: string): Promise<Resposta<Preparo[]>> {
  const r = await com<Array<Omit<Preparo, 'linhas'> & { fin_receita_linhas: LinhaBruta[] | null }>>((sb) =>
    sb.from('fin_preparos').select(`id, nome, rendimento, unidade_rendimento, ativo, fin_receita_linhas!fin_receita_linhas_preparo_fk(${COLUNAS_LINHA})`)
      .eq('restaurant_id', rid).order('nome'),
  )
  if (r.error) return { data: null, error: r.error }
  return {
    data: (r.data ?? []).map(({ fin_receita_linhas, ...p }) => ({
      ...p, rendimento: Number(p.rendimento),
      linhas: (fin_receita_linhas ?? []).map(deBruta).sort((a, b) => a.ordem - b.ordem),
    })),
    error: null,
  }
}

export const salvarPreparo = (rid: string, p: { id?: string; nome: string; rendimento: number; unidadeRendimento: UnidadeRendimento }) =>
  com<{ id: string }>((sb) => {
    const dados = { nome: p.nome.trim(), rendimento: p.rendimento, unidade_rendimento: p.unidadeRendimento }
    return p.id
      ? sb.from('fin_preparos').update(dados).eq('restaurant_id', rid).eq('id', p.id)
      : sb.from('fin_preparos').insert({ restaurant_id: rid, ...dados }).select('id').maybeSingle()
  })

const colunaDono = (d: DonoReceita) => ('menuItemId' in d ? (['menu_item_id', d.menuItemId] as const) : (['preparo_id', d.preparoId] as const))

export async function linhas(rid: string, dono: DonoReceita): Promise<Resposta<LinhaReceita[]>> {
  const [col, id] = colunaDono(dono)
  const r = await com<LinhaBruta[]>((sb) => sb.from('fin_receita_linhas').select(COLUNAS_LINHA).eq('restaurant_id', rid).eq(col, id).order('ordem'))
  if (r.error) return { data: null, error: r.error }
  return { data: (r.data ?? []).map(deBruta), error: null }
}

/** Troca as linhas do dono numa transação só (RPC): se falhar, a receita antiga continua. */
export const salvarLinhas = (rid: string, dono: DonoReceita, novas: LinhaReceita[]): Promise<Resposta> =>
  com((sb) =>
    sb.rpc('fin_salvar_receita', {
      rid,
      p_menu_item: 'menuItemId' in dono ? dono.menuItemId : null,
      p_preparo: 'preparoId' in dono ? dono.preparoId : null,
      p_linhas: novas.map((l) => ({
        insumo_id: l.insumoId ?? null, componente_preparo_id: l.preparoId ?? null,
        quantidade: l.quantidade, fator_correcao: l.fatorCorrecao, ordem: l.ordem,
      })),
    }),
  )

export const custos = (rid: string) =>
  com<CustoFicha[]>((sb) => sb.rpc('fin_custo_fichas', { rid })).then((r) =>
    r.data ? { ...r, data: r.data.map((c) => ({ ...c, custo: c.custo === null ? null : Number(c.custo) })) } : r)

export const itensSemInsumo = (rid: string) => com<ItemSemInsumo[]>((sb) => sb.rpc('fin_itens_sem_insumo', { rid }))

export const ligarItem = (rid: string, cnpj: string, codigo: string, unidade: string | null, insumoId: string | null, fator: number | null) =>
  com((sb) => sb.rpc('fin_ligar_item', { rid, p_cnpj: cnpj, p_codigo: codigo, p_unidade: unidade, p_insumo: insumoId, p_fator: fator }))

export const ligacoes = (rid: string) =>
  com<Ligacao[]>((sb) => sb.rpc('fin_ligacoes', { rid })).then((r) =>
    r.data ? { ...r, data: r.data.map((l) => ({ ...l, fator: l.fator === null ? null : Number(l.fator) })) } : r)

/** Apaga a ligação; o item volta para "Itens de notas sem insumo". Os preços já gravados ficam. */
export const desligar = (rid: string, l: Pick<Ligacao, 'emitente_cnpj' | 'codigo' | 'unidade_nota'>) =>
  com((sb) =>
    sb.from('fin_insumo_ligacoes').delete()
      .eq('restaurant_id', rid).eq('emitente_cnpj', l.emitente_cnpj).eq('codigo', l.codigo).eq('unidade_nota', l.unidade_nota),
  )

/** Preços do mais novo ao mais antigo; no mesmo dia, o digitado vem antes da nota. */
export function precosOrdenados(precos: PrecoInsumo[]): PrecoInsumo[] {
  return [...precos].sort((a, b) => (a.desde === b.desde ? (a.origem === b.origem ? 0 : a.origem === 'manual' ? -1 : 1) : a.desde < b.desde ? 1 : -1))
}

export const precoVigenteInsumo = (precos: PrecoInsumo[]): PrecoInsumo | null => precosOrdenados(precos)[0] ?? null
