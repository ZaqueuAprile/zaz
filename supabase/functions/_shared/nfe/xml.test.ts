import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { centavos, lerDocumento } from './xml.ts'

const fx = (nome: string) => readFileSync(new URL(`./fixtures/${nome}`, import.meta.url), 'utf8')

describe('centavos', () => {
  it('converte texto sem passar por float', () => {
    expect(centavos('1234.56')).toBe(123456)
    expect(centavos('0.07')).toBe(7)
    expect(centavos('10')).toBe(1000)
    expect(centavos('1234.5')).toBe(123450)
    expect(centavos('10.5')).toBe(1050)
    expect(centavos('0.01')).toBe(1)
    expect(centavos('19.99')).toBe(1999)
    expect(centavos('0.29')).toBe(29) // 0.29 * 100 em float dá 28.999...
  })
  it('arredonda para cima na metade (casas além de duas)', () => {
    expect(centavos('33.3333333333')).toBe(3333)
    expect(centavos('0.125')).toBe(13)
    expect(centavos('0.124999')).toBe(12)
    expect(centavos('9.9950000000')).toBe(1000)
    expect(centavos('150.0000000000')).toBe(15000)
  })
  it('lança com entrada malformada', () => {
    for (const ruim of ['', 'abc', '1,50', '-1.00', '1.2.3', ' 1.00']) {
      expect(() => centavos(ruim)).toThrow()
    }
  })
})

describe('lerDocumento', () => {
  it('lê nfeProc com duplicatas, emitente, itens e pagamentos', () => {
    const d = lerDocumento(fx('com-duplicatas.xml'))
    expect(d.tipo).toBe('nfe')
    if (d.tipo !== 'nfe') return
    const n = d.nota
    expect(n.chave).toBe('35261211222333000181550010000012341000012345')
    expect(n.numero).toBe('1234')
    expect(n.serie).toBe('1')
    expect(n.emitidaEm).toBe('2026-11-20')
    expect(n.emitenteCnpj).toBe('11222333000181')
    expect(n.emitenteNome).toBe('Distribuidora Teste')
    expect(n.destCnpj).toBe('12345678000199')
    expect(n.valorCents).toBe(35000)
    expect(n.duplicatas).toEqual([
      { n: '001', vencimento: '2026-12-20', valorCents: 12000 },
      { n: '002', vencimento: '2027-01-20', valorCents: 11500 },
      { n: '003', vencimento: '2027-02-20', valorCents: 11000 },
    ])
    expect(n.pagamentos).toEqual(['15'])
    expect(n.itens).toHaveLength(2)
    expect(n.itens[0]).toEqual({
      n: 1, codigo: 'A1', descricao: 'Farinha de trigo 25kg', ncm: '11010010', cfop: '5102',
      unidade: 'SC', quantidade: '2.0000', valorUnitCents: 15000, valorCents: 30000,
    })
    expect(n.itens[1].quantidade).toBe('1.5000')
    expect(n.itens[1].valorUnitCents).toBe(3333)
  })

  it('nItem repetido é renumerado (1..n) para não quebrar a unicidade dos itens', () => {
    const d = lerDocumento(fx('com-duplicatas.xml').replace('<det nItem="2">', '<det nItem="1">'))
    expect(d.tipo).toBe('nfe')
    if (d.tipo !== 'nfe') return
    expect(d.nota.itens.map((i) => [i.n, i.codigo])).toEqual([[1, 'A1'], [2, 'B2']])
  })

  it('normaliza elemento único (det, detPag) para lista e usa razão social sem fantasia', () => {
    const d = lerDocumento(fx('pix-avista.xml'))
    expect(d.tipo).toBe('nfe')
    if (d.tipo !== 'nfe') return
    expect(d.nota.itens).toHaveLength(1)
    expect(d.nota.pagamentos).toEqual(['17'])
    expect(d.nota.duplicatas).toEqual([])
    expect(d.nota.emitenteNome).toBe('Distribuidora Teste LTDA')
  })

  it('lê NFe sem nfeProc, com dEmi e destinatário CPF', () => {
    const d = lerDocumento(fx('nfe-sem-proc.xml'))
    expect(d.tipo).toBe('nfe')
    if (d.tipo !== 'nfe') return
    expect(d.nota.chave).toBe('35261211222333000181550010000012381000012383')
    expect(d.nota.emitidaEm).toBe('2026-11-24')
    expect(d.nota.destCnpj).toBeNull()
    expect(d.nota.pagamentos).toEqual([])
  })

  it('emitente com CPF (produtor rural)', () => {
    const xml = fx('pix-avista.xml').replace('<CNPJ>11222333000181</CNPJ><xNome>Distribuidora', '<CPF>12345678909</CPF><xNome>Distribuidora')
    const d = lerDocumento(xml)
    expect(d.tipo === 'nfe' && d.nota.emitenteCnpj).toBe('12345678909')
  })

  it('lê com prefixo de namespace', () => {
    const xml = fx('pix-avista.xml').replace(/<(\/?)([A-Za-z])/g, '<$1ns2:$2').replace('<ns2:?xml', '<?xml')
      .replace('xmlns=', 'xmlns:ns2=')
    const d = lerDocumento(xml)
    expect(d.tipo).toBe('nfe')
  })

  it('lê o resumo', () => {
    expect(lerDocumento(fx('resumo.xml'))).toEqual({
      tipo: 'resumo',
      chave: '35261211222333000181550010000012391000012390',
      emitenteCnpj: '11222333000181',
      emitenteNome: 'Distribuidora Teste LTDA',
      emitidaEm: '2026-11-25',
      valorCents: 123456,
    })
  })

  it('lê o evento de cancelamento (procEventoNFe)', () => {
    expect(lerDocumento(fx('cancelamento.xml'))).toEqual({
      tipo: 'cancelamento',
      chave: '35261211222333000181550010000012341000012345',
      em: '2026-11-26',
    })
  })

  it('lê o resumo de evento de cancelamento e ignora outros eventos', () => {
    const res = (tp: string) => `<resEvento xmlns="http://www.portalfiscal.inf.br/nfe"><chNFe>35261211222333000181550010000012341000012345</chNFe><tpEvento>${tp}</tpEvento><dhEvento>2026-11-27T01:00:00-03:00</dhEvento></resEvento>`
    expect(lerDocumento(res('110111'))).toEqual({ tipo: 'cancelamento', chave: '35261211222333000181550010000012341000012345', em: '2026-11-27' })
    expect(lerDocumento(res('210210'))).toEqual({ tipo: 'outro' })
  })

  it('só aceita modelo 55', () => {
    expect(lerDocumento(fx('nfce.xml'))).toEqual({ tipo: 'outro' })
  })

  it('nunca lança: texto, vazio e XML estranho viram outro', () => {
    expect(lerDocumento(fx('nao-xml.txt'))).toEqual({ tipo: 'outro' })
    expect(lerDocumento('')).toEqual({ tipo: 'outro' })
    expect(lerDocumento('<a><b/></a>')).toEqual({ tipo: 'outro' })
    const semValor = fx('pix-avista.xml').replace('<vNF>300.00</vNF>', '<vNF>abc</vNF>')
    expect(lerDocumento(semValor)).toEqual({ tipo: 'outro' })
  })
})
