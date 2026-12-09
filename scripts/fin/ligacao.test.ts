import { describe, expect, it } from 'vitest'
import ExcelJS from 'exceljs'
import {
  csvPendencias,
  dadosVazios,
  dentroDoRepositorio,
  erroSaidaNoRepositorio,
  detectarAbas,
  detectarAbasPorConteudo,
  lerPeriodoCardapio,
  montarLigacao,
  pendenciasDeVendas,
  resumoPendencias,
  type Abas,
  type DadosPlanilha,
} from './ligacao.ts'
import type { LinhaLivro } from './tipos.ts'
import { contasDeTeste } from './fake-db.ts'

const contas = contasDeTeste()
const id = (nome: string) => contas.find((c) => c.name === nome && c.level === 'folha')!.id
const linha = (n: number, classificacao: string | null, extra: Partial<LinhaLivro> = {}): LinhaLivro => ({
  aba: '2026', linha: n, data: '2026-06-10', descricao: 'x', saida: 1000, entrada: 0, pagoEm: '2026-06-10',
  letraForma: null, classificacao, ...extra,
})
const abas: Abas = {
  livro: '2026', mapa: 'Mapa', dre: 'DRE', custoFixo: null, cardapio: null, consumos: [], anoMapa: 2026, periodoCardapio: null,
}
const plano = (aliases: Record<string, string> = {}) => ({
  contas,
  aliases: new Map(Object.entries(aliases)),
  socios: [],
})

describe('montarLigacao', () => {
  it('3 classificações distintas (com erros de digitação) viram 3 entradas com contagem e sugestão', () => {
    const dados: DadosPlanilha = {
      ...dadosVazios(),
      livro: [linha(4, 'Insumos'), linha(5, 'insumos '), linha(6, 'Alugel'), linha(7, 'Xyzzy')],
    }
    const l = montarLigacao(dados, abas, plano({ alugel: id('Aluguel') }))
    expect(l.classificacoes).toHaveLength(3)
    const por = Object.fromEntries(l.classificacoes.map((c) => [c.texto, c]))
    expect(por.Insumos).toMatchObject({ linhas: 2, sugestao: 'Insumos', folha: 'Insumos' })
    expect(por.Alugel).toMatchObject({ linhas: 1, sugestao: 'Aluguel' })
    expect(por.Xyzzy).toMatchObject({ linhas: 1, sugestao: null, folha: null })
  })

  it('letras P/D/B/C viram forma de pagamento; as outras ficam nulas e contadas', () => {
    const dados: DadosPlanilha = {
      ...dadosVazios(),
      livro: [
        linha(4, 'a', { letraForma: 'P' }), linha(5, 'a', { letraForma: 'p' }), linha(6, 'a', { letraForma: 'C' }),
        linha(7, 'a', { letraForma: 'X' }), linha(8, 'a', { letraForma: null }),
      ],
    }
    const l = montarLigacao(dados, abas, plano())
    expect(l.letras).toMatchObject({ P: 'pix', D: 'dinheiro', B: 'boleto', C: 'cartao_pj', X: null })
    expect(l.letrasContagem).toEqual({ P: 2, C: 1, X: 1 })
  })

  it('letras do cardápio ficam para a Aprile preencher e meses só com DRE são resumidos', () => {
    const dados: DadosPlanilha = {
      ...dadosVazios(),
      livro: [linha(4, 'a')],
      dre: [
        { month: '2026-05-01', linhas: [{ rotulo: 'Aluguel', linha: 9, cents: 100000 }] },
        { month: '2026-06-01', linhas: [{ rotulo: 'Aluguel', linha: 9, cents: 100000 }] },
        { month: '2026-07-01', linhas: [] },
      ],
      cardapio: [
        { linha: 3, nome: 'Nhoque', letraA: 'N', letraB: 'F', quantidade: 1, valorTotal: 1, preco: 1, custo: 1 },
        { linha: 4, nome: 'Vinho', letraA: 'B', letraB: 'A', quantidade: 1, valorTotal: 1, preco: 1, custo: 1 },
      ],
    }
    const l = montarLigacao(dados, abas, plano())
    expect(l.mesesResumidos).toEqual(['2026-05-01'])
    expect(l.letrasCardapio).toEqual({ N: { F: null }, B: { A: null } })
    expect(l.entradaProLaboreVira).toBe('emprestimo_socio')
    expect(l.dreLinhas).toEqual([{ rotulo: 'Aluguel', folha: 'Aluguel', sugestao: 'Aluguel' }])
  })

  it('sócios: das abas de consumo e das classificações "Pró-labore <nome>"', () => {
    const dados: DadosPlanilha = {
      ...dadosVazios(),
      livro: [linha(4, 'Pró-labore Ana')],
      consumos: [{ aba: 'Consumo Bia', itens: [] }],
    }
    const l = montarLigacao(dados, { ...abas, consumos: [{ aba: 'Consumo Bia', socio: 'Bia' }] }, plano())
    expect(l.socios).toEqual(['Ana', 'Bia'])
  })
})

describe('pendenciasDeVendas', () => {
  it('só no livro, só no mapa e só em meses com livro', () => {
    const dados: DadosPlanilha = {
      ...dadosVazios(),
      livro: [linha(4, 'a', { data: '2026-06-10' })],
      diasVendas: ['2026-06-01', '2026-06-02'],
      mapa: [
        { month: '2026-06-01', dias: [{ day: '2026-06-01', cents: 5000 }, { day: '2026-06-03', cents: 700 }], pedidos: null, ticket: null },
        // Mês sem livro: não confere.
        { month: '2026-05-01', dias: [{ day: '2026-05-04', cents: 900 }], pedidos: null, ticket: null },
      ],
    }
    const p = pendenciasDeVendas(dados)
    expect(p.map((x) => [x.motivo, x.texto])).toEqual([
      ['Venda só no livro', '2026-06-02'],
      ['Venda só no mapa', '2026-06-03'],
    ])
    expect(p[0]).toMatchObject({ aba: '2026', linha: 0 })
    expect(p[1]).toMatchObject({ aba: 'Mapa', linha: 0 })
  })
})

describe('abas e relatório', () => {
  it('detecta as abas pelo nome', () => {
    const a = detectarAbas(['LIVRO CAIXA 2026', 'Mapa de faturamento', 'DRE', 'Custo Fixo', 'Cardápio', 'Consumo Ana', 'Consumo'], 2026)
    expect(a).toMatchObject({
      livro: 'LIVRO CAIXA 2026', mapa: 'Mapa de faturamento', dre: 'DRE', custoFixo: 'Custo Fixo', cardapio: 'Cardápio',
    })
    expect(a.consumos).toEqual([{ aba: 'Consumo Ana', socio: 'Ana' }, { aba: 'Consumo', socio: null }])
  })

  it('resumo agrupa por motivo e, em "Sem valor", por classificação', () => {
    const p = [
      ...[1, 2, 3].map((n) => ({ aba: 'a', linha: n, motivo: 'Sem valor', texto: 'Insumos' })),
      { aba: 'a', linha: 9, motivo: 'Sem valor', texto: 'Luz' },
      { aba: 'a', linha: 10, motivo: 'Data fora do mês', texto: '2023-06-12' },
    ]
    expect(resumoPendencias(p)).toEqual([
      '4 × Sem valor (3 em "Insumos", 1 em "Luz")',
      '1 × Data fora do mês',
    ])
  })

  it('csv com aspas e sem fórmulas', () => {
    const csv = csvPendencias([{ aba: 'a', linha: 3, motivo: 'm', texto: '=SOMA(A1), "x"' }])
    expect(csv).toBe('aba,linha,motivo,texto\r\na,3,m,"\'=SOMA(A1), ""x"""\r\n')
  })

  it('avisa quando a saída fica dentro do repositório', () => {
    expect(dentroDoRepositorio('/repo/trabalho', '/repo')).toBe(true)
    expect(dentroDoRepositorio('/repo', '/repo')).toBe(true)
    expect(dentroDoRepositorio('/repo-outro/x', '/repo')).toBe(false)
    expect(dentroDoRepositorio('/tmp/x', '/repo')).toBe(false)
  })

  it('ler recusa saída dentro do repositório, a não ser com --forcar', () => {
    expect(erroSaidaNoRepositorio('/repo/trabalho', '/repo', false)).toMatch(/fora do repositório.*--forcar/)
    expect(erroSaidaNoRepositorio('/repo/trabalho', '/repo', true)).toBeNull()
    expect(erroSaidaNoRepositorio('/fora/trabalho', '/repo', false)).toBeNull()
  })

  it('lê o período do cardápio (Data Inicial dd/mm/aaaa a dd/mm/aaaa)', () => {
    const ws = new ExcelJS.Workbook().addWorksheet('Cardápio')
    ws.addRow(['Relatório'])
    ws.addRow(['Data Inicial', '01/07/2025 a 01/07/2026'])
    expect(lerPeriodoCardapio(ws)).toEqual({ inicio: '2025-07-01', fim: '2026-07-01' })
    expect(lerPeriodoCardapio(new ExcelJS.Workbook().addWorksheet('x'))).toBeNull()
  })
})

describe('detectarAbasPorConteudo', () => {
  const d = (dia: number) => new Date(Date.UTC(2026, 5, dia))
  function pasta() {
    const wb = new ExcelJS.Workbook()
    // Isca: nome parece livro, mas o layout é outro (sem o cabeçalho do livro caixa).
    for (const nome of ['Regime Caixa', 'Cópia de Regime Caixa']) {
      const r = wb.addWorksheet(nome)
      r.addRow(['Resumo'])
      r.addRow(['Mês', 'Total'])
      r.addRow(['JUNHO', 1000])
    }
    const f = wb.addWorksheet('Fluxo')
    f.addRow([' data ', 'Descrição', 'Saída', 'Entrada', 'Saldo', 'Pagamento', 'Forma', 'Classificação'])
    f.addRow(['JUNHO'])
    f.addRow([d(10), 'Feira', 50, null, null, null, 'P', 'Insumos'])
    f.addRow([d(11), 'Luz', 30, null, null, null, 'P', 'Luz'])
    const m = wb.addWorksheet('Faturamento')
    m.addRow(['JUNHO'])
    m.addRow(['PRIMEIRA SEMANA', 100, 200])
    const c = wb.addWorksheet('Pratos')
    c.addRow(['Itens', 'Quant', 'Valor Total', 'Cardápio novo', 'Ficha técnica'])
    c.addRow(['Nhoque', 3, 30, 10, 4])
    return wb
  }

  it('escolhe o livro pelo conteúdo, não pelo nome', () => {
    const a = detectarAbasPorConteudo(pasta(), 2026)
    expect(a.livro).toBe('Fluxo')
    expect(a.mapa).toBe('Faturamento')
    expect(a.cardapio).toBe('Pratos')
  })

  it('empate de conteúdo: prefere o nome com FLUXO', () => {
    const wb = pasta()
    const g = wb.addWorksheet('Livro velho')
    g.addRow([' data ', 'Descrição', 'Saída', 'Entrada'])
    g.addRow(['JUNHO'])
    g.addRow([d(10), 'a', 50, null])
    g.addRow([d(11), 'b', 30, null])
    expect(detectarAbasPorConteudo(wb, 2026).livro).toBe('Fluxo')
  })

  it('sem conteúdo reconhecível, volta para o nome', () => {
    const wb = new ExcelJS.Workbook()
    wb.addWorksheet('Livro Caixa').addRow(['nada'])
    expect(detectarAbasPorConteudo(wb, 2026).livro).toBe('Livro Caixa')
  })
})

describe('linhas de vendas do DRE', () => {
  it('rótulos por forma de pagamento viram vendas:<forma>, sem virar folha', () => {
    const rot = ['Dinheiro', 'PIX/Transferência', 'Cartão de Débito', 'Cartão de Crédito', 'Vendas do Fiado', 'Vendas externas (eventos)', 'Taxa de Pix', 'Recebimento de fiado', 'Aluguel']
    const dados: DadosPlanilha = { ...dadosVazios(), dre: [{ month: '2026-05-01', linhas: rot.map((r, i) => ({ rotulo: r, linha: i + 3, cents: 100 })) }] }
    const l = montarLigacao(dados, abas, plano())
    const f = Object.fromEntries(l.dreLinhas.map((x) => [x.rotulo, x.folha]))
    expect(f).toMatchObject({
      Dinheiro: 'vendas:dinheiro', 'PIX/Transferência': 'vendas:pix', 'Cartão de Débito': 'vendas:debito',
      'Cartão de Crédito': 'vendas:credito', 'Vendas do Fiado': 'vendas:fiado', 'Vendas externas (eventos)': 'vendas:externa',
      Aluguel: 'Aluguel',
    })
    expect(String(f['Taxa de Pix'])).not.toMatch(/^vendas:/)
    expect(String(f['Recebimento de fiado'])).not.toMatch(/^vendas:/)
  })
})

describe('linhas de vendas do DRE: só o bloco de receita e rótulo exato', () => {
  it('despesas com nome parecido não viram vendas', () => {
    const rot = ['Dinheiro', 'Pix', 'Vendas do Fiado', 'Serviço 10% (-)', 'Bandas Contratadas/Gastos evento', 'Agência/Anúncios/Eventos', 'Consultoria Externa/Treinamento', 'Cartão de Crédito e Débito', 'Dinheiro']
    const dados: DadosPlanilha = { ...dadosVazios(), dre: [{ month: '2026-05-01', linhas: rot.map((r, i) => ({ rotulo: r, linha: i + 3, cents: 100 })) }] }
    const l = montarLigacao(dados, abas, plano())
    const f = Object.fromEntries(l.dreLinhas.map((x) => [x.rotulo, x.folha]))
    expect(f.Dinheiro).toBe('vendas:dinheiro')
    expect(f.Pix).toBe('vendas:pix')
    expect(f['Vendas do Fiado']).toBe('vendas:fiado')
    for (const r of ['Serviço 10% (-)', 'Bandas Contratadas/Gastos evento', 'Agência/Anúncios/Eventos', 'Consultoria Externa/Treinamento', 'Cartão de Crédito e Débito']) {
      expect(String(f[r])).not.toMatch(/^vendas:/)
    }
  })

  it('rótulo exato fora do bloco de receita (depois de uma dedução) não é venda', () => {
    const dados: DadosPlanilha = {
      ...dadosVazios(),
      dre: [{ month: '2026-05-01', linhas: ['Aluguel', 'Eventos'].map((r, i) => ({ rotulo: r, linha: i + 3, cents: 100 })) }],
    }
    const l = montarLigacao(dados, abas, plano())
    expect(l.dreLinhas.find((x) => x.rotulo === 'Eventos')!.folha).toBeNull()
  })
})
