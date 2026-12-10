// Leitores das planilhas exportadas do Saipos (xlsx): vendas por forma de pagamento, vendas por período
// e itens vendidos. Funções puras sobre a aba do exceljs; o exceljs só é carregado (import()) em lerArquivo.
import type { Worksheet } from 'exceljs'
import { parseBRL } from '../money.ts'

export type Origem = 'salao' | 'delivery'
export type Forma = 'dinheiro' | 'pix' | 'debito' | 'credito' | 'externa' | 'fiado'

export interface LeituraPagamentos {
  tipo: 'pagamentos'
  arquivo: string
  inicio: string
  fim: string
  linhasLidas: number
  vendas: { dia: string; forma: Forma; cents: number }[]
  formasDesconhecidas: string[]
}

export interface LeituraPeriodo {
  tipo: 'periodo'
  arquivo: string
  inicio: string
  fim: string
  linhasLidas: number
  dias: { dia: string; channel: Origem; total_cents: number; taxa_cents: number; pedidos: number }[]
  pedidos: number
  cancelados: number
  origensDesconhecidas: string[]
}

export interface LeituraItens {
  tipo: 'itens'
  arquivo: string
  inicio: string
  fim: string
  linhasLidas: number
  itens: { nome: string; quantidade: number; cents: number }[]
  /** Itens cuja quantidade não era inteira e foi arredondada (o app avisa). */
  quantidadesArredondadas: string[]
}

export type Leitura = LeituraPagamentos | LeituraPeriodo | LeituraItens

export type CodigoErroSaipos = 'formato_desconhecido' | 'arquivo_vazio' | 'valor_negativo'

export class ErroSaipos extends Error {
  codigo: CodigoErroSaipos
  arquivo: string
  constructor(codigo: CodigoErroSaipos, arquivo: string) {
    super(`${codigo}: ${arquivo}`)
    this.name = 'ErroSaipos'
    this.codigo = codigo
    this.arquivo = arquivo
  }
}

const COM_ACENTO = 'áàâãäéèêëíìîïóòôõöúùûüçÁÀÂÃÄÉÈÊËÍÌÎÏÓÒÔÕÖÚÙÛÜÇ'
const SEM_ACENTO = 'aaaaaeeeeiiiiooooouuuucAAAAAEEEEIIIIOOOOOUUUUC'
const TRADUZ = new Map([...COM_ACENTO].map((c, i) => [c, SEM_ACENTO[i]]))
// O que o \s do Postgres casa (diferente do \s do JS: sem U+00A0, U+1680, U+2007, U+202F, U+FEFF; com U+0085).
const ESPACOS = /[\t\n\v\f\r \u0085\u2000-\u2006\u2008-\u200a\u2028\u2029\u205f\u3000]+/g

/**
 * Mesma regra de public.fin_norm_nome: tira acentos, minúsculas, junta espaços e apara.
 * Diferença conhecida: toLowerCase do JS e lower() do Postgres divergem em alguns caracteres fora do
 * português (ex.: 'İ' vira 'i̇' no JS e 'i' no Postgres); para nomes em pt-BR o resultado é o mesmo.
 */
export function normNome(s: string): string {
  const semAcento = [...s].map((c) => TRADUZ.get(c) ?? c).join('')
  return semAcento.toLowerCase().replace(ESPACOS, ' ').replace(/^ +| +$/g, '')
}

/** Valor "cru" da célula: resultado se for fórmula, texto se for rich text ou hiperlink. */
function cru(v: unknown): unknown {
  if (v === null || v === undefined || v instanceof Date || typeof v !== 'object') return v ?? null
  const o = v as Record<string, unknown>
  if ('result' in o || 'formula' in o || 'sharedFormula' in o) return o.result ?? null
  if (Array.isArray(o.richText)) return (o.richText as { text: string }[]).map((t) => t.text).join('')
  if (typeof o.text === 'string') return o.text
  return o
}

function vazio(v: unknown): boolean {
  const c = cru(v)
  return c === null || (typeof c === 'string' && c.trim() === '')
}

function texto(v: unknown): string {
  const c = cru(v)
  return typeof c === 'string' || typeof c === 'number' ? String(c) : ''
}

/** Reais (número ou texto '268.4' / '1.234,56') → centavos, arredondados uma vez; vazio ou inválido → null. */
export function centavos(v: unknown): number | null {
  const c = cru(v)
  if (typeof c === 'number') return Number.isFinite(c) ? Math.round(c * 100) : null
  if (typeof c === 'string' && c.trim() !== '') return parseBRL(c)
  return null
}

/** 'dd/mm/aaaa', com ou sem hora depois, ou Date (dia em UTC, como o exceljs grava) → 'aaaa-mm-dd'. */
export function dataIso(v: unknown): string | null {
  const c = cru(v)
  let a: number, m: number, d: number
  if (c instanceof Date) {
    if (Number.isNaN(c.getTime())) return null
    ;[a, m, d] = [c.getUTCFullYear(), c.getUTCMonth() + 1, c.getUTCDate()]
  } else if (typeof c === 'string') {
    const x = c.trim().match(/^(\d{2})\/(\d{2})\/(\d{4})(?:[ ,T].*)?$/)
    if (!x) return null
    ;[d, m, a] = [Number(x[1]), Number(x[2]), Number(x[3])]
    const t = new Date(Date.UTC(a, m - 1, d))
    if (t.getUTCFullYear() !== a || t.getUTCMonth() !== m - 1 || t.getUTCDate() !== d) return null
  } else {
    return null
  }
  return `${String(a).padStart(4, '0')}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`
}

/** Quantidade de um item: número, ou texto '12' / '1,5' / '-1'. */
function quantidade(v: unknown): number | null {
  const c = cru(v)
  if (typeof c === 'number') return Number.isFinite(c) ? c : null
  if (typeof c === 'string' && /^-?\d+(?:[.,]\d+)?$/.test(c.trim())) return Number(c.trim().replace(',', '.'))
  return null
}

/** Células não vazias da linha, com o texto normalizado: coluna → texto. */
function cabecalho(ws: Worksheet, linha: number): Map<number, string> {
  const m = new Map<number, string>()
  ws.getRow(linha).eachCell({ includeEmpty: false }, (cell, col) => {
    const t = normNome(texto(cell.value))
    if (t) m.set(col, t)
  })
  return m
}

function coluna(cab: Map<number, string>, nome: string): number | null {
  for (const [col, t] of cab) if (t === nome) return col
  return null
}

function linhaVazia(ws: Worksheet, linha: number): boolean {
  let vazia = true
  ws.getRow(linha).eachCell({ includeEmpty: false }, (cell) => {
    if (!vazio(cell.value)) vazia = false
  })
  return vazia
}

/** Valor da célula em centavos; vazio vale null; texto que não é valor torna o arquivo inválido; negativo é recusado. */
function centavosDaCelula(v: unknown, arquivo: string): number | null {
  if (vazio(v)) return null
  const c = centavos(v)
  if (c === null) throw new ErroSaipos('formato_desconhecido', arquivo)
  if (c < 0) throw new ErroSaipos('valor_negativo', arquivo)
  return c
}

const FORMAS: Record<string, Forma> = { credito: 'credito', debito: 'debito', pix: 'pix', dinheiro: 'dinheiro', fiado: 'fiado' }
const ORIGENS: Record<string, Origem> = { salao: 'salao', ficha: 'salao', delivery: 'delivery', entrega: 'delivery', retirada: 'delivery' }

/** Guarda o primeiro texto (aparado) de cada nome normalizado ainda não visto. */
function avisar(lista: string[], vistos: Set<string>, original: string): void {
  const n = normNome(original)
  if (vistos.has(n)) return
  vistos.add(n)
  lista.push(original.replace(ESPACOS, ' ').trim())
}

function lerPagamentos(ws: Worksheet, arquivo: string): LeituraPagamentos {
  const cab = cabecalho(ws, 1)
  const colForma = coluna(cab, 'forma de pagamento')!
  // Só as colunas "Dia - dd/mm/aaaa" são por dia; "Valor total dos pagamentos" e as demais são totais.
  const dias: { col: number; dia: string }[] = []
  for (const [col, t] of cab) {
    const m = t.match(/^dia - (.+)$/)
    const dia = m && dataIso(m[1])
    if (dia) dias.push({ col, dia })
  }
  if (dias.length === 0) throw new ErroSaipos('formato_desconhecido', arquivo)
  const ordenados = dias.map((d) => d.dia).sort()

  const somas = new Map<string, { dia: string; forma: Forma; cents: number }>()
  const formasDesconhecidas: string[] = []
  const vistas = new Set<string>()
  let linhasLidas = 0
  for (let r = 2; r <= ws.rowCount; r++) {
    const row = ws.getRow(r)
    const nome = texto(row.getCell(colForma).value)
    // Linha de total do relatório: não é uma forma.
    if (normNome(nome) === '' || normNome(nome) === 'total') continue
    linhasLidas++
    let forma = FORMAS[normNome(nome)]
    if (!forma) {
      forma = 'externa'
      avisar(formasDesconhecidas, vistas, nome)
    }
    for (const { col, dia } of dias) {
      const cents = centavosDaCelula(row.getCell(col).value, arquivo)
      if (!cents) continue
      const k = `${dia}|${forma}`
      const s = somas.get(k)
      if (s) s.cents += cents
      else somas.set(k, { dia, forma, cents })
    }
  }
  if (linhasLidas === 0) throw new ErroSaipos('arquivo_vazio', arquivo)
  // Células vazias ou zero já ficaram de fora e não há negativos: toda soma é positiva.
  const vendas = [...somas.values()].sort((a, b) => a.dia.localeCompare(b.dia))
  return { tipo: 'pagamentos', arquivo, inicio: ordenados[0], fim: ordenados[ordenados.length - 1], linhasLidas, vendas, formasDesconhecidas }
}

function lerPeriodo(ws: Worksheet, arquivo: string): LeituraPeriodo {
  const cab = cabecalho(ws, 1)
  const col = (n: string) => {
    const c = coluna(cab, n)
    if (c === null) throw new ErroSaipos('formato_desconhecido', arquivo)
    return c
  }
  const [colPedido, colData, colCancelado, colTotal, colTaxa] = [
    col('pedido'),
    col('data da venda'),
    col('esta cancelado'),
    col('total'),
    col('total taxa de servico'),
  ]

  const somas = new Map<string, LeituraPeriodo['dias'][number]>()
  const origensDesconhecidas: string[] = []
  const vistas = new Set<string>()
  let linhasLidas = 0
  let pedidos = 0
  let cancelados = 0
  let inicio = ''
  let fim = ''
  for (let r = 2; r <= ws.rowCount; r++) {
    if (linhaVazia(ws, r)) continue
    const row = ws.getRow(r)
    const dia = dataIso(row.getCell(colData).value)
    if (!dia) throw new ErroSaipos('formato_desconhecido', arquivo)
    linhasLidas++
    if (!inicio || dia < inicio) inicio = dia
    if (!fim || dia > fim) fim = dia
    if (normNome(texto(row.getCell(colCancelado).value)) === 's') {
      cancelados++
      continue
    }
    pedidos++
    const nome = texto(row.getCell(colPedido).value)
    let channel = ORIGENS[normNome(nome)]
    if (!channel) {
      channel = 'salao'
      avisar(origensDesconhecidas, vistas, nome)
    }
    const total = centavosDaCelula(row.getCell(colTotal).value, arquivo) ?? 0
    const taxa = centavosDaCelula(row.getCell(colTaxa).value, arquivo) ?? 0
    const k = `${dia}|${channel}`
    const s = somas.get(k)
    if (s) {
      s.total_cents += total
      s.taxa_cents += taxa
      s.pedidos++
    } else {
      somas.set(k, { dia, channel, total_cents: total, taxa_cents: taxa, pedidos: 1 })
    }
  }
  if (linhasLidas === 0) throw new ErroSaipos('arquivo_vazio', arquivo)
  const dias = [...somas.values()].sort((a, b) => a.dia.localeCompare(b.dia))
  return { tipo: 'periodo', arquivo, inicio, fim, linhasLidas, dias, pedidos, cancelados, origensDesconhecidas }
}

/** Linha da seção "Itens" (coluna A), ou null. */
function linhaDosItens(ws: Worksheet): number | null {
  for (let r = 1; r <= ws.rowCount; r++) if (normNome(texto(ws.getRow(r).getCell(1).value)) === 'itens') return r
  return null
}

function lerItens(ws: Worksheet, arquivo: string, linhaItens: number): LeituraItens {
  const cab1 = cabecalho(ws, 1)
  const colFinal = coluna(cab1, 'data final:') ?? coluna(cab1, 'data final')
  const inicio = dataIso(ws.getRow(2).getCell(1).value)
  const fim = colFinal === null ? null : dataIso(ws.getRow(2).getCell(colFinal).value)
  const cab = cabecalho(ws, linhaItens)
  const colQtd = coluna(cab, 'quantidade')
  const colValor = coluna(cab, 'valor total')
  if (!inicio || !fim || colQtd === null || colValor === null) throw new ErroSaipos('formato_desconhecido', arquivo)

  // Um prato por linha. Linhas em branco antes do primeiro prato são puladas (o arquivo real tem uma logo
  // depois do cabeçalho); depois dele, a primeira linha em branco encerra. A seção "Opções" (complementos)
  // é sempre ignorada.
  const somas = new Map<string, { nome: string; quantidade: number; cents: number }>()
  let linhasLidas = 0
  for (let r = linhaItens + 1; r <= ws.rowCount; r++) {
    const row = ws.getRow(r)
    const original = texto(row.getCell(1).value)
    const n = normNome(original)
    if (n === 'opcoes') break
    if (n === '') {
      if (linhasLidas > 0) break
      continue
    }
    const qtd = quantidade(row.getCell(colQtd).value)
    const cents = centavosDaCelula(row.getCell(colValor).value, arquivo) ?? 0
    if (qtd === null) throw new ErroSaipos('formato_desconhecido', arquivo)
    if (qtd < 0) throw new ErroSaipos('valor_negativo', arquivo)
    linhasLidas++
    const s = somas.get(n)
    if (s) {
      s.quantidade += qtd
      s.cents += cents
    } else {
      somas.set(n, { nome: original.replace(ESPACOS, ' ').trim(), quantidade: qtd, cents })
    }
  }
  if (linhasLidas === 0) throw new ErroSaipos('arquivo_vazio', arquivo)
  // O banco guarda quantidade inteira: a fracionária (já somada) vai ao inteiro mais próximo, no mínimo 1 se > 0.
  const quantidadesArredondadas: string[] = []
  for (const it of somas.values()) {
    if (Number.isInteger(it.quantidade)) continue
    it.quantidade = Math.max(Math.round(it.quantidade), it.quantidade > 0 ? 1 : 0)
    quantidadesArredondadas.push(it.nome)
  }
  return { tipo: 'itens', arquivo, inicio, fim, linhasLidas, itens: [...somas.values()], quantidadesArredondadas }
}

/** Reconhece o relatório pelo cabeçalho e o lê. Lança ErroSaipos se não reconhecer ou se não houver linhas. */
export function lerPlanilha(ws: Worksheet, arquivo: string): Leitura {
  if (ws.actualRowCount === 0) throw new ErroSaipos('arquivo_vazio', arquivo)
  const a1 = normNome(texto(ws.getRow(1).getCell(1).value))
  if (a1 === 'forma de pagamento') return lerPagamentos(ws, arquivo)
  const cab = new Set(cabecalho(ws, 1).values())
  if (cab.has('pedido') && cab.has('data da venda') && cab.has('esta cancelado')) return lerPeriodo(ws, arquivo)
  if (a1 === 'data inicial:') {
    const linhaItens = linhaDosItens(ws)
    if (linhaItens !== null) return lerItens(ws, arquivo, linhaItens)
  }
  throw new ErroSaipos('formato_desconhecido', arquivo)
}

/** Lê a primeira aba de um xlsx. O exceljs é carregado sob demanda. */
export async function lerArquivo(dados: ArrayBuffer, arquivo: string): Promise<Leitura> {
  const { default: ExcelJS } = await import('exceljs')
  const wb = new ExcelJS.Workbook()
  try {
    await wb.xlsx.load(dados)
  } catch {
    throw new ErroSaipos('formato_desconhecido', arquivo)
  }
  const ws = wb.worksheets[0]
  if (!ws) throw new ErroSaipos('arquivo_vazio', arquivo)
  return lerPlanilha(ws, arquivo)
}
