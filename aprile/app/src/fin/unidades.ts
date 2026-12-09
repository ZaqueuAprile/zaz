// Unidades do ficha técnica: insumo em kg/L/un, receita na unidade base g/mL/un.
import { formatBRL } from './money'

export type UnidadeInsumo = 'kg' | 'L' | 'un'
export type UnidadeBase = 'g' | 'mL' | 'un'

export function unidadeBase(u: UnidadeInsumo): UnidadeBase {
  return u === 'kg' ? 'g' : u === 'L' ? 'mL' : 'un'
}

/** Centavos por unidade base (g, mL ou un) a partir do preço por kg, L ou un. */
export function custoUnitarioBase(precoCents: number, u: UnidadeInsumo): number {
  return u === 'un' ? precoCents : precoCents / 1000
}

/** Preço (centavos) por unidade do insumo, dado o preço da unidade da nota e quantas unidades do insumo ela traz. */
export function precoPorFator(valorUnitCents: number, fator: number): number {
  return Math.round(valorUnitCents / fator)
}

export function textoConta(unidadeNota: string, fator: number, unidadeInsumo: UnidadeInsumo, valorUnitCents: number): string {
  return `1 ${unidadeNota} = ${String(fator).replace('.', ',')} ${unidadeInsumo} → ${formatBRL(precoPorFator(valorUnitCents, fator))} por ${unidadeInsumo}`
}

/** Minúsculas, sem acento, só letras e números separados por espaço. */
export function normalizar(s: string): string {
  return s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim()
}

const LIGACAO = new Set(['de', 'da', 'do', 'das', 'dos', 'e', 'com', 'a', 'o'])

/** Insumo com nome parecido com a descrição da nota: o que mais divide palavras; só se dividir ao menos uma. */
export function sugerirInsumo<T extends { id: string; nome: string }>(descricao: string, insumos: T[]): T | null {
  const util = (t: string) => normalizar(t).split(' ').filter((p) => p && !LIGACAO.has(p))
  const palavras = new Set(util(descricao))
  let melhor: T | null = null
  let melhorN = 0
  for (const i of insumos) {
    const n = util(i.nome).filter((p) => palavras.has(p)).length
    if (n > melhorN) { melhor = i; melhorN = n }
  }
  return melhor
}
