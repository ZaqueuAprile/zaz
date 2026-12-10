import ExcelJS from 'exceljs'
import { describe, expect, it } from 'vitest'
import { centavos, dataIso, ErroSaipos, lerArquivo, lerPlanilha, normNome, type LeituraItens, type LeituraPagamentos, type LeituraPeriodo } from './ler.ts'

// Planilhas sintéticas no formato dos relatórios do Saipos (nenhuma planilha real de cliente).
function aba(linhas: unknown[][], nome = 'Planilha'): ExcelJS.Worksheet {
  const ws = new ExcelJS.Workbook().addWorksheet(nome)
  for (const l of linhas) ws.addRow(l)
  return ws
}

const CAB_PAG = ['Forma de pagamento', 'Valor total dos pagamentos (R$)', 'Quantidade de pagamentos', '%']
function pagamentos(dias: string[], linhas: unknown[][]): ExcelJS.Worksheet {
  return aba([[...CAB_PAG, ...dias.map((d) => `Dia - ${d}`)], ...linhas], 'Vendas por forma de pagamento')
}

const CAB_PER = ['Pedido', 'Nº', 'Data da venda', 'Cliente', 'Está cancelado', 'Total taxa de serviço', 'Total']
function periodo(pedidos: { pedido: string; data: unknown; cancelado: string; total: unknown; taxa: unknown }[]): ExcelJS.Worksheet {
  return aba(
    [CAB_PER, ...pedidos.map((p, i) => [p.pedido, i + 1, p.data, 'Cliente', p.cancelado, p.taxa, p.total])],
    'Vendas por período',
  )
}

// Layout do arquivo real: linha 3 em branco, cabeçalho "Itens" na 4, linha 5 em branco, itens a partir da 6,
// linha em branco, cabeçalho "Opções", linha em branco e os complementos.
function itens(linhas: unknown[][], opcoes: unknown[][] = [['- Nada ', 3, '0', '0'], ['- Bacon extra', 2, '8', '0']]): ExcelJS.Worksheet {
  return aba(
    [
      ['Data Inicial:', 'Data Final:', 'Loja:'],
      ['01/12/2026', '31/12/2026', ''],
      [],
      ['Itens', 'Quantidade', 'Valor Total', 'Percentual'],
      [],
      ...linhas,
      [],
      ['Opções', 'Quantidade', 'Valor Total', 'Percentual'],
      [],
      ...opcoes,
    ],
    'ItensVendidos',
  )
}

function erro(f: () => unknown): ErroSaipos {
  try {
    f()
  } catch (e) {
    if (e instanceof ErroSaipos) return e
    throw e
  }
  throw new Error('não lançou')
}

describe('reconhecimento', () => {
  it('reconhece os três formatos', () => {
    expect(lerPlanilha(pagamentos(['02/12/2026'], [['Pix', '10', 1, '100', '10']]), 'a.xlsx').tipo).toBe('pagamentos')
    expect(lerPlanilha(periodo([{ pedido: 'Salão', data: '02/12/2026 19:59', cancelado: 'N', total: '10', taxa: '1' }]), 'b.xlsx').tipo).toBe('periodo')
    expect(lerPlanilha(itens([['Prato', 1, '10', '100']]), 'c.xlsx').tipo).toBe('itens')
  })

  it('formato desconhecido lança ErroSaipos', () => {
    const e = erro(() => lerPlanilha(aba([['Nome', 'Valor'], ['x', 1]]), 'x.xlsx'))
    expect(e.codigo).toBe('formato_desconhecido')
    expect(e.arquivo).toBe('x.xlsx')
    // Itens sem a seção "Itens" também não é reconhecido.
    expect(erro(() => lerPlanilha(aba([['Data Inicial:', 'Data Final:'], ['01/12/2026', '31/12/2026']]), 'y.xlsx')).codigo).toBe('formato_desconhecido')
  })

  it('aba vazia lança arquivo_vazio', () => {
    expect(erro(() => lerPlanilha(aba([]), 'v.xlsx')).codigo).toBe('arquivo_vazio')
  })
})

describe('pagamentos', () => {
  it('lê vendas por dia e forma', () => {
    const l = lerPlanilha(
      pagamentos(['02/12/2026', '03/12/2026'], [
        ['Crédito', '268.4', 1, '53.5', '268.4', ''],
        ['Débito', '233.2', 1, '46.5', '', '233.2'],
      ]),
      'pag.xlsx',
    ) as LeituraPagamentos
    expect(l).toMatchObject({ tipo: 'pagamentos', arquivo: 'pag.xlsx', inicio: '2026-12-02', fim: '2026-12-03', linhasLidas: 2, formasDesconhecidas: [] })
    expect(l.vendas).toEqual([
      { dia: '2026-12-02', forma: 'credito', cents: 26840 },
      { dia: '2026-12-03', forma: 'debito', cents: 23320 },
    ])
  })

  it('período vai do primeiro ao último Dia - mesmo vazio', () => {
    const l = lerPlanilha(
      pagamentos(['01/12/2026', '02/12/2026', '03/12/2026', '04/12/2026'], [['Pix', '10', 1, '100', '', '10', '', null]]),
      'p.xlsx',
    ) as LeituraPagamentos
    expect(l.inicio).toBe('2026-12-01')
    expect(l.fim).toBe('2026-12-04')
    expect(l.vendas).toEqual([{ dia: '2026-12-02', forma: 'pix', cents: 1000 }])
  })

  it('formas sem acento e maiúsculas', () => {
    const l = lerPlanilha(
      pagamentos(['02/12/2026'], [
        ['CRÉDITO', 0, 1, 0, '1'],
        ['Credito', 0, 1, 0, 2.5],
        ['PIX', 0, 1, 0, '3'],
        ['Dinheiro', 0, 1, 0, '4'],
        ['Fiado', 0, 1, 0, '5'],
      ]),
      'p.xlsx',
    ) as LeituraPagamentos
    expect(l.formasDesconhecidas).toEqual([])
    // Duas linhas da mesma forma no mesmo dia viram uma venda só.
    expect(l.vendas).toEqual([
      { dia: '2026-12-02', forma: 'credito', cents: 350 },
      { dia: '2026-12-02', forma: 'pix', cents: 300 },
      { dia: '2026-12-02', forma: 'dinheiro', cents: 400 },
      { dia: '2026-12-02', forma: 'fiado', cents: 500 },
    ])

    const v = lerPlanilha(pagamentos(['02/12/2026'], [['Vale Refeição', 0, 1, 0, '12.34'], ['Vale  refeição', 0, 1, 0, '1']]), 'p.xlsx') as LeituraPagamentos
    expect(v.vendas).toEqual([{ dia: '2026-12-02', forma: 'externa', cents: 1334 }])
    expect(v.formasDesconhecidas).toEqual(['Vale Refeição'])
  })

  it('usa só as colunas Dia - e acha as colunas pelo nome', () => {
    const ws = aba([
      ['Forma de pagamento', 'Dia - 03/12/2026', '%', 'Dia - 02/12/2026', 'Valor total dos pagamentos (R$)'],
      ['Pix', '7', '50', '3', '10'],
    ])
    const l = lerPlanilha(ws, 'p.xlsx') as LeituraPagamentos
    expect(l.inicio).toBe('2026-12-02')
    expect(l.fim).toBe('2026-12-03')
    expect(l.vendas).toEqual([
      { dia: '2026-12-02', forma: 'pix', cents: 300 },
      { dia: '2026-12-03', forma: 'pix', cents: 700 },
    ])
  })

  it('pagamentos com valor negativo lança valor_negativo', () => {
    expect(erro(() => lerPlanilha(pagamentos(['02/12/2026'], [['Pix', 0, 1, 0, '-10']]), 'p.xlsx')).codigo).toBe('valor_negativo')
  })

  it('linha Total é ignorada, sem aviso', () => {
    const l = lerPlanilha(pagamentos(['02/12/2026'], [['Pix', 0, 1, 0, '10'], [' TOTAL ', 0, 1, 0, '10']]), 'p.xlsx') as LeituraPagamentos
    expect(l.vendas).toEqual([{ dia: '2026-12-02', forma: 'pix', cents: 1000 }])
    expect(l.formasDesconhecidas).toEqual([])
    expect(l.linhasLidas).toBe(1)
  })

  it('valor que não é número lança formato_desconhecido', () => {
    expect(erro(() => lerPlanilha(pagamentos(['02/12/2026'], [['Pix', 0, 1, 0, 'abc']]), 'p.xlsx')).codigo).toBe('formato_desconhecido')
  })
})

describe('período', () => {
  it('periodo soma por dia e origem e ignora cancelados', () => {
    const l = lerPlanilha(
      periodo([
        { pedido: 'Salão', data: '02/12/2026 19:59', cancelado: 'N', total: '268.4', taxa: '24.4' },
        { pedido: 'Salão', data: '02/12/2026 20:10', cancelado: 'S', total: '50', taxa: '5' },
        { pedido: 'Delivery', data: '02/12/2026 21:00', cancelado: 'N', total: '100', taxa: '0' },
      ]),
      'per.xlsx',
    ) as LeituraPeriodo
    expect(l).toMatchObject({ tipo: 'periodo', arquivo: 'per.xlsx', inicio: '2026-12-02', fim: '2026-12-02', linhasLidas: 3, pedidos: 2, cancelados: 1, origensDesconhecidas: [] })
    expect(l.dias).toEqual([
      { dia: '2026-12-02', channel: 'salao', total_cents: 26840, taxa_cents: 2440, pedidos: 1 },
      { dia: '2026-12-02', channel: 'delivery', total_cents: 10000, taxa_cents: 0, pedidos: 1 },
    ])
  })

  it('soma pedidos do mesmo dia e origem e mapeia Ficha, Entrega e Retirada', () => {
    const l = lerPlanilha(
      periodo([
        { pedido: 'Ficha', data: '03/12/2026 12:00', cancelado: 'N', total: 10, taxa: 1 },
        { pedido: 'Salão', data: '03/12/2026 13:00', cancelado: 'n', total: '20.5', taxa: '' },
        { pedido: 'Entrega', data: '02/12/2026 13:00', cancelado: 'N', total: '5', taxa: null },
        { pedido: 'RETIRADA', data: '02/12/2026 14:00', cancelado: 'N', total: '6', taxa: '0' },
      ]),
      'per.xlsx',
    ) as LeituraPeriodo
    expect(l.inicio).toBe('2026-12-02')
    expect(l.fim).toBe('2026-12-03')
    expect(l.dias).toEqual([
      { dia: '2026-12-02', channel: 'delivery', total_cents: 1100, taxa_cents: 0, pedidos: 2 },
      { dia: '2026-12-03', channel: 'salao', total_cents: 3050, taxa_cents: 100, pedidos: 2 },
    ])
  })

  it('origem desconhecida vai para salão com aviso', () => {
    const l = lerPlanilha(
      periodo([
        { pedido: 'Balcão', data: '02/12/2026 10:00', cancelado: 'N', total: '30', taxa: '0' },
        { pedido: 'Balcão ', data: '02/12/2026 11:00', cancelado: 'N', total: '20', taxa: '0' },
      ]),
      'per.xlsx',
    ) as LeituraPeriodo
    expect(l.dias).toEqual([{ dia: '2026-12-02', channel: 'salao', total_cents: 5000, taxa_cents: 0, pedidos: 2 }])
    expect(l.origensDesconhecidas).toEqual(['Balcão'])
  })

  it('data da venda inválida lança formato_desconhecido', () => {
    expect(
      erro(() => lerPlanilha(periodo([{ pedido: 'Salão', data: 'ontem', cancelado: 'N', total: '1', taxa: '0' }]), 'p.xlsx')).codigo,
    ).toBe('formato_desconhecido')
  })

  it('período com valor negativo lança valor_negativo', () => {
    expect(
      erro(() => lerPlanilha(periodo([{ pedido: 'Salão', data: '02/12/2026 10:00', cancelado: 'N', total: '10', taxa: -1 }]), 'p.xlsx')).codigo,
    ).toBe('valor_negativo')
  })

  it('sem pedidos lança arquivo_vazio', () => {
    expect(erro(() => lerPlanilha(periodo([]), 'p.xlsx')).codigo).toBe('arquivo_vazio')
  })
})

describe('itens', () => {
  it('itens lê só a seção Itens', () => {
    const l = lerPlanilha(itens([['Risoto ', 3, '150', '60'], ['Água', 4, 20.5, '40']]), 'it.xlsx') as LeituraItens
    expect(l).toMatchObject({ tipo: 'itens', arquivo: 'it.xlsx', inicio: '2026-12-01', fim: '2026-12-31', linhasLidas: 2, quantidadesArredondadas: [] })
    expect(l.itens).toEqual([
      { nome: 'Risoto', quantidade: 3, cents: 15000 },
      { nome: 'Água', quantidade: 4, cents: 2050 },
    ])
    expect(l.itens.some((i) => i.nome.includes('Nada') || i.nome.includes('Bacon'))).toBe(false)
  })

  it('linha em branco depois do cabeçalho é pulada; Opções antes de qualquer item encerra', () => {
    expect(lerPlanilha(itens([['Pizza', 1, '40', '100']]), 'it.xlsx')).toMatchObject({ linhasLidas: 1, itens: [{ nome: 'Pizza', quantidade: 1, cents: 4000 }] })
    // Sem itens, os complementos da seção Opções não são lidos.
    expect(erro(() => lerPlanilha(itens([]), 'it.xlsx')).codigo).toBe('arquivo_vazio')
  })

  it('itens com nome igual normalizado são somados', () => {
    const l = lerPlanilha(itens([['Coca cola zero ', 12, '108', '90'], ['coca  cola zero', 1, '9', '10']]), 'it.xlsx') as LeituraItens
    expect(l.itens).toEqual([{ nome: 'Coca cola zero', quantidade: 13, cents: 11700 }])
  })

  it('quantidade fracionária é arredondada e listada', () => {
    const l = lerPlanilha(itens([['Queijo', '1,5', '30', '50'], ['Azeitona', 0.4, '4', '10'], ['Pão', 3, '9', '40']]), 'it.xlsx') as LeituraItens
    expect(l.itens).toEqual([
      { nome: 'Queijo', quantidade: 2, cents: 3000 },
      { nome: 'Azeitona', quantidade: 1, cents: 400 },
      { nome: 'Pão', quantidade: 3, cents: 900 },
    ])
    expect(l.quantidadesArredondadas).toEqual(['Queijo', 'Azeitona'])
  })

  it('itens com valor ou quantidade negativa lança valor_negativo', () => {
    expect(erro(() => lerPlanilha(itens([['Pão', 1, '-9', '40']]), 'it.xlsx')).codigo).toBe('valor_negativo')
    expect(erro(() => lerPlanilha(itens([['Pão', -1, '9', '40']]), 'it.xlsx')).codigo).toBe('valor_negativo')
    expect(erro(() => lerPlanilha(itens([['Pão', '-1', '9', '40']]), 'it.xlsx')).codigo).toBe('valor_negativo')
  })

  it('sem itens lança arquivo_vazio', () => {
    expect(erro(() => lerPlanilha(itens([]), 'it.xlsx')).codigo).toBe('arquivo_vazio')
  })
})

describe('células', () => {
  it('data como Date não desloca o dia', () => {
    expect(dataIso(new Date(Date.UTC(2026, 11, 2)))).toBe('2026-12-02')
    const l = lerPlanilha(
      periodo([{ pedido: 'Salão', data: new Date(Date.UTC(2026, 11, 2, 23, 30)), cancelado: 'N', total: '1', taxa: '0' }]),
      'p.xlsx',
    ) as LeituraPeriodo
    expect(l.dias[0].dia).toBe('2026-12-02')
  })

  it('dataIso', () => {
    expect(dataIso('02/12/2026')).toBe('2026-12-02')
    expect(dataIso('02/12/2026 19:59')).toBe('2026-12-02')
    expect(dataIso('02/12/2026, 19:59:09')).toBe('2026-12-02')
    expect(dataIso(' 31/01/2027 ')).toBe('2027-01-31')
    expect(dataIso('31/02/2026')).toBeNull()
    expect(dataIso('2026-12-02')).toBeNull()
    expect(dataIso('')).toBeNull()
    expect(dataIso(null)).toBeNull()
    expect(dataIso(46000)).toBeNull()
  })

  it('centavos', () => {
    const casos: [unknown, number | null][] = [
      [268.4, 26840],
      ['268.4', 26840],
      ['1.234,56', 123456],
      ['', null],
      ['  ', null],
      [null, null],
      [undefined, null],
      [0, 0],
      ['0', 0],
      ['11868.61', 1186861],
      [0.1 + 0.2, 30],
      [-5.5, -550],
      ['abc', null],
      [Number.NaN, null],
      [{ formula: 'A1+A2', result: 12.3 }, 1230],
      [{ richText: [{ text: '1' }, { text: '0.5' }] }, 1050],
    ]
    for (const [v, c] of casos) expect([v, centavos(v)]).toEqual([v, c])
  })

  it('normNome', () => {
    const casos: [string, string][] = [
      [' Água  sem GÁS ', 'agua sem gas'],
      ['Coca cola zero ', 'coca cola zero'],
      ['coca\tcola\n zero', 'coca cola zero'],
      ['CRÉDITO', 'credito'],
      ['Ação Çúçá', 'acao cuca'],
      ['Pão\u00a0de queijo', 'pao\u00a0de queijo'], // espaço não separável não é \s no Postgres
      ['', ''],
    ]
    for (const [s, n] of casos) expect([s, normNome(s)]).toEqual([s, n])
  })
})

describe('lerArquivo', () => {
  it('lê a primeira aba do xlsx', async () => {
    const wb = new ExcelJS.Workbook()
    const ws = wb.addWorksheet('Vendas por forma de pagamento')
    ws.addRow([...CAB_PAG, 'Dia - 02/12/2026'])
    ws.addRow(['Pix', '10', 1, '100', '10'])
    wb.addWorksheet('Outra').addRow(['Nome'])
    const buf = await wb.xlsx.writeBuffer()
    const ab = buf instanceof ArrayBuffer ? buf : new Uint8Array(buf as ArrayLike<number>).buffer
    const l = await lerArquivo(ab, 'pag.xlsx')
    expect(l.tipo).toBe('pagamentos')
    expect((l as LeituraPagamentos).vendas).toEqual([{ dia: '2026-12-02', forma: 'pix', cents: 1000 }])
  })

  it('arquivo que não é xlsx lança formato_desconhecido', async () => {
    await expect(lerArquivo(new TextEncoder().encode('não é xlsx').buffer as ArrayBuffer, 'x.csv')).rejects.toMatchObject({ codigo: 'formato_desconhecido', arquivo: 'x.csv' })
  })
})
