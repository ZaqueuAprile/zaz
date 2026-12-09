// Faixas de meta. Os valores são pontos percentuais (28 = 28%); pct vem como fração (0.28).

export type Meta = [number | null, number | null]

export const METAS_PADRAO: Record<string, Meta> = {
  cmv: [28, 32],
  cmo: [22, 27],
  aluguel: [5, 8],
  utilidades: [3, 5],
  marketing: [1, 5],
  administrativas: [1, 5],
  manutencao: [1, 3],
  impostos: [null, 9],
  tarifas: [null, 3.5],
  lucro: [10, 15],
}

const FOLGA_PP = 2
const EPS = 1e-9

export function statusMeta(chave: string, pct: number | null, meta: Meta): 'verde' | 'amarelo' | 'vermelho' | null {
  if (pct === null) return null
  const v = pct * 100
  if (chave === 'lucro') {
    const min = meta[0]
    if (min === null || v >= min - EPS) return 'verde'
    return v >= min - FOLGA_PP - EPS ? 'amarelo' : 'vermelho'
  }
  const max = meta[1]
  if (max === null || v <= max + EPS) return 'verde'
  return v <= max + FOLGA_PP + EPS ? 'amarelo' : 'vermelho'
}
