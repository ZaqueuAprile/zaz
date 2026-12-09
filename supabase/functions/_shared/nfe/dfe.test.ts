import { afterEach, describe, expect, it, vi } from 'vitest'
import { criarTransporteDeno, ErroSoap, ErroTransporte, envelopeDistNSU, lerRetornoDistribuicao, UF_IBGE, URL_DISTRIBUICAO, URL_EVENTO } from './dfe.ts'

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
      falhas: [],
    })
  })

  it('sem lote (137) devolve docs vazio', async () => {
    const xml =
      '<soap:Envelope xmlns:soap="http://www.w3.org/2003/05/soap-envelope"><soap:Body><nfeDistDFeInteresseResponse><nfeDistDFeInteresseResult>' +
      '<retDistDFeInt versao="1.01"><cStat>137</cStat><xMotivo>Nenhum documento localizado</xMotivo>' +
      '<ultNSU>000000000000150</ultNSU><maxNSU>000000000000150</maxNSU></retDistDFeInt>' +
      '</nfeDistDFeInteresseResult></nfeDistDFeInteresseResponse></soap:Body></soap:Envelope>'
    expect(await lerRetornoDistribuicao(xml)).toEqual({
      cStat: '137', xMotivo: 'Nenhum documento localizado', ultNSU: '000000000000150', maxNSU: '000000000000150', docs: [], falhas: [],
    })
  })

  it('docZip corrompido no meio não derruba o lote', async () => {
    const a = '<resNFe><chNFe>A</chNFe></resNFe>'
    const b = '<resNFe><chNFe>B</chNFe></resNFe>'
    const xml =
      '<soap:Envelope xmlns:soap="http://www.w3.org/2003/05/soap-envelope"><soap:Body><nfeDistDFeInteresseResponse><nfeDistDFeInteresseResult>' +
      '<retDistDFeInt versao="1.01"><cStat>138</cStat><xMotivo>Documento localizado</xMotivo><ultNSU>000000000000003</ultNSU><maxNSU>000000000000009</maxNSU><loteDistDFeInt>' +
      `<docZip NSU="000000000000001" schema="resNFe_v1.01.xsd">${await gzipB64(a)}</docZip>` +
      '<docZip NSU="000000000000002" schema="resNFe_v1.01.xsd">bm8gZ3ppcCBoZXJl</docZip>' +
      `<docZip NSU="000000000000003" schema="resNFe_v1.01.xsd">${await gzipB64(b)}</docZip>` +
      '</loteDistDFeInt></retDistDFeInt></nfeDistDFeInteresseResult></nfeDistDFeInteresseResponse></soap:Body></soap:Envelope>'
    const r = await lerRetornoDistribuicao(xml)
    expect(r.docs).toEqual([
      { nsu: '000000000000001', schema: 'resNFe_v1.01.xsd', xml: a },
      { nsu: '000000000000003', schema: 'resNFe_v1.01.xsd', xml: b },
    ])
    expect(r.falhas).toEqual([{ nsu: '000000000000002', schema: 'resNFe_v1.01.xsd' }])
    expect([r.cStat, r.ultNSU, r.maxNSU]).toEqual(['138', '000000000000003', '000000000000009'])
  })

  it('sem retDistDFeInt (ou fora do Body) lança', async () => {
    await expect(lerRetornoDistribuicao('<soap:Envelope><soap:Body></soap:Body></soap:Envelope>')).rejects.toThrow('sem retDistDFeInt')
    await expect(lerRetornoDistribuicao('<retDistDFeInt><cStat>138</cStat></retDistDFeInt>')).rejects.toThrow('sem retDistDFeInt')
    await expect(
      lerRetornoDistribuicao('<Envelope><Header><retDistDFeInt><cStat>138</cStat></retDistDFeInt></Header><Body><x/></Body></Envelope>'),
    ).rejects.toThrow('sem retDistDFeInt')
  })

  it('SOAP Fault (1.2 e 1.1) lança ErroSoap com o motivo', async () => {
    const f12 =
      '<soap:Envelope xmlns:soap="http://www.w3.org/2003/05/soap-envelope"><soap:Body><soap:Fault><soap:Code><soap:Value>soap:Sender</soap:Value></soap:Code>' +
      '<soap:Reason><soap:Text xml:lang="pt">Certificado nao autorizado</soap:Text></soap:Reason></soap:Fault></soap:Body></soap:Envelope>'
    await expect(lerRetornoDistribuicao(f12)).rejects.toThrow(ErroSoap)
    await expect(lerRetornoDistribuicao(f12)).rejects.toThrow('SOAP Fault: Certificado nao autorizado')
    const f11 = '<s:Envelope xmlns:s="http://schemas.xmlsoap.org/soap/envelope/"><s:Body><s:Fault><faultcode>s:Client</faultcode><faultstring>Bad request</faultstring></s:Fault></s:Body></s:Envelope>'
    await expect(lerRetornoDistribuicao(f11)).rejects.toThrow('SOAP Fault: Bad request')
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

  describe('no Deno (createHttpClient e fetch de mentira)', () => {
    const g = globalThis as Record<string, unknown>
    const fetchOrig = globalThis.fetch
    let fecha: ReturnType<typeof vi.fn>
    let cria: ReturnType<typeof vi.fn>

    const instalar = (fetch: (...a: unknown[]) => Promise<Response>) => {
      fecha = vi.fn()
      cria = vi.fn(() => ({ close: fecha }))
      g.Deno = { createHttpClient: cria }
      globalThis.fetch = vi.fn(fetch) as unknown as typeof fetch
    }
    afterEach(() => {
      delete g.Deno
      globalThis.fetch = fetchOrig
    })

    it('um cliente TLS só para todas as chamadas, fechado no close()', async () => {
      instalar(async () => new Response('<ok/>'))
      const t = criarTransporteDeno({ certPem: 'c', keyPem: 'k' })
      expect(await t.post(URL_DISTRIBUICAO, 'a', '<x/>')).toBe('<ok/>')
      await t.post(URL_EVENTO, 'b', '<y/>')
      expect(cria).toHaveBeenCalledTimes(1)
      expect(fecha).not.toHaveBeenCalled()
      t.close?.()
      expect(fecha).toHaveBeenCalledTimes(1)
      t.close?.()
      expect(fecha).toHaveBeenCalledTimes(1)
    })

    it('fetch leva um signal de tempo limite; estouro vira ErroTransporte', async () => {
      instalar(async () => { throw new DOMException('signal timed out', 'TimeoutError') })
      const t = criarTransporteDeno({ certPem: 'c', keyPem: 'k' })
      const e = await t.post(URL_DISTRIBUICAO, 'a', '<x/>').catch((x) => x)
      expect(e).toBeInstanceOf(ErroTransporte)
      expect(e.status).toBe(0)
      const init = (globalThis.fetch as unknown as ReturnType<typeof vi.fn>).mock.calls[0][1] as RequestInit
      expect(init.signal).toBeInstanceOf(AbortSignal)
      t.close?.()
    })

    it('HTTP 503 vira ErroTransporte(503); SOAP Fault com 500 volta o corpo', async () => {
      instalar(async () => new Response('fora', { status: 503 }))
      const t = criarTransporteDeno({ certPem: 'c', keyPem: 'k' })
      await expect(t.post(URL_DISTRIBUICAO, 'a', '<x/>')).rejects.toMatchObject({ name: 'ErroTransporte', status: 503 })
      globalThis.fetch = vi.fn(async () => new Response('<soap:Envelope>f</soap:Envelope>', { status: 500 })) as unknown as typeof fetch
      expect(await t.post(URL_DISTRIBUICAO, 'a', '<x/>')).toContain('Envelope')
      t.close?.()
    })
  })
})
