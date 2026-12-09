import { describe, expect, it } from 'vitest'
import { criarTransporteDeno, envelopeDistNSU, lerRetornoDistribuicao, UF_IBGE, URL_DISTRIBUICAO, URL_EVENTO } from './dfe.ts'

const CNPJ = '12345678000199'

async function gzipB64(texto: string): Promise<string> {
  const stream = new Blob([new TextEncoder().encode(texto)]).stream().pipeThrough(new CompressionStream('gzip'))
  const bytes = new Uint8Array(await new Response(stream).arrayBuffer())
  let s = ''
  for (const b of bytes) s += String.fromCharCode(b)
  return btoa(s)
}

describe('envelopeDistNSU', () => {
  it('monta o SOAP 1.2 da consulta por último NSU', () => {
    const env = envelopeDistNSU({ cnpj: CNPJ, cUF: 29, ultNSU: '1234' })
    expect(env).toContain('<soap12:Envelope')
    expect(env).toContain('xmlns:soap12="http://www.w3.org/2003/05/soap-envelope"')
    expect(env).toContain('<nfeDistDFeInteresse xmlns="http://www.portalfiscal.inf.br/nfe/wsdl/NFeDistribuicaoDFe"><nfeDadosMsg>')
    expect(env).toContain(
      '<distDFeInt xmlns="http://www.portalfiscal.inf.br/nfe" versao="1.01"><tpAmb>1</tpAmb><cUFAutor>29</cUFAutor>' +
        `<CNPJ>${CNPJ}</CNPJ><distNSU><ultNSU>000000000001234</ultNSU></distNSU></distDFeInt>`,
    )
  })

  it('NSU vazio vira zero; recusa CNPJ ou NSU inválidos', () => {
    expect(envelopeDistNSU({ cnpj: CNPJ, cUF: 35, ultNSU: '' })).toContain('<ultNSU>000000000000000</ultNSU>')
    expect(() => envelopeDistNSU({ cnpj: '123', cUF: 29, ultNSU: '0' })).toThrow()
    expect(() => envelopeDistNSU({ cnpj: CNPJ, cUF: 29, ultNSU: '12a' })).toThrow()
    expect(() => envelopeDistNSU({ cnpj: CNPJ, cUF: 29, ultNSU: '1234567890123456' })).toThrow()
  })
})

describe('lerRetornoDistribuicao', () => {
  it('lê cStat, NSUs e descompacta cada docZip', async () => {
    const resumo = '<resNFe xmlns="http://www.portalfiscal.inf.br/nfe" versao="1.01"><chNFe>1</chNFe><xNome>Fornecedor Ação</xNome></resNFe>'
    const proc = '<nfeProc xmlns="http://www.portalfiscal.inf.br/nfe" versao="4.00"><NFe/></nfeProc>'
    const xml =
      '<?xml version="1.0" encoding="utf-8"?><soap:Envelope xmlns:soap="http://www.w3.org/2003/05/soap-envelope"><soap:Body>' +
      '<nfeDistDFeInteresseResponse xmlns="http://www.portalfiscal.inf.br/nfe/wsdl/NFeDistribuicaoDFe"><nfeDistDFeInteresseResult>' +
      '<retDistDFeInt xmlns="http://www.portalfiscal.inf.br/nfe" versao="1.01"><tpAmb>1</tpAmb><verAplic>1.0</verAplic>' +
      '<cStat>138</cStat><xMotivo>Documento localizado</xMotivo><dhResp>2026-12-09T10:00:00-03:00</dhResp>' +
      '<ultNSU>000000000000102</ultNSU><maxNSU>000000000000150</maxNSU><loteDistDFeInt>' +
      `<docZip NSU="000000000000101" schema="resNFe_v1.01.xsd">${await gzipB64(resumo)}</docZip>` +
      `<docZip NSU="000000000000102" schema="procNFe_v4.00.xsd">${await gzipB64(proc)}</docZip>` +
      '</loteDistDFeInt></retDistDFeInt></nfeDistDFeInteresseResult></nfeDistDFeInteresseResponse></soap:Body></soap:Envelope>'

    const r = await lerRetornoDistribuicao(xml)
    expect(r).toEqual({
      cStat: '138',
      xMotivo: 'Documento localizado',
      ultNSU: '000000000000102',
      maxNSU: '000000000000150',
      docs: [
        { nsu: '000000000000101', schema: 'resNFe_v1.01.xsd', xml: resumo },
        { nsu: '000000000000102', schema: 'procNFe_v4.00.xsd', xml: proc },
      ],
    })
  })

  it('sem lote (137) devolve docs vazio', async () => {
    const xml =
      '<soap:Envelope xmlns:soap="http://www.w3.org/2003/05/soap-envelope"><soap:Body><nfeDistDFeInteresseResponse><nfeDistDFeInteresseResult>' +
      '<retDistDFeInt versao="1.01"><cStat>137</cStat><xMotivo>Nenhum documento localizado</xMotivo>' +
      '<ultNSU>000000000000150</ultNSU><maxNSU>000000000000150</maxNSU></retDistDFeInt>' +
      '</nfeDistDFeInteresseResult></nfeDistDFeInteresseResponse></soap:Body></soap:Envelope>'
    expect(await lerRetornoDistribuicao(xml)).toEqual({
      cStat: '137', xMotivo: 'Nenhum documento localizado', ultNSU: '000000000000150', maxNSU: '000000000000150', docs: [],
    })
  })

  it('sem retDistDFeInt lança', async () => {
    await expect(lerRetornoDistribuicao('<soap:Envelope><soap:Body><Fault/></soap:Body></soap:Envelope>')).rejects.toThrow()
  })
})

describe('constantes', () => {
  it('URLs de produção do Ambiente Nacional', () => {
    expect(URL_DISTRIBUICAO).toBe('https://www1.nfe.fazenda.gov.br/NFeDistribuicaoDFe/NFeDistribuicaoDFe.asmx')
    expect(URL_EVENTO).toBe('https://www.nfe.fazenda.gov.br/NFeRecepcaoEvento4/NFeRecepcaoEvento4.asmx')
  })

  it('UF_IBGE tem as 27 UFs', () => {
    expect(Object.keys(UF_IBGE)).toHaveLength(27)
    expect(UF_IBGE.BA).toBe(29)
    expect(UF_IBGE.SP).toBe(35)
    expect(UF_IBGE.RO).toBe(11)
    expect(UF_IBGE.DF).toBe(53)
    expect(new Set(Object.values(UF_IBGE)).size).toBe(27)
  })
})

describe('criarTransporteDeno', () => {
  it('existe e fora do Deno recusa sem tocar a rede', async () => {
    const t = criarTransporteDeno({ certPem: 'x', keyPem: 'y' })
    expect(typeof t.post).toBe('function')
    await expect(t.post(URL_DISTRIBUICAO, 'acao', '<x/>')).rejects.toThrow(/Deno/)
  })
})
