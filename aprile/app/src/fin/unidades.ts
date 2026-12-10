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

export interface SugestaoLigacao {
  /** 'ignorar' quando o NCM diz que não é comida nem bebida (uniforme, limpeza, embalagem...). */
  acao: 'ligar' | 'ignorar'
  /** Insumo que já existe com nome parecido e a mesma unidade; nulo = criar um novo com `nomeNovo`. */
  insumoId: string | null
  nomeNovo: string
  unidade: UnidadeInsumo
  /** Quantas unidades do insumo vêm em 1 unidade da nota; nulo quando não dá para saber (caixa sem tamanho). */
  fator: number | null
  /** Dá para aplicar sem conferir: conversão certa (medida na nota ou na descrição) e NCM conhecido. */
  segura: boolean
}

const MEDIDA: Record<string, [UnidadeInsumo, number]> = {
  KG: ['kg', 1], KGS: ['kg', 1], KILO: ['kg', 1], G: ['kg', 0.001], GR: ['kg', 0.001], GRS: ['kg', 0.001],
  L: ['L', 1], LT: ['L', 1], LTS: ['L', 1], LITRO: ['L', 1], ML: ['L', 0.001],
}
const TAMANHO = /(?:(\d+)\s*X\s*)?(\d+(?:[.,]\d+)?)\s*(KGS?|GRS?|G|LTS?|L|ML)(?![A-Z])/i
const arred = (n: number) => Math.round(n * 1e6) / 1e6

/** Comida e bebida pelo NCM: capítulos 01 a 22 e o sal (2501). */
function ehComida(ncm: string): boolean {
  const cap = Number(ncm.slice(0, 2))
  return (cap >= 1 && cap <= 22) || ncm.startsWith('2501')
}

/** Sugere como ligar um item de nota a um insumo, pela unidade da nota, pelo tamanho na descrição e pelo NCM. */
export function sugerirLigacao<T extends { id: string; nome: string; unidade: UnidadeInsumo }>(
  item: { descricao: string | null; unidade: string | null; ncm?: string | null },
  insumos: T[],
): SugestaoLigacao {
  const descricao = (item.descricao ?? '').trim()
  const un = (item.unidade ?? '').trim().toUpperCase()
  const ncm = (item.ncm ?? '').replace(/\D/g, '')
  const tam = TAMANHO.exec(descricao)

  let unidade: UnidadeInsumo = 'un'
  let fator = 1
  let certa = false
  if (MEDIDA[un]) {
    ;[unidade, fator] = MEDIDA[un]
    certa = true
  } else if (tam) {
    const [u, mult] = MEDIDA[tam[3].toUpperCase()]
    unidade = u
    fator = arred(Number(tam[1] ?? 1) * Number(tam[2].replace(',', '.')) * mult)
    certa = true
  } else if (un === 'UN' || un === 'UND' || un === 'UNID') {
    certa = true
  } else if (un === 'DZ') {
    fator = 12
    certa = true
  }

  const semTamanho = (tam ? descricao.replace(tam[0], ' ') : descricao).replace(/\s+/g, ' ').trim().toLowerCase()
  const nomeNovo = semTamanho.charAt(0).toUpperCase() + semTamanho.slice(1)
  const existente = sugerirInsumo(nomeNovo, insumos.filter((i) => i.unidade === unidade))

  if (ncm && !ehComida(ncm)) return { acao: 'ignorar', insumoId: null, nomeNovo, unidade, fator: certa ? fator : null, segura: true }
  return { acao: 'ligar', insumoId: existente?.id ?? null, nomeNovo, unidade, fator: certa ? fator : null, segura: certa && !!ncm }
}
