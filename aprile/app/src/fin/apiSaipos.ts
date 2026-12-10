// Importação das planilhas do Saipos: prévia e gravação (uma função do banco por arquivo, cada uma atômica).
import { com, type ErroApi, type Resposta } from './api'
import { ErroSaipos, type Leitura, type LeituraItens, type LeituraPagamentos, type LeituraPeriodo } from './saipos/ler'

export interface PreviaSaipos {
  /** Dias ('aaaa-mm-dd') do período de pagamentos com vendas digitadas à mão. */
  digitadas: string[]
  /** Meses fechados ('aaaa-mm-01') entre os de pagamentos e os de período. */
  meses_fechados: string[]
  /** Outros lançamentos de "Serviço 10%" por mês do período. */
  servico_outros: { mes: string; cents: number }[]
  /** Taxa do Saipos já paga por mês do período (valor atual). */
  taxa_paga: { mes: string; cents: number }[]
  conflitos_itens: { inicio: string; fim: string }[]
  /** Casamento de cada nome com um prato (nulo se não casou). */
  pratos: { nome: string; prato_id: string | null; prato_nome: string | null }[]
}

export type EscolhaPrato = { pratoId: string } | { criar: true }

/** Erro do supabase (`details` traz o JSON levantado pelas funções). */
export type ErroImportacao = ErroApi & { details?: string | null }

export function previaSaipos(rid: string, leituras: Leitura[]): Promise<Resposta<PreviaSaipos>> {
  const p: Record<string, unknown> = {}
  for (const l of leituras) {
    p[l.tipo] = l.tipo === 'itens'
      ? { inicio: l.inicio, fim: l.fim, nomes: l.itens.map((i) => i.nome) }
      : { inicio: l.inicio, fim: l.fim }
  }
  return com<PreviaSaipos>((sb) => sb.rpc('fin_saipos_previa', { rid, p }))
}

export const importarPeriodo = (rid: string, l: LeituraPeriodo) =>
  com<{ import_id: string; dias: number }>((sb) => sb.rpc('fin_saipos_periodo', {
    rid, p: { arquivo: l.arquivo, inicio: l.inicio, fim: l.fim, linhas_lidas: l.linhasLidas, dias: l.dias },
  }))

export const importarPagamentos = (rid: string, l: LeituraPagamentos, substituirDigitadas: boolean) =>
  com<{ import_id: string; dias: number; linhas: number }>((sb) => sb.rpc('fin_saipos_pagamentos', {
    rid,
    p: { arquivo: l.arquivo, inicio: l.inicio, fim: l.fim, linhas_lidas: l.linhasLidas, vendas: l.vendas },
    substituir_digitadas: substituirDigitadas,
  }))

/** Cada item precisa de uma escolha (pelo nome lido); sem escolha, cria o prato (o padrão da prévia). */
export const importarItens = (rid: string, l: LeituraItens, escolhas: Record<string, EscolhaPrato>) =>
  com<{ import_id: string; pratos: number; criados: number }>((sb) => sb.rpc('fin_saipos_itens', {
    rid,
    p: {
      arquivo: l.arquivo, inicio: l.inicio, fim: l.fim, linhas_lidas: l.linhasLidas,
      itens: l.itens.map((i) => {
        const e = escolhas[i.nome]
        return e && 'pratoId' in e ? { ...i, prato_id: e.pratoId } : { ...i, criar: true }
      }),
    },
  }))

const MESES = ['jan', 'fev', 'mar', 'abr', 'mai', 'jun', 'jul', 'ago', 'set', 'out', 'nov', 'dez']

/** 'aaaa-mm-dd' → 'dez/2026'. */
export const nomeMes = (d: string) => `${MESES[Number(d.slice(5, 7)) - 1]}/${d.slice(0, 4)}`
/** 'aaaa-mm-dd' → 'dd/mm/aaaa'. */
export const dataBR = (d: string) => `${d.slice(8, 10)}/${d.slice(5, 7)}/${d.slice(0, 4)}`

/** 'a', 'a e b', 'a, b e c'. */
export function emLista(xs: string[]): string {
  return xs.length <= 1 ? (xs[0] ?? '') : `${xs.slice(0, -1).join(', ')} e ${xs[xs.length - 1]}`
}

export const MSG_FORMATO_DESCONHECIDO = (nome: string) =>
  `Arquivo não reconhecido: ${nome}. Exporte do Saipos "Vendas por forma de pagamento", "Vendas por período" ou "Itens vendidos".`
export const MSG_MES_FECHADO_SAIPOS = (meses: string[]) => meses.length
  ? `Há mês fechado no período: ${emLista(meses.map(nomeMes))}. Reabra o mês para importar.`
  : 'Há mês fechado no período. Reabra o mês para importar.'
export const MSG_VENDAS_DIGITADAS = (dias: string[]) =>
  `Há vendas digitadas em ${emLista(dias.map(dataBR))}. Marque "Substituir as vendas digitadas destes dias".`
export const MSG_PERIODO_EM_CONFLITO = (periodos: { inicio: string; fim: string }[]) =>
  `Já há quantidades de pratos em ${emLista(periodos.map((p) => `${dataBR(p.inicio)} a ${dataBR(p.fim)}`))} que cruzam este arquivo.`
export const MSG_FALHA_GRAVAR = 'Não foi possível gravar. Verifique a conexão e tente de novo.'
export const MSG_FALHA_PREVIA = 'Não foi possível montar a prévia. Tente de novo.'
export const MSG_PRATOS_NAO_CARREGARAM = 'Não foi possível carregar os pratos; só dá para criar pratos novos agora.'

function detalhe(error: ErroImportacao): Record<string, unknown> {
  try {
    const d: unknown = JSON.parse(error.details ?? '')
    return d && typeof d === 'object' ? (d as Record<string, unknown>) : {}
  } catch {
    return {}
  }
}

/** Dias ('aaaa-mm-dd') de um erro vendas_digitadas; vazio para qualquer outro erro. */
export function diasDigitadas(error: ErroImportacao | null | undefined): string[] {
  if (!error || error.message !== 'vendas_digitadas') return []
  const d = detalhe(error).dias
  return Array.isArray(d) ? (d as string[]) : []
}

/** Mensagem em português para um erro de leitura (ErroSaipos) ou de uma função da importação. */
export function mensagemSaipos(error: ErroSaipos | ErroImportacao | null | undefined): string {
  if (error instanceof ErroSaipos) {
    if (error.codigo === 'formato_desconhecido') return MSG_FORMATO_DESCONHECIDO(error.arquivo)
    if (error.codigo === 'arquivo_vazio') return `Arquivo sem dados: ${error.arquivo}.`
    return `Valor negativo em ${error.arquivo} (estorno?). Corrija no Saipos e exporte de novo.`
  }
  if (!error) return MSG_FALHA_GRAVAR
  if (error.code === '42501') return 'Sem permissão para importar.'
  // FIN01: mês fechado barrado pelo fin_month_guard, sem a lista de meses.
  if (error.code === 'FIN01') return MSG_MES_FECHADO_SAIPOS([])
  const d = detalhe(error)
  switch (error.message) {
    case 'mes_fechado': return MSG_MES_FECHADO_SAIPOS(Array.isArray(d.meses) ? (d.meses as string[]) : [])
    case 'vendas_digitadas': return MSG_VENDAS_DIGITADAS(Array.isArray(d.dias) ? (d.dias as string[]) : [])
    case 'periodo_em_conflito':
      return MSG_PERIODO_EM_CONFLITO(Array.isArray(d.periodos) ? (d.periodos as { inicio: string; fim: string }[]) : [])
    case 'conta_servico_ausente': return 'Falta a folha "Serviço 10%" no plano de contas.'
    case 'formato_invalido': return 'Arquivo com dados inválidos.'
    default: return MSG_FALHA_GRAVAR
  }
}
