// Ligação: o arquivo que a Aprile revisa entre `ler` e `importar` (abas, classificação → folha, letras de
// pagamento, categorias do cardápio, meses resumidos, sócios), mais a leitura da pasta de trabalho inteira
// e o relatório de pendências.
import { isAbsolute, relative, resolve } from 'node:path'
import type { Workbook, Worksheet } from 'exceljs'
import type { Conta } from '../../aprile/app/src/fin/dre.ts'
import type { DreGroup } from '../../aprile/app/src/fin/grupos.ts'
import { normalizar, sugerirConta } from '../../aprile/app/src/fin/sugestao.ts'
import { lerCardapio, lerConsumo, lerCustoFixo, lerDreMensal, lerLivroCaixa, lerMapa, norm } from './leitores.ts'

import type { Consumo, CustoFixo, LinhaLivro, MesDre, MesMapa, Pendencia, PratoPlanilha } from './tipos.ts'

export interface Periodo {
  inicio: string
  fim: string
}

export interface Abas {
  livro: string | null
  mapa: string | null
  dre: string | null
  custoFixo: string | null
  cardapio: string | null
  consumos: { aba: string; socio: string | null }[]
  anoMapa: number
  periodoCardapio: Periodo | null
}

export interface Ligacao {
  abas: Abas
  classificacoes: { texto: string; linhas: number; folha: string | null; sugestao: string | null; socio?: string | null }[]
  /** Rótulo de cada linha-folha do DRE da planilha → folha do plano (meses resumidos e conferência). */
  dreLinhas: { rotulo: string; folha: string | null; sugestao: string | null; socio?: string | null }[]
  custoFixo: { descricao: string; folha: string | null; sugestao: string | null }[]
  letras: Record<string, string | null>
  letrasContagem: Record<string, number>
  letrasCardapio: Record<string, Record<string, string | null>>
  mesesResumidos: string[]
  entradaProLaboreVira: 'emprestimo_socio'
  socios: string[]
}

export interface DadosPlanilha {
  livro: LinhaLivro[]
  diasVendas: string[]
  mapa: MesMapa[]
  dre: MesDre[]
  custoFixo: CustoFixo[]
  consumos: Consumo[]
  cardapio: PratoPlanilha[]
  periodoCardapio: Periodo | null
  /** Pendências dos leitores. */
  pendencias: Pendencia[]
  abaMapa: string
}

export function dadosVazios(): DadosPlanilha {
  return { livro: [], diasVendas: [], mapa: [], dre: [], custoFixo: [], consumos: [], cardapio: [], periodoCardapio: null, pendencias: [], abaMapa: 'Mapa' }
}

export interface FolhaPlano {
  id: string
  name: string
  parentName: string
  group: DreGroup
  /** Do próprio nível ou da conta acima (é como o banco decide se a folha é de sócio). */
  partnerKind: string | null
  ownPartnerKind: string | null
}

export interface PlanoRestaurante {
  contas: Conta[]
  /** texto normalizado → id da folha (fin_aliases). */
  aliases: Map<string, string>
  socios: { id: string; name: string }[]
}

export const LETRAS_PADRAO: Record<string, string> = { P: 'pix', D: 'dinheiro', B: 'boleto', C: 'cartao_pj' }
export const METODOS = ['pix', 'dinheiro', 'boleto', 'cartao_pj', 'debito', 'transferencia']

export function folhasDoPlano(contas: Conta[]): FolhaPlano[] {
  const porId = new Map(contas.map((c) => [c.id, c]))
  return contas
    .filter((c) => c.level === 'folha')
    .map((c) => {
      const pai = c.parentId ? porId.get(c.parentId) : undefined
      return {
        id: c.id, name: c.name, parentName: pai?.name ?? '', group: c.group,
        partnerKind: c.partnerKind ?? pai?.partnerKind ?? null, ownPartnerKind: c.partnerKind,
      }
    })
}

/** Folhas de vendas: no Hub as vendas vêm de fin_sales_daily (o mapa), nunca de lançamento. */
export const ehFolhaDeVendas = (f: FolhaPlano): boolean => f.group === 'receita' && norm(f.parentName) === 'VENDAS'

/** Chave para juntar variações do mesmo texto (maiúsculas, acento, espaços). */
export function chaveTexto(texto: string): string {
  return normalizar(texto) || texto.trim().toLowerCase()
}

/** Alvo especial de uma linha do DRE que é venda por forma de pagamento (vem do mapa, não vira lançamento). */
export const PREFIXO_VENDAS = 'vendas:'
export const ehAlvoDeVendas = (folha: string | null | undefined): boolean => !!folha && folha.startsWith(PREFIXO_VENDAS)

const FORMAS_DE_VENDAS: Record<string, string> = {
  DINHEIRO: 'dinheiro',
  PIX: 'pix',
  'PIX/TRANSFERENCIA': 'pix',
  TRANSFERENCIA: 'pix',
  'CARTAO DE DEBITO': 'debito',
  DEBITO: 'debito',
  'CARTAO DE CREDITO': 'credito',
  CREDITO: 'credito',
  'VENDAS DO FIADO': 'fiado',
  FIADO: 'fiado',
  'VENDAS EXTERNAS': 'externa',
  'VENDAS EXTERNAS (EVENTOS)': 'externa',
  EVENTOS: 'externa',
}

/** Forma de pagamento de um rótulo de venda do DRE (comparação exata, sem trecho); senão null. */
export function formaDeVendas(rotulo: string): string | null {
  return FORMAS_DE_VENDAS[norm(rotulo).replace(/\s+/g, ' ')] ?? null
}

/** Rótulos de venda: só o bloco de receita (até a primeira linha que não é venda), em cada mês. */
export function rotulosDeVendas(dre: MesDre[]): Map<string, string> {
  const out = new Map<string, string>()
  for (const m of dre) {
    for (const l of m.linhas) {
      const forma = formaDeVendas(l.rotulo)
      if (!forma) break
      out.set(l.rotulo, forma)
    }
  }
  return out
}

const mesDe = (dia: string): string => `${dia.slice(0, 7)}-01`

export function mesesComLivro(dados: DadosPlanilha): Set<string> {
  const s = new Set<string>()
  for (const l of dados.livro) s.add(mesDe(l.data))
  for (const d of dados.diasVendas) s.add(mesDe(d))
  return s
}

export function mesesResumidos(dados: DadosPlanilha): string[] {
  const comLivro = mesesComLivro(dados)
  return dados.dre.filter((m) => m.linhas.length > 0 && !comLivro.has(m.month)).map((m) => m.month).sort()
}

export function montarLigacao(dados: DadosPlanilha, abas: Abas, plano: PlanoRestaurante): Ligacao {
  const folhas = folhasDoPlano(plano.contas)
  const nomeDe = new Map(folhas.map((f) => [f.id, f.name]))
  const aliases = new Map<string, string>()
  for (const f of folhas) aliases.set(normalizar(f.name), f.id)
  for (const [k, v] of plano.aliases) aliases.set(k, v) // o que a Aprile já ensinou vale mais que o nome
  const sugerir = (texto: string): { sugestao: string | null; folha: string | null } => {
    const id = sugerirConta(texto, aliases, [])
    const sugestao = id ? (nomeDe.get(id) ?? null) : null
    const exato = aliases.get(normalizar(texto)) !== undefined
    return { sugestao, folha: exato ? sugestao : null }
  }

  const classes = new Map<string, { texto: string; linhas: number }>()
  for (const l of dados.livro) {
    const texto = (l.classificacao ?? '').trim()
    if (!texto) continue
    const k = chaveTexto(texto)
    const c = classes.get(k)
    if (c) c.linhas++
    else classes.set(k, { texto, linhas: 1 })
  }
  const classificacoes = [...classes.values()].map((c) => {
    const { folha, sugestao } = sugerir(c.texto)
    return { texto: c.texto, linhas: c.linhas, folha, sugestao }
  })

  const dreLinhas: Ligacao['dreLinhas'] = []
  const vendasDre = rotulosDeVendas(dados.dre)
  const vistos = new Set<string>()
  for (const m of dados.dre) {
    for (const x of m.linhas) {
      const k = chaveTexto(x.rotulo)
      if (vistos.has(k)) continue
      vistos.add(k)
      const forma = vendasDre.get(x.rotulo)
      dreLinhas.push({ rotulo: x.rotulo, ...(forma ? { folha: `${PREFIXO_VENDAS}${forma}`, sugestao: `${PREFIXO_VENDAS}${forma}` } : sugerir(x.rotulo)) })
    }
  }
  const fixos: Ligacao['custoFixo'] = []
  const vistosFixo = new Set<string>()
  for (const x of dados.custoFixo) {
    const k = chaveTexto(x.descricao)
    if (vistosFixo.has(k)) continue
    vistosFixo.add(k)
    fixos.push({ descricao: x.descricao, ...sugerir(x.descricao) })
  }

  const letras: Record<string, string | null> = { ...LETRAS_PADRAO }
  const letrasContagem: Record<string, number> = {}
  for (const l of dados.livro) {
    const letra = l.letraForma?.trim().toUpperCase()
    if (!letra) continue
    letrasContagem[letra] = (letrasContagem[letra] ?? 0) + 1
    if (!(letra in letras)) letras[letra] = null
  }

  const letrasCardapio: Ligacao['letrasCardapio'] = {}
  for (const p of dados.cardapio) {
    const a = p.letraA?.trim().toUpperCase()
    const b = p.letraB?.trim().toUpperCase()
    if (!a || !b) continue
    ;(letrasCardapio[a] ??= {})[b] ??= null
  }

  const socios = new Set<string>()
  for (const c of abas.consumos) if (c.socio) socios.add(c.socio)
  for (const c of classificacoes) {
    const m = /^pr[oó]-?\s?labore\s+(.+)$/i.exec(c.texto)
    if (m) socios.add(m[1].trim())
  }

  return {
    abas,
    classificacoes,
    dreLinhas,
    custoFixo: fixos,
    letras,
    letrasContagem,
    letrasCardapio,
    mesesResumidos: mesesResumidos(dados),
    entradaProLaboreVira: 'emprestimo_socio',
    socios: [...socios].sort((a, b) => a.localeCompare(b)),
  }
}

// ---------- abas e leitura ----------

export function detectarAbas(nomes: string[], ano: number): Abas {
  const por = (f: (n: string) => boolean): string | null => nomes.find((n) => f(norm(n))) ?? null
  const consumos = nomes
    .filter((n) => norm(n).includes('CONSUMO'))
    .map((aba) => ({ aba, socio: aba.replace(/^\s*consumo[\s\-_:]*/i, '').trim() || null }))
  return {
    livro: por((n) => n.includes('LIVRO') || n.includes('CAIXA')) ?? por((n) => /^\d{4}$/.test(n)),
    mapa: por((n) => n.includes('MAPA')),
    dre: por((n) => /\bDRE\b/.test(n)),
    custoFixo: por((n) => n.includes('CUSTO') && n.includes('FIXO')),
    cardapio: por((n) => n.includes('CARDAPIO')),
    consumos,
    anoMapa: ano,
    periodoCardapio: null,
  }
}

function seguro<T>(f: () => T, vazio: T): T {
  try {
    return f()
  } catch {
    return vazio
  }
}

/**
 * Escolhe cada aba pelo conteúdo: a que o leitor entende e que devolve mais itens. O nome só desempata
 * (FLUXO/LIVRO/CAIXA, MAPA, DRE...). Sem conteúdo reconhecível, cai no palpite por nome.
 */
export function detectarAbasPorConteudo(wb: Workbook, ano?: number): Abas {
  const nomes = wb.worksheets.map((w) => w.name)
  const porNome = detectarAbas(nomes, ano ?? new Date().getFullYear())
  const usadas = new Set<string>()
  const escolher = (pontua: (ws: Worksheet) => number, nomeBom: (n: string) => boolean): string | null => {
    let melhor: { nome: string; pts: number; bom: boolean } | null = null
    for (const ws of wb.worksheets) {
      if (usadas.has(ws.name)) continue
      const pts = seguro(() => pontua(ws), 0)
      if (pts <= 0) continue
      const c = { nome: ws.name, pts, bom: nomeBom(norm(ws.name)) }
      if (!melhor || c.pts > melhor.pts || (c.pts === melhor.pts && c.bom && !melhor.bom)) melhor = c
    }
    if (melhor) usadas.add(melhor.nome)
    return melhor?.nome ?? null
  }
  const livro = escolher((ws) => lerLivroCaixa(ws).itens.length, (n) => n.includes('FLUXO')) ?? porNome.livro
  const wsLivro = livro ? wb.getWorksheet(livro) : undefined
  const anoMapa = ano ?? anoDosDados({ ...dadosVazios(), livro: wsLivro ? seguro(() => lerLivroCaixa(wsLivro).itens, []) : [] })
  const mapa = escolher((ws) => lerMapa(ws, anoMapa).itens.reduce((s, m) => s + m.dias.length, 0), (n) => n.includes('MAPA')) ?? porNome.mapa
  const dre = escolher((ws) => lerDreMensal(ws).itens.reduce((s, m) => s + m.linhas.length, 0), (n) => /\bDRE\b/.test(n)) ?? porNome.dre
  const cardapio = escolher((ws) => lerCardapio(ws).itens.length, (n) => n.includes('CARDAPIO')) ?? porNome.cardapio
  const custoFixo = escolher((ws) => lerCustoFixo(ws).itens.length, (n) => n.includes('FIXO')) ?? porNome.custoFixo
  return { ...porNome, livro, mapa, dre, cardapio, custoFixo, anoMapa }
}

const PERIODO = /(\d{2})\/(\d{2})\/(\d{4})\s*a\s*(\d{2})\/(\d{2})\/(\d{4})/i

/** `Data Inicial` do relatório de pratos vendidos: "dd/mm/aaaa a dd/mm/aaaa". */
export function lerPeriodoCardapio(ws: Worksheet): Periodo | null {
  for (let r = 1; r <= Math.min(ws.rowCount, 30); r++) {
    const row = ws.getRow(r)
    for (let c = 1; c <= Math.min(ws.columnCount, 20); c++) {
      const v = row.getCell(c).value as unknown
      const t = typeof v === 'string' ? v : v && typeof v === 'object' && 'richText' in v ? row.getCell(c).text : ''
      const m = PERIODO.exec(t)
      if (m) return { inicio: `${m[3]}-${m[2]}-${m[1]}`, fim: `${m[6]}-${m[5]}-${m[4]}` }
    }
  }
  return null
}

export function lerPlanilha(wb: Workbook, abas: Abas): DadosPlanilha {
  const dados = dadosVazios()
  const aba = (nome: string | null, o: string): Worksheet | null => {
    if (!nome) return null
    const ws = wb.getWorksheet(nome)
    if (!ws) dados.pendencias.push({ aba: nome, linha: 0, motivo: 'Aba não encontrada', texto: o })
    return ws ?? null
  }
  const livro = aba(abas.livro, 'livro caixa')
  if (livro) {
    const r = lerLivroCaixa(livro)
    dados.livro = r.itens
    dados.diasVendas = r.diasVendas
    dados.pendencias.push(...r.pendencias)
  }
  const mapa = aba(abas.mapa, 'mapa')
  if (mapa) {
    dados.abaMapa = mapa.name
    const r = lerMapa(mapa, abas.anoMapa)
    dados.mapa = r.itens
    dados.pendencias.push(...r.pendencias)
  }
  const dre = aba(abas.dre, 'DRE')
  if (dre) {
    const r = lerDreMensal(dre, abas.anoMapa)
    dados.dre = r.itens
    dados.pendencias.push(...r.pendencias)
  }
  const fixo = aba(abas.custoFixo, 'custo fixo')
  if (fixo) {
    const r = lerCustoFixo(fixo)
    dados.custoFixo = r.itens
    dados.pendencias.push(...r.pendencias)
  }
  for (const c of abas.consumos) {
    const ws = aba(c.aba, 'consumo')
    if (!ws) continue
    const r = lerConsumo(ws)
    dados.consumos.push(r.itens)
    dados.pendencias.push(...r.pendencias)
  }
  const card = aba(abas.cardapio, 'cardápio')
  if (card) {
    const r = lerCardapio(card)
    dados.cardapio = r.itens
    dados.periodoCardapio = lerPeriodoCardapio(card)
    dados.pendencias.push(...r.pendencias)
  }
  return dados
}

/** Ano do mapa: o da primeira data do livro; senão o do primeiro mês do DRE; senão o ano corrente. */
export function anoDosDados(dados: DadosPlanilha): number {
  const datas = dados.livro.map((l) => l.data).sort()
  const d = datas[0] ?? dados.dre.map((m) => m.month).sort()[0]
  return d ? Number(d.slice(0, 4)) : new Date().getFullYear()
}

// ---------- vendas: livro × mapa ----------

/** Dia só no livro (linha VENDAS sem valor no mapa) e dia só no mapa em mês que tem livro. */
export function pendenciasDeVendas(dados: DadosPlanilha): Pendencia[] {
  const comLivro = mesesComLivro(dados)
  const abaLivro = dados.livro[0]?.aba ?? 'livro caixa'
  const noMapa = new Map<string, number>()
  for (const m of dados.mapa) for (const d of m.dias) noMapa.set(d.day, (noMapa.get(d.day) ?? 0) + d.cents)
  const noLivro = new Set(dados.diasVendas)
  const out: Pendencia[] = []
  for (const dia of [...noLivro].sort()) {
    if ((noMapa.get(dia) ?? 0) <= 0) out.push({ aba: abaLivro, linha: 0, motivo: 'Venda só no livro', texto: dia })
  }
  for (const dia of [...noMapa.keys()].sort()) {
    if ((noMapa.get(dia) ?? 0) > 0 && comLivro.has(mesDe(dia)) && !noLivro.has(dia)) {
      out.push({ aba: dados.abaMapa, linha: 0, motivo: 'Venda só no mapa', texto: dia })
    }
  }
  return out
}

// ---------- relatório ----------

const CAMPO_CSV = /[",\r\n]/
function campo(v: string | number | undefined): string {
  let s = v === undefined ? '' : String(v)
  if (/^[=+\-@\t\r]/.test(s) && typeof v === 'string') s = `'${s}` // evita fórmula ao abrir no Excel
  return CAMPO_CSV.test(s) ? `"${s.replace(/"/g, '""')}"` : s
}

export function csvPendencias(p: Pendencia[]): string {
  const linhas = ['aba,linha,motivo,texto', ...p.map((x) => [x.aba, x.linha, x.motivo, x.texto].map(campo).join(','))]
  return `${linhas.join('\r\n')}\r\n`
}

/** Uma linha por motivo; em "Sem valor", quebra por classificação para 160 linhas parecidas virarem uma. */
export function resumoPendencias(p: Pendencia[]): string[] {
  const por = new Map<string, Pendencia[]>()
  for (const x of p) por.set(x.motivo, [...(por.get(x.motivo) ?? []), x])
  return [...por.entries()]
    .sort((a, b) => b[1].length - a[1].length)
    .map(([motivo, lista]) => {
      let det = ''
      if (motivo === 'Sem valor') {
        const c = new Map<string, number>()
        for (const x of lista) c.set(x.texto || '(sem classificação)', (c.get(x.texto || '(sem classificação)') ?? 0) + 1)
        det = ` (${[...c.entries()].sort((a, b) => b[1] - a[1]).map(([t, n]) => `${n} em "${t}"`).join(', ')})`
      }
      return `${lista.length} × ${motivo}${det}`
    })
}

export function dentroDoRepositorio(caminho: string, raiz: string): boolean {
  const rel = relative(resolve(raiz), resolve(caminho))
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel))
}

/** `ler` grava dados da cliente: dentro do repositório só com --forcar. Devolve a mensagem de erro, ou null. */
export function erroSaidaNoRepositorio(saida: string, raiz: string, forcar: boolean): string | null {
  if (forcar || !dentroDoRepositorio(saida, raiz)) return null
  return `A pasta de saída (${saida}) fica dentro do repositório. Use uma pasta fora do repositório: são dados da cliente. Para gravar assim mesmo, use --forcar.`
}
