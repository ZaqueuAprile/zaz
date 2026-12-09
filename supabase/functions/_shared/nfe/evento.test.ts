import { createHash, createVerify } from 'node:crypto'
import { beforeAll, describe, expect, it } from 'vitest'
import forge from 'node-forge'
import { envelopeEvento, eventoCiencia, eventoRegistrado, lerRetornoEvento } from './evento.ts'

const CNPJ = '12345678000199'
const CHAVE = '29261212345678000199550010000001231000001234'
const AGORA = new Date('2026-12-09T13:05:07.891Z') // 10:05:07 em -03:00

let certPem: string
let keyPem: string

beforeAll(() => {
  const keys = forge.pki.rsa.generateKeyPair({ bits: 1024 })
  const cert = forge.pki.createCertificate()
  cert.publicKey = keys.publicKey
  cert.serialNumber = '01'
  cert.validity.notBefore = new Date('2025-01-01T00:00:00Z')
  cert.validity.notAfter = new Date('2027-06-30T00:00:00Z')
  const attrs = [{ name: 'commonName', value: `EMPRESA TESTE:${CNPJ}` }]
  cert.setSubject(attrs)
  cert.setIssuer(attrs)
  cert.sign(keys.privateKey, forge.md.sha256.create())
  certPem = forge.pki.certificateToPem(cert)
  keyPem = forge.pki.privateKeyToPem(keys.privateKey)
}, 60_000)

const pegar = (xml: string, re: RegExp) => {
  const m = re.exec(xml)
  if (!m) throw new Error(`não achou ${re}`)
  return m[0]
}

describe('eventoCiencia', () => {
  it('monta o lote com o evento 210210', () => {
    const xml = eventoCiencia({ chave: CHAVE, cnpj: CNPJ, agora: AGORA, certPem, keyPem })
    const id = `ID210210${CHAVE}01`
    expect(xml).toMatch(/^<envEvento xmlns="http:\/\/www\.portalfiscal\.inf\.br\/nfe" versao="1\.00"><idLote>\d{1,15}<\/idLote><evento xmlns="http:\/\/www\.portalfiscal\.inf\.br\/nfe" versao="1\.00">/)
    expect(xml).toContain(
      `<infEvento Id="${id}"><cOrgao>91</cOrgao><tpAmb>1</tpAmb><CNPJ>${CNPJ}</CNPJ><chNFe>${CHAVE}</chNFe>` +
        '<dhEvento>2026-12-09T10:05:07-03:00</dhEvento><tpEvento>210210</tpEvento><nSeqEvento>1</nSeqEvento>' +
        '<verEvento>1.00</verEvento><detEvento versao="1.00"><descEvento>Ciencia da Operacao</descEvento></detEvento></infEvento>' +
        '<Signature xmlns="http://www.w3.org/2000/09/xmldsig#">',
    )
    expect(xml).toContain(`<Reference URI="#${id}">`)
    expect(xml.endsWith('</Signature></evento></envEvento>')).toBe(true)
    expect(xml).not.toMatch(/>\s+</)
  })

  it('digest confere e a assinatura verifica com a chave pública', () => {
    const xml = eventoCiencia({ chave: CHAVE, cnpj: CNPJ, agora: AGORA, certPem, keyPem })

    // C14N do infEvento como subárvore: herda o namespace padrão do evento.
    const infEvento = pegar(xml, /<infEvento [\s\S]*<\/infEvento>/).replace('<infEvento ', '<infEvento xmlns="http://www.portalfiscal.inf.br/nfe" ')
    const digest = createHash('sha1').update(infEvento, 'utf8').digest('base64')
    expect(xml).toContain(`<DigestValue>${digest}</DigestValue>`)

    const signedInfo = pegar(xml, /<SignedInfo>[\s\S]*<\/SignedInfo>/).replace('<SignedInfo>', '<SignedInfo xmlns="http://www.w3.org/2000/09/xmldsig#">')
    const assinatura = pegar(xml, /<SignatureValue>[^<]+/).slice('<SignatureValue>'.length)
    const ok = createVerify('RSA-SHA1').update(signedInfo, 'utf8').verify(certPem, assinatura, 'base64')
    expect(ok).toBe(true)

    expect(signedInfo).toContain('<CanonicalizationMethod Algorithm="http://www.w3.org/TR/2001/REC-xml-c14n-20010315"></CanonicalizationMethod>')
    expect(signedInfo).toContain('<SignatureMethod Algorithm="http://www.w3.org/2000/09/xmldsig#rsa-sha1"></SignatureMethod>')
    expect(signedInfo).toContain(
      '<Transforms><Transform Algorithm="http://www.w3.org/2000/09/xmldsig#enveloped-signature"></Transform>' +
        '<Transform Algorithm="http://www.w3.org/TR/2001/REC-xml-c14n-20010315"></Transform></Transforms>',
    )
    expect(signedInfo).toContain('<DigestMethod Algorithm="http://www.w3.org/2000/09/xmldsig#sha1"></DigestMethod>')

    const corpo = certPem.replace(/-----(BEGIN|END) CERTIFICATE-----|\s/g, '')
    expect(xml).toContain(`<KeyInfo><X509Data><X509Certificate>${corpo}</X509Certificate></X509Data></KeyInfo>`)
  })

  it('recusa chave ou CNPJ inválidos', () => {
    expect(() => eventoCiencia({ chave: '123', cnpj: CNPJ, agora: AGORA, certPem, keyPem })).toThrow()
    expect(() => eventoCiencia({ chave: CHAVE, cnpj: '1', agora: AGORA, certPem, keyPem })).toThrow()
  })
})

describe('envelopeEvento', () => {
  it('embrulha o lote no SOAP 1.2 do NFeRecepcaoEvento4', () => {
    const env = envelopeEvento('<envEvento/>')
    expect(env).toContain('<soap12:Body><nfeDadosMsg xmlns="http://www.portalfiscal.inf.br/nfe/wsdl/NFeRecepcaoEvento4"><envEvento/></nfeDadosMsg></soap12:Body>')
  })
})

describe('lerRetornoEvento', () => {
  const ret = (lote: string, evento: string) =>
    '<soap:Envelope xmlns:soap="http://www.w3.org/2003/05/soap-envelope"><soap:Body>' +
    '<nfeResultMsg xmlns="http://www.portalfiscal.inf.br/nfe/wsdl/NFeRecepcaoEvento4">' +
    `<retEnvEvento xmlns="http://www.portalfiscal.inf.br/nfe" versao="1.00"><idLote>1</idLote><tpAmb>1</tpAmb><cOrgao>91</cOrgao>${lote}${evento}</retEnvEvento>` +
    '</nfeResultMsg></soap:Body></soap:Envelope>'

  it('devolve cStat e xMotivo do retEvento', () => {
    const xml = ret(
      '<cStat>128</cStat><xMotivo>Lote de Evento Processado</xMotivo>',
      '<retEvento versao="1.00"><infEvento><tpAmb>1</tpAmb><cOrgao>91</cOrgao><cStat>135</cStat>' +
        '<xMotivo>Evento registrado e vinculado a NF-e</xMotivo><chNFe>1</chNFe></infEvento></retEvento>',
    )
    expect(lerRetornoEvento(xml)).toEqual({ cStat: '135', xMotivo: 'Evento registrado e vinculado a NF-e' })
  })

  it('sem retEvento devolve o status do lote', () => {
    expect(lerRetornoEvento(ret('<cStat>215</cStat><xMotivo>Rejeicao: Falha no schema XML</xMotivo>', ''))).toEqual({
      cStat: '215', xMotivo: 'Rejeicao: Falha no schema XML',
    })
  })

  it('sem retEnvEvento lança', () => {
    expect(() => lerRetornoEvento('<x/>')).toThrow()
  })

  it('eventoRegistrado: 135, 136 e 573 (duplicado) contam como feito', () => {
    expect(['135', '136', '573'].map(eventoRegistrado)).toEqual([true, true, true])
    expect(['128', '215', '650'].map(eventoRegistrado)).toEqual([false, false, false])
  })
})
