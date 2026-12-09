// Grupos do DRE (coluna fin_accounts.dre_group).
export type DreGroup =
  | 'receita'
  | 'deducoes'
  | 'cmv_comida'
  | 'cmv_bebidas'
  | 'cmv_embalagens'
  | 'cmo_eventual'
  | 'tarifas'
  | 'impostos'
  | 'ocupacao'
  | 'utilidades'
  | 'administrativas'
  | 'marketing'
  | 'manutencao'
  | 'terceirizados'
  | 'pessoal'
  | 'retirada'
  | 'financeiras'
  | 'nao_operacional'
  | 'so_caixa'

export const DRE_GROUP_LABEL: Record<DreGroup, string> = {
  receita: 'Receita',
  deducoes: 'Deduções',
  cmv_comida: 'CMV comida',
  cmv_bebidas: 'CMV bebidas',
  cmv_embalagens: 'Embalagens de venda',
  cmo_eventual: 'CMO eventual',
  tarifas: 'Tarifas de cartão',
  impostos: 'Impostos sobre venda',
  ocupacao: 'Ocupação',
  utilidades: 'Utilidades',
  administrativas: 'Administrativas',
  marketing: 'Marketing',
  manutencao: 'Manutenção',
  terceirizados: 'Terceirizados',
  pessoal: 'Pessoal',
  retirada: 'Retirada dos sócios',
  financeiras: 'Despesas financeiras',
  nao_operacional: 'Fora do resultado (não operacional)',
  so_caixa: 'Movimentos só de caixa',
}

export const CMV_GROUPS: DreGroup[] = ['cmv_comida', 'cmv_bebidas', 'cmv_embalagens']
export const VARIAVEIS_GROUPS: DreGroup[] = [...CMV_GROUPS, 'cmo_eventual', 'tarifas', 'impostos']
export const FIXAS_GROUPS: DreGroup[] = [
  'ocupacao', 'utilidades', 'administrativas', 'marketing', 'manutencao', 'terceirizados', 'pessoal', 'retirada', 'financeiras',
]
