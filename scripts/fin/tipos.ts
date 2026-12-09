// Tipos dos leitores das planilhas de histórico. Dinheiro sempre em centavos.

export interface Pendencia {
  aba: string
  linha: number
  motivo: string
  texto?: string
}

export interface LinhaLivro {
  aba: string
  linha: number
  data: string
  descricao: string
  saida: number
  entrada: number
  pagoEm: string | null
  letraForma: string | null
  classificacao: string | null
}

export interface VendaDia {
  day: string
  cents: number
}

export interface MesMapa {
  month: string
  dias: VendaDia[]
  pedidos: number | null
  ticket: number | null
}

/** Só as linhas-folha (valor digitado ou soma de números); totais de fórmula ficam de fora. */
export interface MesDre {
  month: string
  linhas: { rotulo: string; linha: number; cents: number }[]
}

export interface CustoFixo {
  descricao: string
  cents: number
}

export interface Consumo {
  aba: string
  /** `linha`: linha da planilha (para as pendências). */
  itens: { day: string; cents: number; obs: string | null; linha: number }[]
}

export interface PratoPlanilha {
  linha: number
  nome: string
  letraA: string | null
  letraB: string | null
  quantidade: number | null
  valorTotal: number | null
  preco: number | null
  custo: number | null
}

export interface Leitura<T> {
  itens: T
  pendencias: Pendencia[]
}
