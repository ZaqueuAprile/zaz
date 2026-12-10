// Leitores das planilhas históricas (exceljs). Cada leitor recebe uma Worksheet e devolve
// { itens, pendencias }: o que deu para ler e a lista do que precisa de revisão.
import type { Cell, Worksheet } from 'exceljs'
import { mapaDoMes } from '../../aprile/app/src/fin/mapa.ts'
import type {
  Consumo,
  CustoFixo,
  LinhaLivro,
  Leitura,
  MesDre,
  MesMapa,
  Pendencia,
  PratoPlanilha,
} from './tipos.ts'

// ---------- utilitários ----------

const MESES = [
  'JANEIRO', 'FEVEREIRO', 'MARCO', 'ABRIL', 'MAIO', 'JUNHO',
  'JULHO', 'AGOSTO', 'SETEMBRO', 'OUTUBRO', 'NOVEMBRO', 'DEZEMBRO',
]

/** Sem acento, maiúsculo, sem espaços nas pontas. */
export function norm(s: unknown): string {
  return String(s ?? '')
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .trim()
    .toUpperCase()
}

/** Número do mês (1..12) se o texto for um nome de mês em português; senão null. */
function numeroDoMes(v: unknown): number | null {
  if (typeof v !== 'string') return null
  const i = MESES.indexOf(norm(v))
  return i < 0 ? null : i + 1
}

/** Valor "cru" da célula: resultado se for fórmula, texto se for rich text, objeto { error } se for erro. */
function cru(cell: Cell): unknown {
  const v = cell.value as unknown
  if (v === null || v === undefined) return null
  if (v instanceof Date) return v
  if (typeof v === 'object') {
    const o = v as Record<string, unknown>
    if ('result' in o || 'formula' in o || 'sharedFormula' in o) return o.result ?? null
    if (Array.isArray(o.richText)) return (o.richText as { text: string }[]).map((t) => t.text).join('')
    if (typeof o.text === 'string') return o.text
    return o
  }
  return v
}

function vazio(v: unknown): boolean {
  return v === null || v === undefined || (typeof v === 'string' && v.trim() === '')
}

function textoCru(v: unknown): string {
  if (v instanceof Date) return v.toISOString().slice(0, 10)
  if (v && typeof v === 'object' && 'error' in v) return String((v as { error: unknown }).error)
  return String(v ?? '').trim()
}

function celulaTexto(ws: Worksheet, linha: number, col: number): string | null {
  const v = cru(ws.getRow(linha).getCell(col))
  if (vazio(v)) return null
  return textoCru(v)
}

/** Reais (número ou texto 'R$ 1.234,56') → centavos. Erros, vazio e texto livre → null. */
export function parseValor(v: unknown): number | null {
  if (typeof v === 'number') return Number.isFinite(v) ? Math.round(v * 100) : null
  if (typeof v !== 'string') return null
  let s = v.replace(/R\$/gi, '').replace(/\s/g, '')
  let neg = false
  if (/^\(.*\)$/.test(s)) {
    neg = true
    s = s.slice(1, -1)
  }
  if (s.startsWith('-')) {
    neg = !neg
    s = s.slice(1)
  }
  let n: number
  if (/^\d{1,3}(\.\d{3})*(,\d+)?$/.test(s) || /^\d+(,\d+)?$/.test(s)) n = Number(s.replace(/\./g, '').replace(',', '.'))
  else if (/^\d+\.\d{1,2}$/.test(s)) n = Number(s)
  else return null
  if (!Number.isFinite(n)) return null
  const c = Math.round(n * 100)
  return neg ? -c : c
}

const pad = (n: number, w = 2) => String(n).padStart(w, '0')

function fmtData(d: Date): string {
  return `${pad(d.getUTCFullYear(), 4)}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`
}

/** Date (UTC) ou texto dd/mm/aaaa → 'YYYY-MM-DD'; senão null. */
function parseData(v: unknown): string | null {
  if (v instanceof Date) return Number.isNaN(v.getTime()) ? null : fmtData(v)
  if (typeof v !== 'string') return null
  const m = /^\s*(\d{1,2})\/(\d{1,2})\/(\d{4})\s*$/.exec(v)
  if (!m) return null
  const [d, mo, y] = [Number(m[1]), Number(m[2]), Number(m[3])]
  const dt = new Date(Date.UTC(y, mo - 1, d))
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== mo - 1 || dt.getUTCDate() !== d) return null
  return fmtData(dt)
}

/** Colunas de um cabeçalho por nome (normalizado). Procura nas primeiras linhas. */
function acharCabecalho(ws: Worksheet, obrigatorios: string[]): { linha: number; cols: Map<string, number> } | null {
  for (let r = 1; r <= ws.rowCount; r++) {
    const cols = new Map<string, number>()
    ws.getRow(r).eachCell({ includeEmpty: false }, (cell, c) => {
      const t = norm(cru(cell))
      if (t && !cols.has(t)) cols.set(t, c)
    })
    if (obrigatorios.every((o) => cols.has(o))) return { linha: r, cols }
  }
  return null
}

// ---------- livro caixa ----------

/** Fórmula sem resultado em cache (o exceljs devolve só { formula }). */
function formulaSemResultado(cell: Cell): boolean {
  const v = cell.value as unknown
  return !!v && typeof v === 'object' && !(v instanceof Date) && ('formula' in v || 'sharedFormula' in v) && (v as { result?: unknown }).result == null
}

export function lerLivroCaixa(ws: Worksheet): Leitura<LinhaLivro[]> & { diasVendas: string[] } {
  const aba = ws.name
  const pendencias: Pendencia[] = []
  const cab = acharCabecalho(ws, ['DATA', 'DESCRICAO', 'SAIDA', 'ENTRADA'])
  const diasVendas: string[] = []
  if (!cab) return { itens: [], pendencias: [{ aba, linha: 0, motivo: 'Cabeçalho não encontrado' }], diasVendas }
  const c = cab.cols
  const colData = c.get('DATA')!
  const colDesc = c.get('DESCRICAO')!
  const colSaida = c.get('SAIDA')!
  const colEntrada = c.get('ENTRADA')!
  const colPag = c.get('PAGAMENTO')
  const colForma = c.get('FORMA')
  const colClass = c.get('CLASSIFICACAO')

  interface Cand { bloco: number; mes: number | null; linha: number; data: string }
  const cands: Cand[] = []
  let bloco = -1
  let mes: number | null = null
  const meses: number[] = []
  for (let r = cab.linha + 1; r <= ws.rowCount; r++) {
    const bruto = cru(ws.getRow(r).getCell(colData))
    const nomeMes = numeroDoMes(bruto)
    if (nomeMes) {
      bloco++
      mes = nomeMes
      meses.push(nomeMes)
      continue
    }
    const data = parseData(bruto)
    if (!data) continue // sem data: ignora em silêncio
    cands.push({ bloco, mes, linha: r, data })
  }

  // O ano de cada bloco vem da ordem dos blocos: o do bloco anterior, +1 quando o mês volta
  // (DEZEMBRO -> JANEIRO). No primeiro bloco, vale o ano mais frequente entre as datas do próprio
  // mês do bloco (se não houver, entre todas as datas dele).
  const maisFrequente = (ys: number[]): number | null => {
    const m = new Map<number, number>()
    for (const y of ys) m.set(y, (m.get(y) ?? 0) + 1)
    const e = [...m.entries()].sort((p, q) => q[1] - p[1] || q[0] - p[0])[0]
    return e ? e[0] : null
  }
  const anoPorBloco: (number | null)[] = []
  let anoAnt: number | null = null
  let mesAnt = 0
  for (let b = 0; b < meses.length; b++) {
    let ano: number | null
    if (anoAnt !== null) ano = anoAnt + (meses[b] < mesAnt ? 1 : 0)
    else {
      const doBloco = cands.filter((x) => x.bloco === b)
      const noMes = doBloco.filter((x) => Number(x.data.slice(5, 7)) === meses[b])
      ano = maisFrequente((noMes.length ? noMes : doBloco).map((x) => Number(x.data.slice(0, 4))))
    }
    anoPorBloco.push(ano)
    if (ano !== null) {
      anoAnt = ano
      mesAnt = meses[b]
    }
  }
  const anoDoBloco = (b: number): number | null => anoPorBloco[b] ?? null

  const itens: LinhaLivro[] = []
  for (const x of cands) {
    const row = ws.getRow(x.linha)
    const texto = textoCru(cru(row.getCell(colData)))
    if (x.mes !== null) {
      const y = Number(x.data.slice(0, 4))
      const m = Number(x.data.slice(5, 7))
      // Aceita o mês do bloco e o vizinho (conta de fim de mês paga no mês seguinte, e vice-versa).
      const ya = anoDoBloco(x.bloco)
      if (ya === null || Math.abs((y * 12 + m) - (ya * 12 + x.mes)) > 1) {
        pendencias.push({ aba, linha: x.linha, motivo: 'Data fora do mês', texto })
        continue
      }
    }
    // VENDAS: o valor vem do mapa (fórmula sem resultado); só guardamos o dia para conferência.
    if (norm(cru(row.getCell(colDesc))) === 'VENDAS') {
      diasVendas.push(x.data)
      continue
    }
    if (formulaSemResultado(row.getCell(colSaida)) || formulaSemResultado(row.getCell(colEntrada))) {
      pendencias.push({ aba, linha: x.linha, motivo: 'Valor inválido', texto: 'fórmula sem resultado' })
      continue
    }
    const vs = cru(row.getCell(colSaida))
    const ve = cru(row.getCell(colEntrada))
    const saidaVazia = vazio(vs)
    const entradaVazia = vazio(ve)
    if (saidaVazia && entradaVazia) {
      pendencias.push({ aba, linha: x.linha, motivo: 'Sem valor', texto: colClass ? celulaTexto(ws, x.linha, colClass) ?? undefined : undefined })
      continue
    }
    const saida = saidaVazia ? 0 : parseValor(vs)
    const entrada = entradaVazia ? 0 : parseValor(ve)
    if (saida === null || entrada === null) {
      pendencias.push({ aba, linha: x.linha, motivo: 'Valor inválido', texto: textoCru(saida === null ? vs : ve) })
      continue
    }
    let pagoEm = x.data
    if (colPag) {
      const p = cru(row.getCell(colPag))
      const pd = parseData(p)
      if (pd) pagoEm = pd
      else if (typeof p === 'string') {
        const m = /(\d{1,2})\/(\d{1,2})(?:\/(\d{2,4}))?/.exec(p)
        if (m) {
          let y = Number(x.data.slice(0, 4))
          if (m[3]) y = m[3].length === 2 ? 2000 + Number(m[3]) : Number(m[3])
          else {
            // Sem ano no texto: usa o da linha e vira o ano se ficar a mais de 6 meses da data.
            const dif = (y * 12 + Number(m[2])) - (y * 12 + Number(x.data.slice(5, 7)))
            if (dif < -6) y += 1
            else if (dif > 6) y -= 1
          }
          const dt = new Date(Date.UTC(y, Number(m[2]) - 1, Number(m[1])))
          if (dt.getUTCMonth() === Number(m[2]) - 1 && dt.getUTCDate() === Number(m[1])) pagoEm = fmtData(dt)
          else pendencias.push({ aba, linha: x.linha, motivo: 'Data de pagamento inválida', texto: p })
        }
      }
    }
    itens.push({
      aba,
      linha: x.linha,
      data: x.data,
      descricao: textoCru(cru(row.getCell(colDesc))),
      saida,
      entrada,
      pagoEm,
      letraForma: colForma ? celulaTexto(ws, x.linha, colForma) : null,
      classificacao: colClass ? celulaTexto(ws, x.linha, colClass) : null,
    })
  }
  pendencias.sort((a, b) => a.linha - b.linha)
  return { itens, pendencias, diasVendas }
}

// ---------- mapa de faturamento ----------

const SEMANAS = /^(PRIMEIRA|SEGUNDA|TERCEIRA|QUARTA|QUINTA|SEXTA)\s+SEMANA/

function numeroSimples(v: unknown): number | null {
  if (typeof v === 'number') return Number.isFinite(v) ? v : null
  const c = parseValor(v)
  return c === null ? null : c / 100
}

export function lerMapa(ws: Worksheet, ano: number): Leitura<MesMapa[]> {
  const aba = ws.name
  const pendencias: Pendencia[] = []
  const meses: MesMapa[] = []
  let atual: MesMapa | null = null
  let nMes = 0
  for (let r = 1; r <= ws.rowCount; r++) {
    const row = ws.getRow(r)
    // Rótulo: primeira célula de texto entre as colunas A e B.
    let colRotulo = 0
    let rotulo = ''
    for (const col of [1, 2]) {
      const v = cru(row.getCell(col))
      if (typeof v === 'string' && v.trim()) {
        colRotulo = col
        rotulo = norm(v)
        break
      }
    }
    if (!colRotulo) continue
    const m = numeroDoMes(rotulo)
    if (m) {
      nMes = m
      atual = { month: `${pad(ano, 4)}-${pad(m)}-01`, dias: [], pedidos: null, ticket: null }
      meses.push(atual)
      continue
    }
    if (!atual) continue
    const semana = SEMANAS.exec(rotulo)
    if (semana) {
      const s = ['PRIMEIRA', 'SEGUNDA', 'TERCEIRA', 'QUARTA', 'QUINTA', 'SEXTA'].indexOf(semana[1])
      // Mesma regra de mapaDoMes (aprile/app/src/fin/mapa.ts): a semana 1 contém o dia 1; semanas de seg a dom.
      const grade = mapaDoMes(atual.month, []).semanas
      const offset = grade[0].findIndex((x) => x !== null)
      for (let i = 0; i < 7; i++) {
        const v = cru(row.getCell(colRotulo + 1 + i))
        if (vazio(v)) continue
        const dentro = grade[s]?.[i] !== null && grade[s]?.[i] !== undefined
        if (!dentro) {
          pendencias.push({ aba, linha: r, motivo: 'Valor em dia fora do mês', texto: textoCru(v) })
          continue
        }
        const cents = parseValor(v)
        if (cents === null) {
          pendencias.push({ aba, linha: r, motivo: 'Valor inválido', texto: textoCru(v) })
          continue
        }
        const dia = s * 7 + i - offset + 1
        atual.dias.push({ day: `${pad(ano, 4)}-${pad(nMes)}-${pad(dia)}`, cents })
      }
      continue
    }
    if (rotulo.startsWith('QUANTIDADE') || rotulo.startsWith('TICKET')) {
      const ehTicket = rotulo.startsWith('TICKET')
      let achou = false
      for (let col = colRotulo + 1; col <= colRotulo + 9; col++) {
        const v = cru(row.getCell(col))
        if (vazio(v)) continue
        achou = true
        if (ehTicket) {
          const c = parseValor(v)
          if (c === null) pendencias.push({ aba, linha: r, motivo: 'Valor inválido', texto: textoCru(v) })
          else atual.ticket = c
        } else {
          const n = numeroSimples(v)
          if (n === null) pendencias.push({ aba, linha: r, motivo: 'Valor inválido', texto: textoCru(v) })
          else atual.pedidos = Math.round(n)
        }
        break
      }
      if (!achou) continue
    }
  }
  return { itens: meses, pendencias }
}

// ---------- DRE mensal ----------

/** Soma de literais ('620.49+351.18') em centavos; null se a fórmula tiver função ou referência. */
function somaDeLiterais(formula: string): number | null {
  const f = formula.replace(/^=/, '').replace(/\s/g, '')
  if (!/^[+-]?\d+(\.\d+)?([+-]\d+(\.\d+)?)*$/.test(f)) return null
  let total = 0
  for (const t of f.match(/[+-]?\d+(\.\d+)?/g) ?? []) total += Math.round(Number(t) * 100)
  return total
}

/** `ano`: ano da planilha (o do mapa). O DRE mensal é um modelo de janeiro a dezembro; o ano digitado no cabeçalho pode ser o do modelo. */
export function lerDreMensal(ws: Worksheet, ano?: number): Leitura<MesDre[]> {
  const aba = ws.name
  const pendencias: Pendencia[] = []
  // Cabeçalho: primeira linha com datas.
  let linhaCab = 0
  const colunas: { col: number; month: string }[] = []
  for (let r = 1; r <= ws.rowCount && !linhaCab; r++) {
    ws.getRow(r).eachCell({ includeEmpty: false }, (cell, c) => {
      const v = cru(cell)
      if (v instanceof Date) colunas.push({ col: c, month: `${ano ?? fmtData(v).slice(0, 4)}-${fmtData(v).slice(5, 7)}-01` })
    })
    if (colunas.length) linhaCab = r
  }
  if (!linhaCab) return { itens: [], pendencias: [{ aba, linha: 0, motivo: 'Cabeçalho com datas não encontrado' }] }
  const primeiraCol = Math.min(...colunas.map((x) => x.col))
  const meses: MesDre[] = colunas.map((x) => ({ month: x.month, linhas: [] }))

  // Estados: op (folhas operacionais) -> pos (indicadores, nunca lidos) -> nop (não operacional) -> fim.
  let estado: 'op' | 'pos' | 'nop' | 'fim' = 'op'
  for (let r = linhaCab + 1; r <= ws.rowCount && estado !== 'fim'; r++) {
    const row = ws.getRow(r)
    let rotulo = ''
    for (let c = 1; c < primeiraCol; c++) {
      const v = cru(row.getCell(c))
      if (typeof v === 'string' && v.trim()) {
        rotulo = v.trim()
        break
      }
    }
    if (!rotulo) continue
    const n = norm(rotulo).replace(/^[\s"'()“”]+/, '')
    if (n.startsWith('TOTAL GASTOS OPERACIONAIS')) {
      estado = 'pos'
      continue
    }
    if (n.includes('NAO OPERACIONA')) {
      estado = 'nop' // cabeçalho da seção; os valores dele são totais
      continue
    }
    if (estado === 'nop' && /^(SALDO|RESULTADO)/.test(n)) {
      estado = 'fim'
      continue
    }
    if (estado === 'pos') continue
    colunas.forEach((x, i) => {
      const cell = row.getCell(x.col)
      const v = cell.value as unknown
      if (v === null || v === undefined) return
      let cents: number | null = null
      if (typeof v === 'object' && !(v instanceof Date)) {
        const f = cell.formula
        if (typeof f !== 'string') {
          if ('error' in (v as object)) pendencias.push({ aba, linha: r, motivo: 'Valor inválido', texto: textoCru(v) })
          return
        }
        cents = somaDeLiterais(f) // total (SUM, referência) → null → ignorado
      } else if (typeof v === 'number') cents = parseValor(v)
      else if (typeof v === 'string' && v.trim()) {
        cents = parseValor(v)
        if (cents === null) pendencias.push({ aba, linha: r, motivo: 'Valor inválido', texto: v.trim() })
      }
      if (cents === null || cents === 0) return
      meses[i].linhas.push({ rotulo, linha: r, cents })
    })
  }
  return { itens: meses, pendencias }
}

// ---------- custo fixo ----------

export function lerCustoFixo(ws: Worksheet): Leitura<CustoFixo[]> {
  const aba = ws.name
  const cab = acharCabecalho(ws, ['DESPESA', 'VALOR MENSAL'])
  if (!cab) return { itens: [], pendencias: [{ aba, linha: 0, motivo: 'Cabeçalho não encontrado' }] }
  const colD = cab.cols.get('DESPESA')!
  const colV = cab.cols.get('VALOR MENSAL')!
  const itens: CustoFixo[] = []
  const pendencias: Pendencia[] = []
  for (let r = cab.linha + 1; r <= ws.rowCount; r++) {
    const d = celulaTexto(ws, r, colD)
    if (!d) continue
    if (norm(d).startsWith('TOTAL')) break
    const v = cru(ws.getRow(r).getCell(colV))
    if (vazio(v)) {
      pendencias.push({ aba, linha: r, motivo: 'Sem valor', texto: d })
      continue
    }
    const cents = parseValor(v)
    if (cents === null) pendencias.push({ aba, linha: r, motivo: 'Valor inválido', texto: textoCru(v) })
    else itens.push({ descricao: d, cents })
  }
  return { itens, pendencias }
}

// ---------- consumo dos sócios ----------

export function lerConsumo(ws: Worksheet): Leitura<Consumo> {
  const aba = ws.name
  const vazioConsumo: Consumo = { aba, itens: [] }
  const cab = acharCabecalho(ws, ['DATA', 'VALOR'])
  if (!cab) return { itens: vazioConsumo, pendencias: [{ aba, linha: 0, motivo: 'Cabeçalho não encontrado' }] }
  const colD = cab.cols.get('DATA')!
  const colV = cab.cols.get('VALOR')!
  const colObs = cab.cols.get('OBS') ?? cab.cols.get('OBSERVACAO') ?? cab.cols.get('DESCRICAO')
  const pendencias: Pendencia[] = []
  for (let r = cab.linha + 1; r <= ws.rowCount; r++) {
    const row = ws.getRow(r)
    const bd = cru(row.getCell(colD))
    if (typeof bd === 'string' && norm(bd).startsWith('TOTAL')) break
    const bv = cru(row.getCell(colV))
    if (vazio(bd) && vazio(bv)) continue
    const day = parseData(bd)
    if (!day) {
      pendencias.push({ aba, linha: r, motivo: 'Data inválida', texto: textoCru(bd) })
      continue
    }
    if (vazio(bv)) {
      pendencias.push({ aba, linha: r, motivo: 'Sem valor' })
      continue
    }
    const cents = parseValor(bv)
    if (cents === null) {
      pendencias.push({ aba, linha: r, motivo: 'Valor inválido', texto: textoCru(bv) })
      continue
    }
    vazioConsumo.itens.push({ day, cents, obs: colObs ? celulaTexto(ws, r, colObs) : null, linha: r })
  }
  // Notinhas digitadas sem ano: as que vêm antes da virada (dezembro → janeiro, na ordem da aba) são do ano anterior.
  const its = vazioConsumo.itens
  const virada = its.findIndex((x, i) => i > 0 && x.day.slice(0, 4) === its[i - 1].day.slice(0, 4) && x.day.slice(5) < its[i - 1].day.slice(5) && x.day.slice(5, 7) === '01' && its[i - 1].day.slice(5, 7) === '12')
  for (let i = 0; i < virada; i++) its[i] = { ...its[i], day: `${Number(its[i].day.slice(0, 4)) - 1}${its[i].day.slice(4)}` }
  return { itens: vazioConsumo, pendencias }
}

// ---------- cardápio ----------

export function lerCardapio(ws: Worksheet): Leitura<PratoPlanilha[]> {
  const aba = ws.name
  const cab = acharCabecalho(ws, ['ITENS', 'QUANT', 'VALOR TOTAL', 'CARDAPIO NOVO', 'FICHA TECNICA'])
  if (!cab) return { itens: [], pendencias: [{ aba, linha: 0, motivo: 'Cabeçalho não encontrado' }] }
  const k = cab.cols
  const itens: PratoPlanilha[] = []
  const pendencias: Pendencia[] = []
  const dinheiro = (r: number, col: number): number | null => {
    const v = cru(ws.getRow(r).getCell(col))
    if (vazio(v)) return null
    const c = parseValor(v)
    if (c === null) pendencias.push({ aba, linha: r, motivo: 'Valor inválido', texto: textoCru(v) })
    return c
  }
  for (let r = cab.linha + 1; r <= ws.rowCount; r++) {
    const nome = celulaTexto(ws, r, k.get('ITENS')!)
    if (!nome) continue
    const q = cru(ws.getRow(r).getCell(k.get('QUANT')!))
    let quantidade: number | null = null
    if (!vazio(q)) {
      quantidade = numeroSimples(q)
      if (quantidade === null) pendencias.push({ aba, linha: r, motivo: 'Valor inválido', texto: textoCru(q) })
    }
    itens.push({
      linha: r,
      nome,
      letraA: celulaTexto(ws, r, 1),
      letraB: celulaTexto(ws, r, 2),
      quantidade,
      valorTotal: dinheiro(r, k.get('VALOR TOTAL')!),
      preco: dinheiro(r, k.get('CARDAPIO NOVO')!),
      custo: dinheiro(r, k.get('FICHA TECNICA')!),
    })
  }
  return { itens, pendencias }
}
