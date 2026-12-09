import { describe, expect, it } from 'vitest'
import { conferir } from './conferir.ts'
import { contasDeTeste } from './fake-db.ts'
import type { Ligacao } from './ligacao.ts'
import type { ResultadoDre } from '../../aprile/app/src/fin/dre.ts'

const contas = contasDeTeste()
const lig = {
  dreLinhas: [
    { rotulo: 'Vendas em dinheiro', folha: 'Vendas em dinheiro', sugestao: null },
    { rotulo: 'Aluguel', folha: 'Aluguel', sugestao: null },
    { rotulo: 'Luz', folha: 'Luz', sugestao: null },
    { rotulo: 'Sem destino', folha: null, sugestao: null },
  ],
} as unknown as Ligacao
const hub = (receitaBruta: number) => ({ receitaBruta }) as ResultadoDre

describe('conferir', () => {
  it('mostra a diferença de 1 centavo e não mostra o que bate', () => {
    const r = conferir(
      new Map([['2026-06-01', hub(1000000)]]),
      [{
        month: '2026-06-01',
        linhas: [
          { rotulo: 'Vendas em dinheiro', linha: 3, cents: 1000000 },
          { rotulo: 'Aluguel', linha: 8, cents: 200000 },
          { rotulo: 'Luz', linha: 9, cents: 50001 },
          { rotulo: 'Sem destino', linha: 10, cents: 7 },
        ],
      }],
      lig,
      { contas, porFolha: new Map([['2026-06-01', new Map([['Aluguel', 200000], ['Luz', 50000]])]]) },
    )
    expect(r).toEqual([{ month: '2026-06-01', linha: 'Luz', planilha: 50001, hub: 50000, diferenca: -1 }])
  })

  it('compara a receita bruta com as linhas de vendas da planilha', () => {
    const r = conferir(
      new Map([['2026-06-01', hub(999900)]]),
      [{ month: '2026-06-01', linhas: [{ rotulo: 'Vendas em dinheiro', linha: 3, cents: 1000000 }] }],
      lig,
      { contas, porFolha: new Map() },
    )
    expect(r).toEqual([{ month: '2026-06-01', linha: 'Receita bruta', planilha: 1000000, hub: 999900, diferenca: -100 }])
  })

  it('folha que só existe no Hub (planilha sem a linha) também aparece', () => {
    const r = conferir(
      new Map([['2026-06-01', hub(100)]]),
      [{ month: '2026-06-01', linhas: [{ rotulo: 'Vendas em dinheiro', linha: 3, cents: 100 }] }],
      lig,
      { contas, porFolha: new Map([['2026-06-01', new Map([['Luz', 300]])]]) },
    )
    expect(r).toEqual([{ month: '2026-06-01', linha: 'Luz', planilha: 0, hub: 300, diferenca: 300 }])
  })
})

describe('conferir: receita bruta por forma de pagamento', () => {
  const lig2 = {
    dreLinhas: [
      { rotulo: 'Dinheiro', folha: 'vendas:dinheiro', sugestao: null },
      { rotulo: 'PIX/Transferência', folha: 'vendas:pix', sugestao: null },
      { rotulo: 'Vendas do Fiado', folha: 'vendas:fiado', sugestao: null },
      { rotulo: 'Serviço 10% (-)', folha: null, sugestao: null },
    ],
  } as unknown as Ligacao
  const planilha = [{
    month: '2026-06-01',
    linhas: [
      { rotulo: 'Dinheiro', linha: 3, cents: 10000 },
      { rotulo: 'PIX/Transferência', linha: 4, cents: 5000 },
      { rotulo: 'Vendas do Fiado', linha: 5, cents: 1000 },
      { rotulo: 'Serviço 10% (-)', linha: 6, cents: 1600 },
    ],
  }]
  const rodar = (bruta: number) => conferir(new Map([['2026-06-01', hub(bruta)]]), planilha, lig2, { contas, porFolha: new Map() })
  it('soma das linhas de forma bate com o mapa: sem diferença', () => {
    expect(rodar(16000)).toEqual([])
  })
  it('1 centavo a menos no Hub aparece', () => {
    expect(rodar(15999)).toEqual([{ month: '2026-06-01', linha: 'Receita bruta', planilha: 16000, hub: 15999, diferenca: -1 }])
  })
})
