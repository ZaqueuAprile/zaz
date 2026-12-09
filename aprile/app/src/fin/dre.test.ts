import { describe, expect, it } from 'vitest'
import type { DreGroup } from './grupos.ts'
import {
  buildDre,
  comparativos,
  pontoEquilibrioTrimestre,
  somarResultados,
  type Conta,
  type LinhaDre,
  type MesDados,
  type ResultadoDre,
} from './dre.ts'

// Plano sintético: uma conta e uma folha por grupo, e duas folhas na receita e no não operacional.
const GRUPOS: DreGroup[] = [
  'receita', 'deducoes', 'cmv_comida', 'cmv_bebidas', 'cmv_embalagens', 'cmo_eventual', 'tarifas', 'impostos',
  'ocupacao', 'utilidades', 'administrativas', 'marketing', 'manutencao', 'terceirizados', 'pessoal', 'retirada',
  'financeiras', 'nao_operacional', 'so_caixa',
]
const contas: Conta[] = []
GRUPOS.forEach((g, i) => {
  contas.push({ id: `c-${g}`, parentId: null, level: 'conta', name: `Conta ${g}`, group: g, partnerKind: g === 'retirada' ? 'pro_labore' : null, sort: i })
  contas.push({ id: `f-${g}`, parentId: `c-${g}`, level: 'folha', name: `Folha ${g}`, group: g, partnerKind: g === 'retirada' ? 'pro_labore' : null, sort: 1 })
})
contas.push({ id: 'f-receita-2', parentId: 'c-receita', level: 'folha', name: 'Outra receita', group: 'receita', partnerKind: null, sort: 2 })

const VALORES: Partial<Record<DreGroup, number>> = {
  receita: 10000, // entrada de eventos
  deducoes: 5000,
  cmv_comida: 20000,
  cmv_bebidas: 8000,
  cmv_embalagens: 2000,
  cmo_eventual: 1000,
  tarifas: 3000,
  impostos: 6000,
  ocupacao: 8000,
  utilidades: 3000,
  administrativas: 2000,
  marketing: 1000,
  manutencao: 1000,
  terceirizados: 1500,
  pessoal: 22000,
  retirada: 10000,
  financeiras: 500,
  nao_operacional: 4000,
  so_caixa: 777, // nunca entra no DRE
}

function mesBase(month = '2026-08-01', overrides: Partial<MesDados> = {}): MesDados {
  const totals = new Map<string, number>()
  for (const [g, v] of Object.entries(VALORES)) totals.set(`f-${g}`, v)
  return {
    month,
    totals,
    salesByMethod: { pix: 60000, credito: 40000 },
    salesByChannel: { salao: 70000, delivery: 30000 },
    staffCount: 10,
    orders: null,
    ticketSalao: null,
    ticketDelivery: null,
    ...overrides,
  }
}

function flat(linhas: LinhaDre[]): LinhaDre[] {
  return linhas.flatMap((l) => [l, ...flat(l.children ?? [])])
}

describe('buildDre — mês completo', () => {
  const { linhas, resultado: r } = buildDre(contas, mesBase(), { semRetirada: false })

  it('soma receita, custos, margem e resultado', () => {
    expect(r.month).toBe('2026-08-01')
    expect(r.receitaBruta).toBe(110000)
    expect(r.deducoes).toBe(5000)
    expect(r.receitaLiquida).toBe(105000)
    expect(r.cmv).toBe(30000)
    expect(r.custosVariaveis).toBe(40000)
    expect(r.margem).toBe(65000)
    expect(r.fixas).toBe(49000)
    expect(r.pessoal).toBe(22000)
    expect(r.gastosOperacionais).toBe(89000)
    expect(r.resultado).toBe(16000)
    expect(r.naoOperacional).toBe(4000)
    expect(r.saldo).toBe(12000)
  })

  it('calcula os indicadores sobre a receita líquida', () => {
    const i = r.indicadores
    expect(i.cmvPct).toBeCloseTo(30000 / 105000, 10)
    expect(i.cmoPct).toBeCloseTo(22000 / 105000, 10)
    expect(i.primePct).toBeCloseTo((30000 + 22000) / 105000, 10)
    expect(i.margemPct).toBeCloseTo(65000 / 105000, 10)
    expect(i.resultadoPct).toBeCloseTo(16000 / 105000, 10)
    expect(i.pontoEquilibrio).toBe(Math.round(49000 / (65000 / 105000)))
    expect(i.produtividade).toBe(11000)
    expect(i.ticketSalao).toBeNull()
    expect(i.ticketDelivery).toBeNull()
  })

  it('usa o ticket digitado do mês quando há', () => {
    const { resultado } = buildDre(contas, mesBase('2026-08-01', { ticketSalao: 8550, ticketDelivery: 6200 }), { semRetirada: false })
    expect(resultado.indicadores.ticketSalao).toBe(8550)
    expect(resultado.indicadores.ticketDelivery).toBe(6200)
  })

  it('produtividade é nula sem número de funcionários', () => {
    expect(buildDre(contas, mesBase('2026-08-01', { staffCount: null }), { semRetirada: false }).resultado.indicadores.produtividade).toBeNull()
    expect(buildDre(contas, mesBase('2026-08-01', { staffCount: 0 }), { semRetirada: false }).resultado.indicadores.produtividade).toBeNull()
    expect(buildDre(contas, mesBase('2026-08-01', { staffCount: -3 }), { semRetirada: false }).resultado.indicadores.produtividade).toBeNull()
  })

  it('monta as linhas na ordem do DRE', () => {
    expect(linhas.map((l) => l.key)).toEqual([
      'receita_bruta', 'deducoes', 'receita_liquida', 'custos_variaveis', 'margem', 'fixas',
      'gastos_operacionais', 'resultado', 'nao_operacional', 'saldo',
    ])
    expect(linhas.every((l) => l.nivel === 0)).toBe(true)
    const custos = linhas.find((l) => l.key === 'custos_variaveis')!
    expect(custos.children!.map((l) => l.key)).toEqual(['cmv', 'cmo_eventual', 'tarifas', 'impostos'])
    const cmv = custos.children![0]
    expect(cmv.label).toBe('CMV (compras do mês)')
    expect(cmv.cents).toBe(30000)
    expect(cmv.nivel).toBe(1)
    expect(cmv.pct).toBeCloseTo(30000 / 105000, 10)
    expect(cmv.children!.map((l) => [l.key, l.cents, l.nivel])).toEqual([
      ['cmv_comida', 20000, 2], ['cmv_bebidas', 8000, 2], ['cmv_embalagens', 2000, 2],
    ])
    const comida = cmv.children![0]
    expect(comida.children!.map((l) => [l.contaId, l.nivel])).toEqual([['c-cmv_comida', 3]])
    expect(comida.children![0].children!.map((l) => [l.contaId, l.cents, l.nivel])).toEqual([['f-cmv_comida', 20000, 4]])
    const fixas = linhas.find((l) => l.key === 'fixas')!
    expect(fixas.children!.map((l) => l.key)).toEqual([
      'ocupacao', 'utilidades', 'administrativas', 'marketing', 'manutencao', 'terceirizados', 'pessoal', 'retirada', 'financeiras',
    ])
    expect(fixas.children!.map((l) => l.cents)).toEqual([8000, 3000, 2000, 1000, 1000, 1500, 22000, 10000, 500])
  })

  it('cada linha tem o valor e o % da receita líquida', () => {
    const by = new Map(linhas.map((l) => [l.key, l]))
    expect(by.get('receita_bruta')!.cents).toBe(110000)
    expect(by.get('receita_liquida')!.pct).toBe(1)
    expect(by.get('margem')!.cents).toBe(65000)
    expect(by.get('resultado')!.cents).toBe(16000)
    expect(by.get('resultado')!.label).toBe('Resultado operacional')
    expect(by.get('saldo')!.cents).toBe(12000)
    expect(by.get('custos_variaveis')!.pct).toBeCloseTo(40000 / 105000, 10)
  })

  it('abre a receita bruta por forma de pagamento e pelas folhas de receita', () => {
    const rb = linhas.find((l) => l.key === 'receita_bruta')!
    const labels = rb.children!.map((l) => l.label)
    expect(labels.slice(0, 2)).toEqual(['Pix/transferência', 'Crédito'])
    expect(rb.children!.slice(0, 2).map((l) => l.cents)).toEqual([60000, 40000])
    const conta = rb.children!.find((l) => l.contaId === 'c-receita')!
    expect(conta.cents).toBe(10000)
    expect(conta.children!.map((l) => [l.contaId, l.cents])).toEqual([['f-receita', 10000], ['f-receita-2', 0]])
    expect(conta.children!.every((l) => l.nivel === 2)).toBe(true)
  })

  it('aninha folha na conta e conta no grupo', () => {
    const pessoal = flat(linhas).find((l) => l.key === 'pessoal')!
    expect(pessoal.nivel).toBe(1)
    expect(pessoal.children!.map((l) => [l.contaId, l.nivel])).toEqual([['c-pessoal', 2]])
    expect(pessoal.children![0].children!.map((l) => [l.contaId, l.cents, l.nivel])).toEqual([['f-pessoal', 22000, 3]])
  })

  it('nunca mostra o grupo só de caixa', () => {
    const all = flat(linhas)
    expect(all.some((l) => l.key === 'so_caixa' || l.contaId === 'c-so_caixa' || l.contaId === 'f-so_caixa')).toBe(false)
  })
})

describe('buildDre — sem retirada dos sócios', () => {
  const { linhas, resultado: r } = buildDre(contas, mesBase(), { semRetirada: true })
  it('tira a retirada das fixas e muda o nome do resultado', () => {
    const all = flat(linhas)
    expect(all.some((l) => l.key === 'retirada' || l.contaId === 'c-retirada' || l.contaId === 'f-retirada')).toBe(false)
    expect(r.fixas).toBe(39000)
    expect(r.resultado).toBe(26000)
    expect(r.saldo).toBe(22000)
    expect(linhas.find((l) => l.key === 'resultado')!.label).toBe('Resultado antes da retirada dos sócios')
  })
})

describe('buildDre — mês sem receita', () => {
  const vazio: MesDados = {
    month: '2026-08-01',
    totals: new Map([['f-ocupacao', 8000]]),
    salesByMethod: {},
    salesByChannel: {},
    staffCount: 10,
    orders: null,
    ticketSalao: null,
    ticketDelivery: null,
  }
  const { linhas, resultado: r } = buildDre(contas, vazio, { semRetirada: false })
  it('deixa os % vazios e não gera NaN', () => {
    for (const l of flat(linhas)) {
      expect(l.pct).toBeNull()
      expect(Number.isFinite(l.cents)).toBe(true)
    }
    const i = r.indicadores
    expect(i.cmvPct).toBeNull()
    expect(i.cmoPct).toBeNull()
    expect(i.primePct).toBeNull()
    expect(i.margemPct).toBeNull()
    expect(i.resultadoPct).toBeNull()
    expect(i.pontoEquilibrio).toBeNull()
    for (const v of Object.values(i)) expect(Number.isNaN(v)).toBe(false)
    expect(r.resultado).toBe(-8000)
  })

  it('receita líquida negativa também deixa os % vazios', () => {
    const neg: MesDados = { ...vazio, totals: new Map([['f-deducoes', 500]]) }
    const { resultado } = buildDre(contas, neg, { semRetirada: false })
    expect(resultado.receitaLiquida).toBe(-500)
    expect(resultado.indicadores.cmvPct).toBeNull()
    expect(resultado.indicadores.pontoEquilibrio).toBeNull()
  })

  it('margem negativa deixa o ponto de equilíbrio vazio', () => {
    const m: MesDados = { ...vazio, salesByMethod: { dinheiro: 1000 }, totals: new Map([['f-cmv_comida', 2000]]) }
    expect(buildDre(contas, m, { semRetirada: false }).resultado.indicadores.pontoEquilibrio).toBeNull()
  })
})

describe('pontoEquilibrioTrimestre', () => {
  it('faz a média ignorando meses sem valor', () => {
    expect(pontoEquilibrioTrimestre([100, null, 0, 200])).toBe(150)
    expect(pontoEquilibrioTrimestre([null, 0])).toBeNull()
    expect(pontoEquilibrioTrimestre([])).toBeNull()
    expect(pontoEquilibrioTrimestre([1, 2])).toBe(2)
  })
})

describe('comparativos e somas', () => {
  const meses = ['2025-07-01', '2026-01-01', '2026-02-01', '2026-03-01', '2026-04-01', '2026-05-01', '2026-06-01', '2026-07-01', '2026-08-01']
  const rs: ResultadoDre[] = meses.map((m) => buildDre(contas, mesBase(m), { semRetirada: false }).resultado)

  it('acha mês anterior, ano passado e as somas do período', () => {
    const c = comparativos(rs, '2026-08-01')
    expect(c.anterior?.month).toBe('2026-07-01')
    expect(c.anoPassado).toBeUndefined()
    expect(c.trimestre.receitaBruta).toBe(2 * 110000)
    expect(c.semestre.receitaBruta).toBe(2 * 110000)
    expect(c.ano.receitaBruta).toBe(8 * 110000)
    expect(c.ano.resultado).toBe(8 * 16000)
    expect(c.mediaAno?.receitaBruta).toBe(110000)
    expect(c.mediaAno?.resultado).toBe(16000)
  })

  it('acha o mesmo mês do ano passado', () => {
    const c = comparativos(rs, '2026-07-01')
    expect(c.anoPassado?.month).toBe('2025-07-01')
    expect(c.anterior?.month).toBe('2026-06-01')
    expect(c.trimestre.receitaBruta).toBe(110000)
    expect(c.semestre.receitaBruta).toBe(110000)
    expect(c.ano.receitaBruta).toBe(7 * 110000)
  })

  it('janeiro: mês anterior é dezembro do ano anterior', () => {
    const c = comparativos(rs, '2026-01-01')
    expect(c.anterior).toBeUndefined()
    const c2 = comparativos([...rs, buildDre(contas, mesBase('2025-12-01'), { semRetirada: false }).resultado], '2026-01-01')
    expect(c2.anterior?.month).toBe('2025-12-01')
  })

  it('média do ano é nula sem meses do ano', () => {
    const c = comparativos(rs, '2027-03-01')
    expect(c.mediaAno).toBeNull()
    expect(c.ano.receitaBruta).toBe(0)
    expect(c.ano.indicadores.cmvPct).toBeNull()
  })

  it('somarResultados soma o dinheiro e recalcula os indicadores', () => {
    const s = somarResultados(rs.slice(1, 3))
    expect(s.receitaLiquida).toBe(210000)
    expect(s.fixas).toBe(98000)
    expect(s.indicadores.cmvPct).toBeCloseTo(60000 / 210000, 10)
    expect(s.indicadores.pontoEquilibrio).toBe(Math.round(98000 / (130000 / 210000)))
    expect(s.indicadores.produtividade).toBeNull()
  })
})
