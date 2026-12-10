import { describe, expect, it } from 'vitest'
import { FakeDb, contasDeTeste } from './fake-db.ts'
import { ErroGravacao, ErroMesFechado, gravar, planejar, totaisHub } from './gravar.ts'
import { dadosVazios, montarLigacao, type Abas, type DadosPlanilha, type Ligacao } from './ligacao.ts'
import type { LinhaLivro } from './tipos.ts'

const R = 'rest-1'
const contas = contasDeTeste()
const idFolha = (nome: string) => contas.find((c) => c.name === nome && c.level === 'folha')!.id
const abas: Abas = { livro: '2026', mapa: 'Mapa', dre: 'DRE', custoFixo: 'Fixo', cardapio: 'Cardápio', consumos: [], anoMapa: 2026, periodoCardapio: null }

const linha = (n: number, classificacao: string | null, extra: Partial<LinhaLivro> = {}): LinhaLivro => ({
  aba: '2026', linha: n, data: '2026-06-10', descricao: `desc ${n}`, saida: 1000, entrada: 0, pagoEm: '2026-06-12',
  letraForma: null, classificacao, ...extra,
})

function ligacaoDe(dados: DadosPlanilha, ajustar: (l: Ligacao) => void = () => {}, abasX = abas): Ligacao {
  const l = montarLigacao(dados, abasX, { contas, aliases: new Map(), socios: [] })
  ajustar(l)
  return l
}
const mapeia = (l: Ligacao, texto: string, folha: string | null, socio?: string) => {
  const c = l.classificacoes.find((x) => x.texto === texto)!
  c.folha = folha
  if (socio) c.socio = socio
}

function dadosBase(): DadosPlanilha {
  return {
    ...dadosVazios(),
    livro: [
      linha(4, 'Insumos', { saida: 5050, letraForma: 'P' }),
      linha(5, 'Insumos', { saida: 1000, letraForma: 'Z' }),
      linha(6, 'Pró-labore Ana', { saida: 0, entrada: 300000 }),
      linha(7, 'Xyzzy', { saida: 77 }),
    ],
    diasVendas: ['2026-06-01'],
    mapa: [{ month: '2026-06-01', dias: [{ day: '2026-06-01', cents: 80000 }, { day: '2026-06-02', cents: 20000 }], pedidos: 120, ticket: 6500 }],
  }
}
function ligacaoBase(dados = dadosBase()) {
  return ligacaoDe(dados, (l) => {
    mapeia(l, 'Insumos', 'Insumos')
    mapeia(l, 'Pró-labore Ana', 'Pró-labore', 'Ana')
  })
}

describe('planejar', () => {
  it('não grava classificação sem folha: vai para pendências', () => {
    const p = planejar({ dados: dadosBase(), ligacao: ligacaoBase(), contas })
    expect(p.entries.map((e) => e.description)).toEqual(['desc 4', 'desc 5', 'desc 6'])
    expect(p.pendencias).toContainEqual({ aba: '2026', linha: 7, motivo: 'Classificação sem folha', texto: 'Xyzzy' })
  })

  it('entrada de pró-labore vai para Empréstimo do sócio, com o sócio', () => {
    const p = planejar({ dados: dadosBase(), ligacao: ligacaoBase(), contas })
    const e = p.entries.find((x) => x.description === 'desc 6')!
    expect(e).toMatchObject({ kind: 'entrada', amount_cents: 300000, account_id: idFolha('Empréstimo do sócio'), socio: 'Ana' })
  })

  it('forma de pagamento pela letra; letra desconhecida fica sem forma', () => {
    const p = planejar({ dados: dadosBase(), ligacao: ligacaoBase(), contas })
    expect(p.entries[0]).toMatchObject({ payment_method: 'pix', competence_on: '2026-06-10', paid_on: '2026-06-12', amount_cents: 5050 })
    expect(p.entries[1].payment_method).toBeNull()
  })

  it('todas as vendas vêm do mapa, somadas por dia', () => {
    const p = planejar({ dados: dadosBase(), ligacao: ligacaoBase(), contas })
    expect(p.vendas).toEqual([{ day: '2026-06-01', amount_cents: 80000 }, { day: '2026-06-02', amount_cents: 20000 }])
    expect(p.meses).toEqual([{ month: '2026-06-01', orders: 120, ticket_salao_cents: 6500 }])
  })

  it('pedidos e ticket do mapa vão para fin_months, mesmo só um dos dois', () => {
    const dados: DadosPlanilha = {
      ...dadosVazios(),
      mapa: [
        { month: '2026-06-01', dias: [], pedidos: 120, ticket: null },
        { month: '2026-07-01', dias: [], pedidos: null, ticket: 6500 },
        { month: '2026-08-01', dias: [], pedidos: null, ticket: null },
      ],
    }
    const p = planejar({ dados, ligacao: ligacaoDe(dados), contas })
    expect(p.meses).toEqual([
      { month: '2026-06-01', orders: 120, ticket_salao_cents: null },
      { month: '2026-07-01', orders: null, ticket_salao_cents: 6500 },
    ])
  })

  it('folha de sócio sem sócio determinado vira pendência (não adivinha o único sócio)', () => {
    const dados: DadosPlanilha = { ...dadosVazios(), livro: [linha(4, 'Retirada', { saida: 900 })] }
    const l = ligacaoDe(dados, (x) => mapeia(x, 'Retirada', 'Pró-labore'), { ...abas, consumos: [{ aba: 'Consumo Ana', socio: 'Ana' }] })
    expect(l.socios).toEqual(['Ana'])
    const p = planejar({ dados, ligacao: l, contas })
    expect(p.entries).toEqual([])
    expect(p.pendencias).toEqual([{ aba: '2026', linha: 4, motivo: 'Sócio não definido', texto: 'Retirada' }])
  })

  it('linha do livro mapeada para folha de Vendas não é gravada (vendas vêm do mapa)', () => {
    const dados: DadosPlanilha = { ...dadosVazios(), livro: [linha(4, 'Venda avulsa', { saida: 0, entrada: 500 })] }
    const l = ligacaoDe(dados, (x) => mapeia(x, 'Venda avulsa', 'Vendas em dinheiro'))
    const p = planejar({ dados, ligacao: l, contas })
    expect(p.entries).toEqual([])
    expect(p.pendencias).toEqual([{ aba: '2026', linha: 4, motivo: 'Venda no livro mapeada para Vendas', texto: 'Venda avulsa' }])
  })

  it('mês resumido grava uma linha por folha do DRE no último dia, sem repetir as vendas', () => {
    const dados: DadosPlanilha = {
      ...dadosVazios(),
      dre: [{
        month: '2026-02-01',
        linhas: [
          { rotulo: 'Aluguel', linha: 9, cents: 200000 },
          { rotulo: 'Luz', linha: 10, cents: 31000 },
          { rotulo: 'Vendas em dinheiro', linha: 3, cents: 900000 },
          { rotulo: 'Misteriosa', linha: 11, cents: 5 },
        ],
      }],
      mapa: [{ month: '2026-02-01', dias: [{ day: '2026-02-03', cents: 900000 }], pedidos: null, ticket: null }],
    }
    const l = ligacaoDe(dados)
    expect(l.mesesResumidos).toEqual(['2026-02-01'])
    const p = planejar({ dados, ligacao: l, contas })
    expect(p.entries).toHaveLength(2)
    expect(p.entries[0]).toMatchObject({
      kind: 'saida', amount_cents: 200000, description: 'Total do mês (planilha)', account_id: idFolha('Aluguel'),
      competence_on: '2026-02-28', paid_on: '2026-02-28', payment_method: null,
    })
    expect(p.pendencias).toEqual([{ aba: 'DRE', linha: 11, motivo: 'Linha do DRE sem folha', texto: 'Misteriosa' }])
    expect(p.vendas).toEqual([{ day: '2026-02-03', amount_cents: 900000 }])
  })

  it('mês marcado como resumido usa só o DRE: as linhas do livro naquele mês não são somadas de novo', () => {
    const dados: DadosPlanilha = {
      ...dadosVazios(),
      livro: [linha(4, 'Insumos', { data: '2026-06-10' }), linha(5, 'Insumos', { data: '2026-07-03', pagoEm: '2026-07-03' })],
      dre: [
        { month: '2026-06-01', linhas: [{ rotulo: 'Aluguel', linha: 9, cents: 200000 }] },
        { month: '2026-07-01', linhas: [{ rotulo: 'Aluguel', linha: 9, cents: 200000 }] },
      ],
    }
    const l = ligacaoDe(dados, (x) => {
      mapeia(x, 'Insumos', 'Insumos')
      x.mesesResumidos = ['2026-06-01']
    })
    const p = planejar({ dados, ligacao: l, contas })
    expect(p.entries.map((e) => [e.competence_on, e.account_id])).toEqual([
      ['2026-07-03', idFolha('Insumos')],
      ['2026-06-30', idFolha('Aluguel')],
    ])
    expect(p.livroNoResumo).toBe(1)
  })

  it('datas depois de hoje: livro vira conta a pagar; venda e consumo do futuro não entram', () => {
    const dados: DadosPlanilha = {
      ...dadosVazios(),
      livro: [
        linha(4, 'Insumos', { data: '2026-12-09', pagoEm: '2026-12-09' }),
        linha(5, 'Insumos', { data: '2026-12-01', pagoEm: '2026-12-17', descricao: 'Pagamento boleto' }),
        linha(6, 'Insumos', { data: '2026-12-24', pagoEm: null }),
      ],
      mapa: [{ month: '2026-12-01', dias: [
        { day: '2026-12-06', cents: 186482 }, { day: '2026-12-07', cents: 100 }, { day: '2026-12-11', cents: 100 }, { day: '2026-12-12', cents: 50000 },
      ], pedidos: null, ticket: null }],
      consumos: [{ aba: 'Consumo Ana', itens: [{ linha: 3, day: '2026-12-05', cents: 1000, obs: null }, { linha: 4, day: '2026-12-24', cents: 2000, obs: 'Natal' }] }],
    }
    const l = ligacaoDe(dados, (x) => {
      mapeia(x, 'Insumos', 'Insumos')
      x.abas.consumos = [{ aba: 'Consumo Ana', socio: 'Ana' }]
    }, { ...abas, consumos: [{ aba: 'Consumo Ana', socio: 'Ana' }] })
    const p = planejar({ dados, ligacao: l, contas, hoje: '2026-12-10' })
    const livro = p.entries.filter((e) => e.account_id === idFolha('Insumos'))
    expect(livro.map((e) => [e.competence_on, e.paid_on, e.due_on ?? null])).toEqual([
      ['2026-12-09', '2026-12-09', null],
      ['2026-12-01', null, '2026-12-17'],
      ['2026-12-24', null, '2026-12-24'],
    ])
    expect(p.entries.filter((e) => e.socio === 'Ana').map((e) => e.competence_on)).toEqual(['2026-12-05'])
    expect(p.vendas).toEqual([{ day: '2026-12-06', amount_cents: 186482 }])
    expect(p.pendencias.map((x) => [x.motivo, x.texto])).toEqual(expect.arrayContaining([
      ['Consumo com data futura', '2026-12-24'],
      ['Venda de R$ 1,00 ou menos (marcador)', '2026-12-07'],
      ['Venda em dia futuro', '2026-12-11'],
      ['Venda em dia futuro', '2026-12-12'],
    ]))
  })

  it('sócio pela descrição da linha quando a classificação não diz quem é', () => {
    const dados: DadosPlanilha = {
      ...dadosVazios(),
      livro: [
        linha(4, 'Pró-labore', { descricao: 'Pagamento pró-labore Ana' }),
        linha(5, 'Pró-labore', { descricao: 'Adiantamento compras' }),
      ],
    }
    const l = ligacaoDe(dados, (x) => {
      mapeia(x, 'Pró-labore', 'Pró-labore')
      x.socios = ['Ana', 'Bia']
    })
    const p = planejar({ dados, ligacao: l, contas, hoje: '2026-12-10' })
    expect(p.entries.map((e) => [e.description, e.socio])).toEqual([['Pagamento pró-labore Ana', 'Ana']])
    expect(p.pendencias).toEqual([{ aba: '2026', linha: 5, motivo: 'Sócio não definido', texto: 'Pró-labore' }])
  })

  it('com "até", nada depois dessa data entra (o mês seguinte já está no Hub)', () => {
    const dados: DadosPlanilha = {
      ...dadosVazios(),
      livro: [linha(4, 'Insumos', { data: '2026-11-30', pagoEm: '2026-11-30' }), linha(5, 'Insumos', { data: '2026-12-02', pagoEm: '2026-12-02' })],
      mapa: [
        { month: '2026-11-01', dias: [{ day: '2026-11-30', cents: 5000 }], pedidos: 10, ticket: null },
        { month: '2026-12-01', dias: [{ day: '2026-12-01', cents: 7000 }], pedidos: 20, ticket: null },
      ],
      dre: [{ month: '2026-12-01', linhas: [{ rotulo: 'Aluguel', linha: 9, cents: 200000 }] }],
      consumos: [{ aba: 'Consumo Ana', itens: [{ linha: 3, day: '2026-12-05', cents: 1000, obs: null }] }],
    }
    const l = ligacaoDe(dados, (x) => {
      mapeia(x, 'Insumos', 'Insumos')
      x.mesesResumidos = ['2026-12-01']
      x.abas.consumos = [{ aba: 'Consumo Ana', socio: 'Ana' }]
    }, { ...abas, consumos: [{ aba: 'Consumo Ana', socio: 'Ana' }] })
    const p = planejar({ dados, ligacao: l, contas, hoje: '2026-12-10', ate: '2026-11-30' })
    expect(p.entries.map((e) => e.competence_on)).toEqual(['2026-11-30'])
    expect(p.vendas).toEqual([{ day: '2026-11-30', amount_cents: 5000 }])
    expect(p.meses.map((m) => m.month)).toEqual(['2026-11-01'])
    expect(p.mesesAlvo).toEqual(['2026-11-01'])
    expect(p.depoisDoLimite).toBe(4)
  })

  it('pendências do consumo levam a linha da planilha', () => {
    const dados: DadosPlanilha = {
      ...dadosVazios(),
      consumos: [
        { aba: 'Consumo Ana', itens: [{ day: '2026-06-15', cents: 0, obs: null, linha: 8 }] },
        { aba: 'Consumo X', itens: [{ day: '2026-06-16', cents: 100, obs: null, linha: 12 }] },
      ],
    }
    const l = ligacaoDe(dados, () => {}, { ...abas, consumos: [{ aba: 'Consumo Ana', socio: 'Ana' }, { aba: 'Consumo X', socio: '' }] })
    const p = planejar({ dados, ligacao: l, contas })
    expect(p.pendencias).toEqual([
      { aba: 'Consumo Ana', linha: 8, motivo: 'Valor zero ou negativo', texto: '2026-06-15' },
      { aba: 'Consumo X', linha: 12, motivo: 'Sócio não definido', texto: '2026-06-16' },
    ])
    const semFolha = planejar({ dados, ligacao: l, contas: contas.filter((c) => c.partnerKind !== 'consumo_socio' || c.level === 'conta') })
    expect(semFolha.pendencias[0]).toEqual({ aba: 'Consumo Ana', linha: 8, motivo: 'Plano sem folha de consumo dos sócios' })
  })

  it('consumo vira Consumo dos sócios com o sócio da aba; custo fixo vira recorrência no mês seguinte', () => {
    const dados: DadosPlanilha = {
      ...dadosBase(),
      consumos: [{ aba: 'Consumo Ana', itens: [{ day: '2026-06-15', cents: 4500, obs: 'jantar', linha: 5 }] }],
      custoFixo: [{ descricao: 'Aluguel do salão', cents: 350000 }],
    }
    const l = ligacaoDe(dados, (x) => {
      mapeia(x, 'Insumos', 'Insumos')
      x.custoFixo[0].folha = 'Aluguel'
    }, { ...abas, consumos: [{ aba: 'Consumo Ana', socio: 'Ana' }] })
    const p = planejar({ dados, ligacao: l, contas })
    expect(p.entries.find((e) => e.description === 'jantar')).toMatchObject({
      kind: 'saida', account_id: idFolha('Consumo dos sócios'), socio: 'Ana', competence_on: '2026-06-15', paid_on: '2026-06-15',
    })
    expect(p.recorrentes).toEqual([{ description: 'Aluguel do salão', account_id: idFolha('Aluguel'), amount_cents: 350000, due_day: 10, starts_on: '2026-07-01' }])
  })

  it('totaisHub soma por folha e mês, com o sinal do fin_month_totals', () => {
    const p = planejar({ dados: dadosBase(), ligacao: ligacaoBase(), contas })
    const { porFolha, dre } = totaisHub(p, contas)
    expect(porFolha.get('2026-06-01')!.get('Insumos')).toBe(6050)
    expect(porFolha.get('2026-06-01')!.get('Empréstimo do sócio')).toBe(-300000)
    expect(dre.get('2026-06-01')!.receitaBruta).toBe(100000)
  })
})

function baseDb(extra: Record<string, Record<string, unknown>[]> = {}) {
  return new FakeDb({ fin_months: [], fin_partners: [], fin_recurring: [], menu_items: [], fin_aliases: [], fin_imports: [], ...extra })
}

describe('gravar', () => {
  it('grava entradas com sócio, vendas, meses e a importação', async () => {
    const db = baseDb()
    const p = planejar({ dados: dadosBase(), ligacao: ligacaoBase(), contas })
    const r = await gravar(db.asClient(), R, p, { nomeArquivo: 'x.xlsx' })
    const ana = db.tables.fin_partners.find((x) => x.name === 'Ana')!
    expect(ana).toMatchObject({ restaurant_id: R })
    const emp = db.tables.fin_entries.find((e) => e.description === 'desc 6')!
    expect(emp).toMatchObject({
      restaurant_id: R, partner_id: ana.id, origin: 'importacao', status: 'confirmado', import_id: r.importId,
      account_id: idFolha('Empréstimo do sócio'),
    })
    expect(db.tables.fin_entries.find((e) => e.description === 'desc 4')!.partner_id).toBeNull()
    expect(db.tables.fin_sales_daily).toHaveLength(2)
    expect(db.tables.fin_sales_daily[0]).toMatchObject({ payment_method: 'nao_informado', channel: 'nao_informado', import_id: r.importId })
    expect(db.tables.fin_months[0]).toMatchObject({ restaurant_id: R, month: '2026-06-01', orders: 120, ticket_salao_cents: 6500 })
    expect(db.tables.fin_imports[0]).toMatchObject({ kind: 'historico', file_name: 'x.xlsx', rows_written: 5, rows_pending: p.pendencias.length })
  })

  it('segunda execução apaga só o que veio de importação e regrava', async () => {
    const db = baseDb()
    const p = planejar({ dados: dadosBase(), ligacao: ligacaoBase(), contas })
    await gravar(db.asClient(), R, p, { nomeArquivo: 'x.xlsx' })
    const manual = { restaurant_id: R, origin: 'manual', description: 'à mão', competence_on: '2026-06-20' }
    const rec = { restaurant_id: R, origin: 'recorrencia', description: 'fixa', competence_on: '2026-06-10' }
    const outro = { restaurant_id: 'rest-2', origin: 'importacao', import_id: 'outro', description: 'outro', competence_on: '2026-06-10' }
    db.tables.fin_entries.push(manual, rec, outro)
    const r2 = await gravar(db.asClient(), R, p, { nomeArquivo: 'x.xlsx' })
    const descs = db.tables.fin_entries.map((e) => e.description).sort()
    expect(descs).toEqual(['desc 4', 'desc 5', 'desc 6', 'fixa', 'outro', 'à mão'])
    expect(db.tables.fin_entries.filter((e) => e.import_id === r2.importId)).toHaveLength(3)
    expect(db.tables.fin_sales_daily).toHaveLength(2)
    expect(db.tables.fin_partners.filter((x) => x.name === 'Ana')).toHaveLength(1)
    const apagou = db.log.filter((c) => c.op === 'delete' && c.table === 'fin_entries')
    expect(apagou).toHaveLength(1)
    expect(apagou[0].n).toBe(3)
  })

  it('mês fechado: avisa antes de apagar ou gravar qualquer coisa', async () => {
    const db = baseDb({ fin_months: [{ restaurant_id: R, month: '2026-06-01', closed_at: '2026-07-05T00:00:00Z' }] })
    const p = planejar({ dados: dadosBase(), ligacao: ligacaoBase(), contas })
    const erro = await gravar(db.asClient(), R, p, { nomeArquivo: 'x.xlsx' }).catch((e) => e)
    expect(erro).toBeInstanceOf(ErroMesFechado)
    expect((erro as ErroMesFechado).meses).toEqual(['2026-06-01'])
    expect((erro as Error).message).toMatch(/Mês fechado.*2026-06/)
    expect(db.log.filter((c) => c.op !== 'select')).toEqual([])
  })

  it('FIN01 no meio da gravação vira mensagem clara com o que já foi escrito', async () => {
    const db = baseDb()
    db.closedMonths.add('2026-06-01')
    const p = planejar({ dados: dadosBase(), ligacao: ligacaoBase(), contas })
    const erro = await gravar(db.asClient(), R, p, { nomeArquivo: 'x.xlsx' }).catch((e) => e)
    expect(erro).toBeInstanceOf(ErroMesFechado)
    expect((erro as Error).message).toMatch(/Mês fechado/)
  })

  it('lote que falha para tudo e diz o que foi escrito e que dá para rodar de novo', async () => {
    const db = baseDb()
    db.failInsert = { table: 'fin_entries', nth: 2, error: { message: 'boom' } }
    const dados: DadosPlanilha = { ...dadosBase(), livro: [1, 2, 3, 4, 5].map((n) => linha(n, 'Insumos')) }
    const p = planejar({ dados, ligacao: ligacaoDe(dados, (l) => mapeia(l, 'Insumos', 'Insumos')), contas })
    const erro = await gravar(db.asClient(), R, p, { nomeArquivo: 'x.xlsx', loteTam: 2 }).catch((e) => e)
    expect(erro).toBeInstanceOf(ErroGravacao)
    expect((erro as ErroGravacao).escritos.fin_entries).toBe(2)
    expect((erro as Error).message).toMatch(/boom/)
    expect((erro as Error).message).toMatch(/rodar de novo/)
    expect(db.tables.fin_entries).toHaveLength(2)
  })

  it('aprende apelidos só quando a folha escolhida difere da sugestão', async () => {
    const dados: DadosPlanilha = { ...dadosBase(), livro: [linha(4, 'Insumos'), linha(5, 'Alugel')] }
    const l = ligacaoDe(dados, (x) => {
      mapeia(x, 'Insumos', 'Insumos')
      mapeia(x, 'Alugel', 'Aluguel')
    })
    const db = baseDb()
    const p = planejar({ dados, ligacao: l, contas })
    await gravar(db.asClient(), R, p, { nomeArquivo: 'x.xlsx' })
    expect(db.tables.fin_aliases).toEqual([expect.objectContaining({ restaurant_id: R, text_norm: 'alugel', account_id: idFolha('Aluguel') })])
  })

  it('recorrências e cardápio: não duplicam na segunda execução', async () => {
    const dados: DadosPlanilha = {
      ...dadosBase(),
      custoFixo: [{ descricao: 'Aluguel do salão', cents: 350000 }],
      cardapio: [
        { linha: 3, nome: 'Nhoque', letraA: 'N', letraB: 'F', quantidade: 10, valorTotal: 50000, preco: 5500, custo: 1800 },
        { linha: 4, nome: 'Sem categoria', letraA: 'Q', letraB: 'Q', quantidade: 1, valorTotal: 100, preco: 100, custo: null },
      ],
      periodoCardapio: { inicio: '2025-07-01', fim: '2026-07-01' },
    }
    const l = ligacaoDe(dados, (x) => {
      mapeia(x, 'Insumos', 'Insumos')
      x.custoFixo[0].folha = 'Aluguel'
      x.letrasCardapio.N.F = 'Massas'
    }, { ...abas, periodoCardapio: { inicio: '2025-07-01', fim: '2026-07-01' } })
    const db = baseDb()
    const p = planejar({ dados, ligacao: l, contas })
    await gravar(db.asClient(), R, p, { nomeArquivo: 'x.xlsx' })
    await gravar(db.asClient(), R, p, { nomeArquivo: 'x.xlsx' })
    expect(db.tables.fin_recurring).toHaveLength(1)
    expect(db.tables.fin_recurring[0]).toMatchObject({ due_day: 10, starts_on: '2026-07-01', amount_cents: 350000, active: true })
    expect(db.tables.menu_items.map((i) => [i.name, i.category])).toEqual([['Nhoque', 'Massas'], ['Sem categoria', 'Sem categoria']])
    expect(db.tables.menu_item_prices[0]).toMatchObject({ since: '2025-07-01', price_cents: 5500, cost_cents: 1800 })
    expect(db.tables.menu_sales).toHaveLength(2)
    expect(db.tables.menu_sales[0]).toMatchObject({ period_start: '2025-07-01', period_end: '2026-07-01', quantity: 10, amount_cents: 50000 })
  })
})

describe('gravar: dados já preenchidos e falhas', () => {
  it('fin_months não apaga o ticket digitado à mão quando o mapa só tem pedidos', async () => {
    const db = baseDb({ fin_months: [{ restaurant_id: R, month: '2026-06-01', ticket_salao_cents: 9900, staff_count: 7 }] })
    const dados: DadosPlanilha = { ...dadosVazios(), mapa: [{ month: '2026-06-01', dias: [], pedidos: 120, ticket: null }] }
    const p = planejar({ dados, ligacao: ligacaoDe(dados), contas })
    await gravar(db.asClient(), R, p, { nomeArquivo: 'x.xlsx' })
    expect(db.tables.fin_months).toHaveLength(1)
    expect(db.tables.fin_months[0]).toMatchObject({ orders: 120, ticket_salao_cents: 9900, staff_count: 7 })
  })

  it('falha na limpeza diz o que já foi apagado', async () => {
    const db = baseDb()
    const p = planejar({ dados: dadosBase(), ligacao: ligacaoBase(), contas })
    await gravar(db.asClient(), R, p, { nomeArquivo: 'x.xlsx' })
    db.failDelete = { table: 'fin_entries', error: { message: 'boom' } }
    const erro = await gravar(db.asClient(), R, p, { nomeArquivo: 'x.xlsx' }).catch((e) => e)
    expect(erro).toBeInstanceOf(ErroGravacao)
    expect((erro as Error).message).toMatch(/Já apagado.*fin_sales_daily: 2/)
    expect((erro as Error).message).toMatch(/boom/)
  })

  it('dia do mapa que já tem vendas digitadas no Hub não é importado e vira pendência', async () => {
    const digitada = { restaurant_id: R, day: '2026-06-02', payment_method: 'pix', channel: 'salao', amount_cents: 1234, import_id: null }
    const outroRest = { restaurant_id: 'rest-2', day: '2026-06-01', payment_method: 'pix', channel: 'salao', amount_cents: 1, import_id: null }
    const db = baseDb({ fin_sales_daily: [digitada, outroRest] })
    const p = planejar({ dados: dadosBase(), ligacao: ligacaoBase(), contas })
    const r = await gravar(db.asClient(), R, p, { nomeArquivo: 'x.xlsx' })
    const doR = db.tables.fin_sales_daily.filter((v) => v.restaurant_id === R)
    expect(doR.map((v) => [v.day, v.payment_method]).sort()).toEqual([['2026-06-01', 'nao_informado'], ['2026-06-02', 'pix']])
    expect(r.pendencias).toEqual([{ aba: 'Mapa', linha: 0, motivo: 'Dia já tem vendas digitadas', texto: '2026-06-02' }])
    // Na segunda execução, o dia importado antes não conta como digitado.
    const r2 = await gravar(db.asClient(), R, p, { nomeArquivo: 'x.xlsx' })
    expect(r2.pendencias).toHaveLength(1)
    expect(db.tables.fin_sales_daily.filter((v) => v.restaurant_id === R)).toHaveLength(2)
  })
})
