import { describe, expect, it } from 'vitest'
import ExcelJS from 'exceljs'
import {
  lerCardapio,
  lerConsumo,
  lerCustoFixo,
  lerDreMensal,
  lerLivroCaixa,
  lerMapa,
  parseValor,
} from './leitores.ts'

const d = (y: number, m: number, dia: number) => new Date(Date.UTC(y, m - 1, dia))
const nova = (nome: string) => new ExcelJS.Workbook().addWorksheet(nome)

describe('parseValor', () => {
  it('números são reais e viram centavos', () => {
    expect(parseValor(12.34)).toBe(1234)
    expect(parseValor(0.1 + 0.2)).toBe(30)
    expect(parseValor(-5)).toBe(-500)
  })
  it('textos em formato brasileiro', () => {
    expect(parseValor('R$ 1.234,56')).toBe(123456)
    expect(parseValor('1.234,56')).toBe(123456)
    expect(parseValor('-50,00')).toBe(-5000)
    expect(parseValor('100,66')).toBe(10066)
  })
  it('erros, vazio e texto viram null', () => {
    expect(parseValor('#REF!')).toBeNull()
    expect(parseValor({ error: '#REF!' })).toBeNull()
    expect(parseValor(null)).toBeNull()
    expect(parseValor('')).toBeNull()
    expect(parseValor('abc')).toBeNull()
  })
})

describe('lerLivroCaixa', () => {
  function livro() {
    const ws = nova('2026')
    ws.addRow(['LIVRO CAIXA'])
    ws.addRow([' data ', 'Descrição', 'Saída', 'Entrada', 'Saldo', 'Pagamento', 'Forma', 'Classificação'])
    ws.addRow(['JUNHO'])
    ws.addRow([d(2026, 6, 10), 'Feira', 50.5, null, null, 'PAGO 25/06', 'C', 'Insumos'])
    ws.addRow([d(2026, 6, 11), 'Recebimento', null, { formula: '100+20.5', result: 120.5 }, null, null, null, null])
    ws.addRow([d(2023, 6, 12), 'Data de outro ano', 10, null])
    ws.addRow([d(2026, 6, 13), 'Quebrado', { error: '#REF!' }, null])
    ws.addRow([d(2026, 6, 14), 'Sem nada', null, null])
    ws.addRow([null, 'Sem data', 9, null])
    ws.addRow([d(2026, 6, 15), 'Texto', 'abc', null])
    ws.addRow(['JULHO'])
    ws.addRow([d(2026, 5, 30), 'Mês errado', 5, null])
    ws.addRow([d(2026, 7, 2), 'Julho ok', 7, null, null, d(2026, 7, 5)])
    return ws
  }
  it('lê linhas, ajusta pagoEm e lista pendências com aba e linha', () => {
    const { itens, pendencias } = lerLivroCaixa(livro())
    expect(itens.map((i) => i.descricao)).toEqual(['Feira', 'Recebimento', 'Julho ok'])
    expect(itens[0]).toMatchObject({
      aba: '2026', linha: 4, data: '2026-06-10', saida: 5050, entrada: 0,
      pagoEm: '2026-06-25', letraForma: 'C', classificacao: 'Insumos',
    })
    expect(itens[1]).toMatchObject({ entrada: 12050, saida: 0, pagoEm: '2026-06-11', letraForma: null })
    expect(itens[2].pagoEm).toBe('2026-07-05')
    expect(pendencias.map((p) => [p.linha, p.motivo])).toEqual([
      [6, 'Data fora do mês'],
      [7, 'Valor inválido'],
      [8, 'Sem valor'],
      [10, 'Valor inválido'],
      [12, 'Data fora do mês'],
    ])
    expect(pendencias[0]).toMatchObject({ aba: '2026', texto: '2023-06-12' })
    expect(pendencias[1].texto).toBe('#REF!')
  })
  it('ignora linhas VENDAS (fórmula sem resultado) e devolve as datas delas', () => {
    const ws = nova('2026')
    ws.addRow(['DATA', 'DESCRIÇÃO', 'SAÍDA', 'ENTRADA'])
    ws.addRow(['JUNHO'])
    ws.addRow([d(2026, 6, 1), ' Vendas ', null, { formula: "'Mapa'!F64" }])
    ws.addRow([d(2026, 6, 2), 'Feira', null, { formula: "'Mapa'!F65" }])
    ws.addRow([d(2026, 6, 3), 'Feira', 10, null])
    const r = lerLivroCaixa(ws)
    expect(r.diasVendas).toEqual(['2026-06-01'])
    expect(r.itens.map((i) => i.linha)).toEqual([5])
    expect(r.pendencias.map((p) => [p.linha, p.motivo])).toEqual([[4, 'Valor inválido']])
  })
  it('aceita data do mês vizinho no bloco; dois meses de distância é pendência', () => {
    const ws = nova('2026')
    ws.addRow(['DATA', 'DESCRIÇÃO', 'SAÍDA', 'ENTRADA', 'SALDO', 'PAGAMENTO'])
    ws.addRow(['AGOSTO'])
    ws.addRow([d(2026, 7, 31), 'Conta de luz', 80, null, null, 'PAGO 01/08'])
    ws.addRow([d(2026, 9, 1), 'Mês seguinte', 5, null])
    ws.addRow([d(2026, 6, 30), 'Dois meses antes', 5, null])
    ws.addRow([d(2026, 10, 1), 'Dois meses depois', 5, null])
    const { itens, pendencias } = lerLivroCaixa(ws)
    expect(itens.map((i) => [i.data, i.pagoEm])).toEqual([
      ['2026-07-31', '2026-08-01'],
      ['2026-09-01', '2026-09-01'],
    ])
    expect(pendencias.map((p) => [p.linha, p.motivo])).toEqual([
      [5, 'Data fora do mês'],
      [6, 'Data fora do mês'],
    ])
  })
  it('ano do bloco vem da ordem dos blocos (DEZEMBRO -> JANEIRO)', () => {
    const ws = nova('2026')
    ws.addRow(['DATA', 'DESCRIÇÃO', 'SAÍDA', 'ENTRADA'])
    ws.addRow(['DEZEMBRO'])
    ws.addRow([d(2026, 12, 10), 'A', 1, null])
    ws.addRow(['JANEIRO'])
    ws.addRow([d(2026, 12, 28), 'B', 1, null])
    ws.addRow([d(2026, 12, 29), 'C', 1, null])
    ws.addRow([d(2026, 12, 30), 'D', 1, null])
    ws.addRow([d(2027, 1, 3), 'E', 1, null])
    const { itens, pendencias } = lerLivroCaixa(ws)
    expect(pendencias).toEqual([])
    expect(itens.map((i) => i.descricao)).toEqual(['A', 'B', 'C', 'D', 'E'])
  })
  it('bloco inteiro com ano errado depois de um bloco bom vira pendência', () => {
    const ws = nova('2026')
    ws.addRow(['DATA', 'DESCRIÇÃO', 'SAÍDA', 'ENTRADA'])
    ws.addRow(['JUNHO'])
    ws.addRow([d(2026, 6, 10), 'A', 1, null])
    ws.addRow(['JULHO'])
    ws.addRow([d(2023, 7, 1), 'B', 1, null])
    ws.addRow([d(2023, 7, 2), 'C', 1, null])
    const { itens, pendencias } = lerLivroCaixa(ws)
    expect(itens.map((i) => i.descricao)).toEqual(['A'])
    expect(pendencias.map((p) => p.linha)).toEqual([5, 6])
  })
  it('PAGO dd/mm vira o ano (dezembro -> janeiro)', () => {
    const ws = nova('2026')
    ws.addRow(['DATA', 'DESCRIÇÃO', 'SAÍDA', 'ENTRADA', 'SALDO', 'PAGAMENTO'])
    ws.addRow(['DEZEMBRO'])
    ws.addRow([d(2026, 12, 28), 'A', 1, null, null, 'PAGO 05/01'])
    ws.addRow([d(2026, 1, 3), 'B', 1, null, null, 'PAGO 28/12'])
    const { itens } = lerLivroCaixa(ws)
    expect(itens[0].pagoEm).toBe('2027-01-05')
  })
  it('sem cabeçalho vira pendência', () => {
    const { itens, pendencias } = lerLivroCaixa(nova('x'))
    expect(itens).toEqual([])
    expect(pendencias).toHaveLength(1)
  })
})

describe('lerMapa', () => {
  it('deriva as datas pela regra do mapaDoMes (semana 1 contém o dia 1)', () => {
    const ws = nova('Mapa')
    ws.addRow(['SETEMBRO'])
    ws.addRow(['', 'Seg', 'Ter', 'Qua', 'Qui', 'Sex', 'Sáb', 'Dom'])
    // 1º/set/2026 é terça: a primeira semana começa com a segunda 31/08 (fora do mês).
    ws.addRow(['PRIMEIRA SEMANA'])
    ws.addRow(['SEGUNDA SEMANA', 100, 200, null, null, null, null, null])
    ws.addRow(['TERCEIRA SEMANA'])
    ws.addRow(['QUARTA SEMANA', '1.234,56', 50, null, null, null, null, 7])
    ws.addRow(['QUINTA SEMANA', 10, 20, 30, 40, null, null, null])
    ws.addRow(['QUANTIDADE', 301])
    ws.addRow(['TICKET', '100,66'])
    ws.addRow(['OUTUBRO'])
    ws.addRow(['PRIMEIRA SEMANA', null, null, null, 1, 2, 3, 4])
    const { itens, pendencias } = lerMapa(ws, 2026)
    expect(itens.map((m) => m.month)).toEqual(['2026-09-01', '2026-10-01'])
    const set = itens[0]
    expect(set.dias).toContainEqual({ day: '2026-09-07', cents: 10000 })
    expect(set.dias).toContainEqual({ day: '2026-09-08', cents: 20000 })
    expect(set.dias).toContainEqual({ day: '2026-09-21', cents: 123456 })
    expect(set.dias).toContainEqual({ day: '2026-09-27', cents: 700 })
    // quinta semana: 28/09 seg..., 30/09 qua é o último dia; quinta 01/10 fica fora
    expect(set.dias).toContainEqual({ day: '2026-09-30', cents: 3000 })
    expect(set.dias.find((x) => x.day === '2026-09-28')?.cents).toBe(1000)
    expect(set.pedidos).toBe(301)
    expect(set.ticket).toBe(10066)
    expect(pendencias).toEqual([
      { aba: 'Mapa', linha: 7, motivo: 'Valor em dia fora do mês', texto: '40' },
    ])
    // outubro de 2026 começa numa quinta: seg..qua da primeira semana ficam fora; 1/10 = quinta
    expect(itens[1].dias.map((x) => x.day)).toEqual(['2026-10-01', '2026-10-02', '2026-10-03', '2026-10-04'])
  })
  it('mês com primeira semana vazia', () => {
    const ws = nova('Mapa')
    ws.addRow(['SETEMBRO'])
    ws.addRow(['PRIMEIRA SEMANA'])
    ws.addRow(['SEGUNDA SEMANA'])
    ws.addRow(['TERCEIRA SEMANA'])
    ws.addRow(['QUARTA SEMANA', 5])
    const { itens } = lerMapa(ws, 2026)
    expect(itens[0].dias).toEqual([{ day: '2026-09-21', cents: 500 }])
  })
})

describe('lerDreMensal', () => {
  it('com o ano da planilha, usa esse ano no lugar do ano do modelo (cabeçalho de 2024)', () => {
    const ws = nova('DRE')
    ws.addRow(['DRE', d(2024, 9, 1), d(2024, 10, 1)])
    ws.addRow(['Aluguel', 4000, 4000])
    expect(lerDreMensal(ws, 2026).itens.map((m) => m.month)).toEqual(['2026-09-01', '2026-10-01'])
    expect(lerDreMensal(ws).itens.map((m) => m.month)).toEqual(['2024-09-01', '2024-10-01'])
  })

  it('lê só as linhas-folha de cada mês', () => {
    const ws = nova('DRE')
    ws.addRow(['DRE', d(2026, 7, 1), d(2026, 8, 1)])
    ws.addRow(['Receita', 5000, 6000])
    ws.addRow(['Gás', { formula: '620.49+351.18', result: 971.67 }, 100])
    ws.addRow(['Carnes', 10, { formula: 'B3*2', result: 20 }])
    ws.addRow(['Total Gastos Operacionais', { formula: 'SUM(B2:B4)', result: 6000 }, { formula: 'SUM(C2:C4)', result: 6000 }])
    ws.addRow(['Não operacional'])
    ws.addRow(['Taxa bancária', 30, { formula: 'SUM(C2:C3)', result: 1 }])
    ws.addRow(['Resultado', 12345, 1])
    ws.getRow(3).getCell(2).value = { formula: '620.49+351.18', result: 1 } // result errado de propósito
    const { itens, pendencias } = lerDreMensal(ws)
    expect(pendencias).toEqual([])
    expect(itens.map((m) => m.month)).toEqual(['2026-07-01', '2026-08-01'])
    expect(itens[0].linhas.map((l) => [l.rotulo, l.cents])).toEqual([
      ['Receita', 500000],
      ['Gás', 97167],
      ['Carnes', 1000],
      ['Taxa bancária', 3000],
    ])
    expect(itens[1].linhas.map((l) => l.rotulo)).toEqual(['Receita', 'Gás'])
  })
})

describe('lerDreMensal (seção não operacional)', () => {
  it('lê só as folhas operacionais e as não operacionais, sem indicadores', () => {
    const ws = nova('DRE')
    ws.getCell('B1').value = 'DRE'
    ws.getCell('D1').value = d(2026, 7, 1)
    ws.getCell('F1').value = d(2026, 8, 1)
    const linha = (rot: string, a: unknown = null, b: unknown = null) => {
      const r = ws.addRow([])
      r.getCell(2).value = rot
      if (a !== null) r.getCell(4).value = a as ExcelJS.CellValue
      if (b !== null) r.getCell(6).value = b as ExcelJS.CellValue
    }
    const f = (formula: string) => ({ formula, result: 1 })
    linha('GÁS', 100, 200)
    linha('TOTAL GASTOS OPERACIONAIS', f('SUM(D2:D2)'), f('SUM(F2:F2)'))
    linha('RESULTADO OPERACIONAL 1 (BRUTO)', f('D5-D2'), f('F5-F2'))
    linha('INDICADORES')
    linha('TICKET MEDIO SALAO', 55, 60)
    linha('TICKET MEDIO DELIVERY', 40)
    linha('INFORMAÇÕES EXTRA AO DRE')
    linha('GASTOS NÃO OPERACIONAIS', f('SUM(D9:D20)'), f('SUM(F9:F20)'))
    linha('DESPESAS COM SÓCIOS OU INVESTIMENTOS', f('D10+D11'))
    linha('INVESTIMENTO X', f('D1*2'), 300)
    linha('DISTRIBUIÇÃO DE LUCRO: SÓCIO 1', 1500)
    linha('SAÍDAS QUE NÃO FAZEM PARTE DO LUCRO', f('SUM(D12:D14)'))
    linha('MOBILIÁRIO/LOUÇAS', f('71.9'), null)
    linha('CONSULTORIA EXTERNA', f('2048.12+1020+24'), f('400+400'))
    linha('"SALDO"=LUCRO OPERACIONAL-INVESTIMENTOS', 999, 999)
    linha('(INFORMAÇÕES NÃO OPERACIONAIS)', 5, 5)
    linha('OUTRA COISA', 7, 7)
    const { itens, pendencias } = lerDreMensal(ws)
    expect(pendencias).toEqual([])
    expect(itens[0].linhas.map((l) => [l.rotulo, l.cents])).toEqual([
      ['GÁS', 10000],
      ['DISTRIBUIÇÃO DE LUCRO: SÓCIO 1', 150000],
      ['MOBILIÁRIO/LOUÇAS', 7190],
      ['CONSULTORIA EXTERNA', 309212],
    ])
    expect(itens[1].linhas.map((l) => [l.rotulo, l.cents])).toEqual([
      ['GÁS', 20000],
      ['INVESTIMENTO X', 30000],
      ['CONSULTORIA EXTERNA', 80000],
    ])
  })
})

describe('lerCustoFixo', () => {
  it('lê despesas até o total', () => {
    const ws = nova('Fixo')
    ws.addRow(['Custos'])
    ws.addRow(['Despesa', 'Valor mensal'])
    ws.addRow(['Aluguel', 3500])
    ws.addRow(['Internet', '99,90'])
    ws.addRow(['Contador', null])
    ws.addRow(['Total', 3600])
    const { itens, pendencias } = lerCustoFixo(ws)
    expect(itens).toEqual([
      { descricao: 'Aluguel', cents: 350000 },
      { descricao: 'Internet', cents: 9990 },
    ])
    expect(pendencias).toEqual([{ aba: 'Fixo', linha: 5, motivo: 'Sem valor', texto: 'Contador' }])
  })
})

describe('lerConsumo', () => {
  it('lê data e valor até o TOTAL', () => {
    const ws = nova('Consumo Ana')
    ws.addRow(['Data', 'Valor', 'Obs'])
    ws.addRow([d(2026, 3, 5), 40, 'almoço'])
    ws.addRow(['10/03/2026', '12,50', null])
    ws.addRow([d(2026, 3, 11), 'x'])
    ws.addRow(['TOTAL', 52.5])
    ws.addRow([d(2026, 3, 12), 99])
    const { itens, pendencias } = lerConsumo(ws)
    expect(itens).toEqual({
      aba: 'Consumo Ana',
      itens: [
        { day: '2026-03-05', cents: 4000, obs: 'almoço', linha: 2 },
        { day: '2026-03-10', cents: 1250, obs: null, linha: 3 },
      ],
    })
    expect(pendencias).toEqual([{ aba: 'Consumo Ana', linha: 4, motivo: 'Valor inválido', texto: 'x' }])
  })

  it('notinhas antes da virada para janeiro são do ano anterior (data digitada sem ano)', () => {
    const ws = nova('Consumo Ana')
    ws.addRow(['Data', 'Valor'])
    ws.addRow([d(2026, 11, 29), 10])
    ws.addRow([d(2026, 12, 31), 20])
    ws.addRow([d(2026, 1, 2), 30])
    ws.addRow([d(2026, 3, 9), 40])
    expect(lerConsumo(ws).itens.itens.map((i) => i.day)).toEqual(['2025-11-29', '2025-12-31', '2026-01-02', '2026-03-09'])
  })
})

describe('lerCardapio', () => {
  it('lê pratos com e sem custo', () => {
    const ws = nova('Cardápio')
    ws.addRow(['A', 'B', 'Itens', 'Quant', 'Valor Total', 'Cardapio Novo', 'Ficha Tecnica'])
    ws.addRow(['X', 'Y', 'Risoto', 12, 480, 40, 11.25])
    ws.addRow([null, null, 'Salada', 3, 90, 30, null])
    ws.addRow([null, null, null, 1, 1, 1, 1])
    const { itens, pendencias } = lerCardapio(ws)
    expect(pendencias).toEqual([])
    expect(itens).toEqual([
      { linha: 2, nome: 'Risoto', letraA: 'X', letraB: 'Y', quantidade: 12, valorTotal: 48000, preco: 4000, custo: 1125 },
      { linha: 3, nome: 'Salada', letraA: null, letraB: null, quantidade: 3, valorTotal: 9000, preco: 3000, custo: null },
    ])
  })
})
