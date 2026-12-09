// Regras do DRE (spec "Estrutura do DRE", "Indicadores" e "Comparativos do DRE").
// Tudo em centavos inteiros; % são frações (0.3 = 30%) sobre a receita líquida.
// Sem dependências: usado pelas telas e pelo importador em Node.
import { CMV_GROUPS, DRE_GROUP_LABEL, FIXAS_GROUPS, VARIAVEIS_GROUPS, type DreGroup } from './grupos.ts'

const OUTROS_VARIAVEIS: DreGroup[] = VARIAVEIS_GROUPS.filter((g) => !CMV_GROUPS.includes(g))

export interface Conta {
  id: string
  parentId: string | null
  level: 'conta' | 'folha'
  name: string
  group: DreGroup
  partnerKind: string | null
  sort: number
}

export interface MesDados {
  month: string
  /** folha id → centavos, já com o sinal de fin_month_totals (custos e receitas positivos). */
  totals: Map<string, number>
  /** forma de pagamento → centavos. Entra na receita bruta. */
  salesByMethod: Record<string, number>
  /** origem → centavos. Só informativo: a mesma venda já está em salesByMethod. */
  salesByChannel: Record<string, number>
  staffCount: number | null
  orders: number | null
  ticketSalao: number | null
  ticketDelivery: number | null
}

export type Nivel = 0 | 1 | 2 | 3 | 4

export interface LinhaDre {
  key: string
  label: string
  cents: number
  pct: number | null
  /** Profundidade: 0 total, 1 grupo ou subtotal, 2+ grupo/conta/folha aninhados. */
  nivel: Nivel
  contaId?: string
  children?: LinhaDre[]
}

export interface Indicadores {
  cmvPct: number | null
  cmoPct: number | null
  primePct: number | null
  margemPct: number | null
  resultadoPct: number | null
  pontoEquilibrio: number | null
  produtividade: number | null
  ticketSalao: number | null
  ticketDelivery: number | null
}

export interface ResultadoDre {
  /** Mês ('2026-07-01'). Numa soma, é o primeiro mês somado. */
  month: string
  receitaBruta: number
  deducoes: number
  receitaLiquida: number
  custosVariaveis: number
  cmv: number
  margem: number
  fixas: number
  pessoal: number
  gastosOperacionais: number
  resultado: number
  naoOperacional: number
  saldo: number
  indicadores: Indicadores
}

export const SALES_METHOD_LABEL: Record<string, string> = {
  dinheiro: 'Dinheiro',
  pix: 'Pix/transferência',
  debito: 'Débito',
  credito: 'Crédito',
  externa: 'Vendas externas (eventos)',
  fiado: 'Vendas do fiado',
  nao_informado: 'Não informado',
}
const SALES_METHOD_ORDER = Object.keys(SALES_METHOD_LABEL)

const LABEL_RESULTADO = 'Resultado operacional'
const LABEL_RESULTADO_SEM_RETIRADA = 'Resultado antes da retirada dos sócios'

function fracao(cents: number, base: number): number | null {
  return base > 0 ? cents / base : null
}

/** despesas fixas ÷ margem %, em centavos; null quando a margem % não é positiva. */
function pontoEquilibrioDe(fixas: number, margem: number, receitaLiquida: number): number | null {
  if (receitaLiquida <= 0 || margem <= 0) return null
  // fixas ÷ (margem ÷ receita líquida), sem passar pela fração arredondada.
  return Math.round((fixas * receitaLiquida) / margem)
}

type Valores = Omit<ResultadoDre, 'indicadores'>

function indicadoresDe(v: Valores, extra: { produtividade: number | null; ticketSalao: number | null; ticketDelivery: number | null }): Indicadores {
  const rl = v.receitaLiquida
  const cmvPct = fracao(v.cmv, rl)
  const cmoPct = fracao(v.pessoal, rl)
  return {
    cmvPct,
    cmoPct,
    primePct: cmvPct === null || cmoPct === null ? null : cmvPct + cmoPct,
    margemPct: fracao(v.margem, rl),
    resultadoPct: fracao(v.resultado, rl),
    pontoEquilibrio: pontoEquilibrioDe(v.fixas, v.margem, rl),
    ...extra,
  }
}

function porSort(a: Conta, b: Conta): number {
  return a.sort - b.sort || a.name.localeCompare(b.name)
}

export function buildDre(contas: Conta[], mes: MesDados, opts: { semRetirada: boolean }): { linhas: LinhaDre[]; resultado: ResultadoDre } {
  const valor = (id: string): number => mes.totals.get(id) ?? 0

  // Contas de cada grupo, cada uma com suas folhas.
  const folhasDe = new Map<string, Conta[]>()
  for (const c of contas) {
    if (c.level !== 'folha' || c.parentId === null) continue
    const list = folhasDe.get(c.parentId) ?? []
    list.push(c)
    folhasDe.set(c.parentId, list)
  }
  const contasDe = new Map<DreGroup, Conta[]>()
  for (const c of contas) {
    if (c.level !== 'conta') continue
    const list = contasDe.get(c.group) ?? []
    list.push(c)
    contasDe.set(c.group, list)
  }
  for (const list of contasDe.values()) list.sort(porSort)
  for (const list of folhasDe.values()) list.sort(porSort)

  const somaConta = (c: Conta): number => (folhasDe.get(c.id) ?? []).reduce((s, f) => s + valor(f.id), 0)
  const somaGrupo = (g: DreGroup): number => (contasDe.get(g) ?? []).reduce((s, c) => s + somaConta(c), 0)
  const somaGrupos = (gs: DreGroup[]): number => gs.reduce((s, g) => s + somaGrupo(g), 0)

  const vendas = Object.values(mes.salesByMethod).reduce((s, v) => s + v, 0)
  const receitaBruta = vendas + somaGrupo('receita')
  const deducoes = somaGrupo('deducoes')
  const receitaLiquida = receitaBruta - deducoes
  const cmv = somaGrupos(CMV_GROUPS)
  const custosVariaveis = somaGrupos(VARIAVEIS_GROUPS)
  const margem = receitaLiquida - custosVariaveis
  const gruposFixas = opts.semRetirada ? FIXAS_GROUPS.filter((g) => g !== 'retirada') : FIXAS_GROUPS
  const fixas = somaGrupos(gruposFixas)
  const pessoal = somaGrupo('pessoal')
  const gastosOperacionais = custosVariaveis + fixas
  const resultado = margem - fixas
  const naoOperacional = somaGrupo('nao_operacional')
  const saldo = resultado - naoOperacional

  const valores: Valores = {
    month: mes.month,
    receitaBruta, deducoes, receitaLiquida, custosVariaveis, cmv, margem, fixas, pessoal,
    gastosOperacionais, resultado, naoOperacional, saldo,
  }
  const resultadoDre: ResultadoDre = {
    ...valores,
    indicadores: indicadoresDe(valores, {
      produtividade: mes.staffCount !== null && mes.staffCount > 0 ? Math.round(receitaBruta / mes.staffCount) : null,
      ticketSalao: mes.ticketSalao,
      ticketDelivery: mes.ticketDelivery,
    }),
  }

  // Linhas.
  const linha = (key: string, label: string, cents: number, nivel: Nivel, extra: Partial<LinhaDre> = {}): LinhaDre => ({
    key, label, cents, pct: fracao(cents, receitaLiquida), nivel, ...extra,
  })
  const linhasContas = (g: DreGroup, nivel: 1 | 2 | 3): LinhaDre[] =>
    (contasDe.get(g) ?? []).map((c) =>
      linha(c.id, c.name, somaConta(c), nivel, {
        contaId: c.id,
        children: (folhasDe.get(c.id) ?? []).map((f) => linha(f.id, f.name, valor(f.id), (nivel + 1) as Nivel, { contaId: f.id })),
      }),
    )
  const linhaGrupo = (g: DreGroup, nivel: 1 | 2 = 1): LinhaDre =>
    linha(g, DRE_GROUP_LABEL[g], somaGrupo(g), nivel, { children: linhasContas(g, (nivel + 1) as 2 | 3) })

  const metodos = Object.keys(mes.salesByMethod).sort((a, b) => {
    const ia = SALES_METHOD_ORDER.indexOf(a)
    const ib = SALES_METHOD_ORDER.indexOf(b)
    return (ia < 0 ? 99 : ia) - (ib < 0 ? 99 : ib) || a.localeCompare(b)
  })
  const linhasVendas = metodos.map((m) => linha(`venda_${m}`, SALES_METHOD_LABEL[m] ?? m, mes.salesByMethod[m], 1))

  const linhas: LinhaDre[] = [
    linha('receita_bruta', 'Receita bruta', receitaBruta, 0, { children: [...linhasVendas, ...linhasContas('receita', 1)] }),
    linha('deducoes', 'Deduções', deducoes, 0, { children: linhasContas('deducoes', 1) }),
    linha('receita_liquida', 'Receita líquida', receitaLiquida, 0),
    linha('custos_variaveis', 'Custos variáveis', custosVariaveis, 0, {
      children: [
        linha('cmv', 'CMV (compras do mês)', cmv, 1, { children: CMV_GROUPS.map((g) => linhaGrupo(g, 2)) }),
        ...OUTROS_VARIAVEIS.map((g) => linhaGrupo(g)),
      ],
    }),
    linha('margem', 'Margem de contribuição', margem, 0),
    linha('fixas', 'Despesas fixas', fixas, 0, { children: gruposFixas.map((g) => linhaGrupo(g)) }),
    linha('gastos_operacionais', 'Total de gastos operacionais', gastosOperacionais, 0),
    linha('resultado', opts.semRetirada ? LABEL_RESULTADO_SEM_RETIRADA : LABEL_RESULTADO, resultado, 0),
    linha('nao_operacional', 'Gastos fora do resultado', naoOperacional, 0, { children: linhasContas('nao_operacional', 1) }),
    linha('saldo', 'Saldo', saldo, 0),
  ]

  return { linhas, resultado: resultadoDre }
}

/** Média do ponto de equilíbrio no trimestre, ignorando meses sem valor (null ou 0). */
export function pontoEquilibrioTrimestre(valores: (number | null)[]): number | null {
  const v = valores.filter((x): x is number => x !== null && x !== 0)
  if (v.length === 0) return null
  return Math.round(v.reduce((s, x) => s + x, 0) / v.length)
}

const CAMPOS: (keyof Omit<Valores, 'month'>)[] = [
  'receitaBruta', 'deducoes', 'receitaLiquida', 'custosVariaveis', 'cmv', 'margem', 'fixas', 'pessoal',
  'gastosOperacionais', 'resultado', 'naoOperacional', 'saldo',
]

function combinar(rs: ResultadoDre[], f: (soma: number) => number): ResultadoDre {
  const v = { month: rs[0]?.month ?? '' } as Valores
  for (const k of CAMPOS) v[k] = f(rs.reduce((s, r) => s + r[k], 0))
  return { ...v, indicadores: indicadoresDe(v, { produtividade: null, ticketSalao: null, ticketDelivery: null }) }
}

/** Soma o dinheiro de vários meses e recalcula os indicadores a partir das somas. */
export function somarResultados(rs: ResultadoDre[]): ResultadoDre {
  return combinar(rs, (s) => s)
}

function mediaResultados(rs: ResultadoDre[]): ResultadoDre {
  return combinar(rs, (s) => Math.round(s / rs.length))
}

function ym(month: string): { y: number; m: number } {
  return { y: Number(month.slice(0, 4)), m: Number(month.slice(5, 7)) }
}

function mesStr(y: number, m: number): string {
  return `${y}-${String(m).padStart(2, '0')}-01`
}

/**
 * Comparativos do mês alvo: mês anterior, mesmo mês do ano passado, média do ano
 * e as somas do trimestre, semestre e ano (períodos de calendário, até o mês alvo).
 */
export function comparativos(
  meses: ResultadoDre[],
  alvo: string,
): { anterior?: ResultadoDre; anoPassado?: ResultadoDre; mediaAno: ResultadoDre | null; trimestre: ResultadoDre; semestre: ResultadoDre; ano: ResultadoDre } {
  const { y, m } = ym(alvo)
  const acha = (month: string) => meses.find((r) => r.month === month)
  const anterior = acha(m === 1 ? mesStr(y - 1, 12) : mesStr(y, m - 1))
  const anoPassado = acha(mesStr(y - 1, m))
  const desde = (inicio: number) =>
    meses.filter((r) => {
      const p = ym(r.month)
      return p.y === y && p.m >= inicio && p.m <= m
    })
  const doAno = desde(1)
  return {
    anterior,
    anoPassado,
    mediaAno: doAno.length ? mediaResultados(doAno) : null,
    trimestre: somarResultados(desde(Math.floor((m - 1) / 3) * 3 + 1)),
    semestre: somarResultados(desde(m <= 6 ? 1 : 7)),
    ano: somarResultados(doAno),
  }
}
