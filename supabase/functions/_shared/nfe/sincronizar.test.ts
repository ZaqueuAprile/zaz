import { readFileSync } from 'node:fs'
import forge from 'node-forge'
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { ErroCertificado, type Certificado } from './certificado.ts'
import { ErroSoap, ErroTransporte, URL_DISTRIBUICAO, URL_EVENTO, type Transporte } from './dfe.ts'
import { MAX_LOTES, sincronizarRestaurante, sincronizarTodos } from './sincronizar.ts'
import { FakeSyncStore } from './sync-store.ts'

const fx = (nome: string) => readFileSync(new URL(`./fixtures/${nome}`, import.meta.url), 'utf8')
const RID = 'rest-1'
const CNPJ = '12345678000199'
const AGORA = new Date('2026-12-09T15:00:00Z')
const HORA = 3_600_000
const nsu = (n: number) => String(n).padStart(15, '0')

async function gzipB64(texto: string): Promise<string> {
  const stream = new Blob([new TextEncoder().encode(texto)]).stream().pipeThrough(new CompressionStream('gzip'))
  const bytes = new Uint8Array(await new Response(stream).arrayBuffer())
  let s = ''
  for (const b of bytes) s += String.fromCharCode(b)
  return btoa(s)
}

async function dist(cStat: string, ult: number, max: number, docs: { nsu: number; schema: string; xml: string }[] = []): Promise<string> {
  const zips = await Promise.all(docs.map(async (d) => `<docZip NSU="${nsu(d.nsu)}" schema="${d.schema}">${await gzipB64(d.xml)}</docZip>`))
  return (
    '<soap:Envelope xmlns:soap="http://www.w3.org/2003/05/soap-envelope"><soap:Body><nfeDistDFeInteresseResponse><nfeDistDFeInteresseResult>' +
    `<retDistDFeInt xmlns="http://www.portalfiscal.inf.br/nfe" versao="1.01"><cStat>${cStat}</cStat><xMotivo>x</xMotivo>` +
    `<ultNSU>${nsu(ult)}</ultNSU><maxNSU>${nsu(max)}</maxNSU>${zips.length ? `<loteDistDFeInt>${zips.join('')}</loteDistDFeInt>` : ''}` +
    '</retDistDFeInt></nfeDistDFeInteresseResult></nfeDistDFeInteresseResponse></soap:Body></soap:Envelope>'
  )
}

/** Resposta do lote: um retEvento por chave do envelope enviado, com o cStat de cada chave (padrão `cStat`). */
const retEvento = (cStat: string, porChave: Record<string, string> = {}) => (envelope: string) => {
  const chaves = [...envelope.matchAll(/<chNFe>(\d{44})<\/chNFe>/g)].map((m) => m[1])
  const evs = chaves.map((c) => `<retEvento><infEvento><cStat>${porChave[c] ?? cStat}</cStat><xMotivo>x</xMotivo><chNFe>${c}</chNFe></infEvento></retEvento>`)
  return '<soap:Envelope xmlns:soap="http://www.w3.org/2003/05/soap-envelope"><soap:Body><nfeResultMsg><retEnvEvento xmlns="http://www.portalfiscal.inf.br/nfe" versao="1.00">' +
    `<cStat>128</cStat>${evs.join('')}</retEnvEvento></nfeResultMsg></soap:Body></soap:Envelope>`
}
const RESUMO = '35261211222333000181550010000012391000012390'
/** Chave sintética de 44 dígitos (só para o resumo guardado). */
const chaveN = (n: number) => `352612112223330001815500100000${String(n).padStart(6, '0')}10000${String(n).padStart(3, '0')}`
async function resumoGuardado(chave: string, origem: 'sefaz' | 'xml' = 'sefaz', situacao: 'resumo' | 'lancada' = 'resumo') {
  await store.inserirNota({
    restaurantId: RID, chave, numero: null, serie: null, emitidaEm: '2026-12-01', emitenteCnpj: '11222333000181', emitenteNome: 'X',
    valorCents: 100, situacao, motivo: null, origem, xmlPath: null, alertaDispensado: false, canceladaEm: null,
  })
}
const chavesEnviadas = () => ciencias().map((c) => [...c.envelope.matchAll(/<chNFe>(\d{44})<\/chNFe>/g)].map((m) => m[1]))

let cert: Certificado
beforeAll(() => {
  const keys = forge.pki.rsa.generateKeyPair({ bits: 1024 })
  const c = forge.pki.createCertificate()
  c.publicKey = keys.publicKey
  c.serialNumber = '01'
  c.validity.notBefore = new Date('2025-01-01T00:00:00Z')
  c.validity.notAfter = new Date('2027-06-30T00:00:00Z')
  const attrs = [{ name: 'commonName', value: `EMPRESA TESTE:${CNPJ}` }]
  c.setSubject(attrs)
  c.setIssuer(attrs)
  c.sign(keys.privateKey, forge.md.sha256.create())
  cert = {
    cnpj: CNPJ, titular: 'EMPRESA TESTE', validoDe: '2025-01-01', validoAte: '2027-06-30',
    certPem: forge.pki.certificateToPem(c), keyPem: forge.pki.privateKeyToPem(keys.privateKey),
  }
}, 60_000)

let store: FakeSyncStore
let log: ReturnType<typeof vi.fn<(e: string, d: Record<string, unknown>) => void>>
let chamadas: { url: string; envelope: string }[]
let respostas: (string | Error | ((envelope: string) => Promise<string>))[]
let eventoResposta: Error | ((envelope: string) => string)

const transporte: Transporte = {
  async post(url, _acao, envelope) {
    chamadas.push({ url, envelope })
    if (url === URL_EVENTO) {
      if (eventoResposta instanceof Error) throw eventoResposta
      return eventoResposta(envelope)
    }
    const r = respostas.shift()
    if (r === undefined) throw new Error('sem resposta combinada')
    if (r instanceof Error) throw r
    return typeof r === 'function' ? r(envelope) : r
  },
}

const rodar = (extra: Partial<Parameters<typeof sincronizarRestaurante>[0]> = {}) =>
  sincronizarRestaurante({
    restaurantId: RID, cnpj: CNPJ, uf: 'BA', timezone: 'America/Bahia', agora: AGORA,
    deps: { store, transporte, cert, log }, ...extra,
  })
const consultas = () => chamadas.filter((c) => c.url === URL_DISTRIBUICAO)
const ciencias = () => chamadas.filter((c) => c.url === URL_EVENTO)

beforeEach(() => {
  store = new FakeSyncStore()
  store.restaurantes.set(RID, { cnpj: CNPJ })
  log = vi.fn<(e: string, d: Record<string, unknown>) => void>()
  chamadas = []
  respostas = []
  eventoResposta = retEvento('135')
})

describe('sincronizarRestaurante', () => {
  it('proxima_em no futuro: não consulta', async () => {
    await store.gravarSync(RID, { proximaEm: new Date(AGORA.getTime() + 60_000) })
    expect(await rodar()).toEqual({ novas: 0, status: 'adiada' })
    expect(chamadas).toHaveLength(0)
  })

  it('certificado vencido: não consulta e registra o erro', async () => {
    const r = await rodar({ deps: { store, transporte, cert: { ...cert, validoAte: '2026-12-08' }, log } })
    expect(r.status).toBe('certificado_vencido')
    expect(chamadas).toHaveLength(0)
    expect(store.sync.get(RID)).toMatchObject({ ultimoErro: 'Certificado vencido', proximaEm: new Date(AGORA.getTime() + HORA) })
  })

  it('vence hoje ainda consulta (dia no fuso do restaurante)', async () => {
    respostas.push(await dist('137', 0, 0))
    // 2026-12-09T02:00Z ainda é dia 08 na Bahia
    await rodar({ agora: new Date('2026-12-09T02:00:00Z'), deps: { store, transporte, cert: { ...cert, validoAte: '2026-12-08' }, log } })
    expect(consultas()).toHaveLength(1)
  })

  it('137: nada novo, volta em 1 hora e zera o erro', async () => {
    await store.gravarSync(RID, { ultimoErro: 'SEFAZ fora do ar' })
    respostas.push(await dist('137', 0, 0))
    expect(await rodar()).toEqual({ novas: 0, status: '137' })
    expect(store.sync.get(RID)).toMatchObject({
      ultimoErro: null, ultimoStatus: '137', notasUltima: 0, ultimaEm: AGORA, proximaEm: new Date(AGORA.getTime() + HORA),
    })
  })

  it('138 com 2 documentos: importa, grava o NSU e envia uma ciência por resumo', async () => {
    respostas.push(await dist('138', 2, 2, [
      { nsu: 1, schema: 'resNFe_v1.01.xsd', xml: fx('resumo.xml') },
      { nsu: 2, schema: 'procNFe_v4.00.xsd', xml: fx('pix-avista.xml') },
    ]))
    const r = await rodar()
    expect(r).toEqual({ novas: 2, status: '138' })
    expect(store.notas.map((n) => n.situacao).sort()).toEqual(['lancada', 'resumo'])
    expect(ciencias()).toHaveLength(1)
    expect(ciencias()[0].envelope).toContain('<tpEvento>210210</tpEvento>')
    expect(ciencias()[0].envelope).toContain('<chNFe>35261211222333000181550010000012391000012390</chNFe>')
    expect(store.sync.get(RID)).toMatchObject({ ultNsu: nsu(2), maxNsu: nsu(2), notasUltima: 2, proximaEm: new Date(AGORA.getTime() + HORA) })
  })

  it('segue até 5 lotes enquanto ultNSU < maxNSU e a próxima rodada continua já', async () => {
    for (let i = 1; i <= 7; i++) respostas.push(await dist('138', i * 10, 100))
    const r = await rodar()
    expect(consultas()).toHaveLength(MAX_LOTES)
    expect(r.status).toBe('138')
    expect(store.sync.get(RID)).toMatchObject({ ultNsu: nsu(50), maxNsu: nsu(100), proximaEm: AGORA, ultimoErro: null })
    // cada lote parte do NSU do anterior
    expect(consultas()[1].envelope).toContain(`<ultNSU>${nsu(10)}</ultNSU>`)
    expect(consultas()[4].envelope).toContain(`<ultNSU>${nsu(40)}</ultNSU>`)
  })

  it('para antes de 5 lotes quando alcança o máximo', async () => {
    respostas.push(await dist('138', 10, 20), await dist('138', 20, 20))
    await rodar()
    expect(consultas()).toHaveLength(2)
    expect(store.sync.get(RID)?.proximaEm).toEqual(new Date(AGORA.getTime() + HORA))
  })

  it('lote que não avança o NSU não entra em laço', async () => {
    for (let i = 0; i < 6; i++) respostas.push(await dist('138', 0, 100))
    await rodar()
    expect(consultas()).toHaveLength(1)
  })

  it('656: espera 1 hora com a mensagem, sem mexer no NSU', async () => {
    await store.gravarSync(RID, { ultNsu: nsu(5) })
    respostas.push(await dist('656', 9, 9))
    expect((await rodar()).status).toBe('656')
    expect(store.sync.get(RID)).toMatchObject({
      ultNsu: nsu(5), ultimoErro: 'Consultas demais, tentando de novo em 1 hora', proximaEm: new Date(AGORA.getTime() + HORA),
    })
  })

  it('outro cStat vira "SEFAZ: <código>"', async () => {
    respostas.push(await dist('108', 0, 0))
    await rodar()
    expect(store.sync.get(RID)).toMatchObject({ ultimoErro: 'SEFAZ: 108', proximaEm: new Date(AGORA.getTime() + HORA) })
  })

  it('procNFe lança; cancelamento depois marca a nota', async () => {
    respostas.push(await dist('138', 2, 2, [
      { nsu: 1, schema: 'procNFe_v4.00.xsd', xml: fx('com-duplicatas.xml') },
      { nsu: 2, schema: 'procEventoNFe_v1.00.xsd', xml: fx('cancelamento.xml') },
    ]))
    const r = await rodar()
    expect(r.novas).toBe(1)
    expect(store.notas[0].situacao).toBe('cancelada')
    expect(ciencias()).toHaveLength(0)
  })

  it('exceção de rede: "SEFAZ fora do ar", NSU parado, tenta em 1 hora', async () => {
    await store.gravarSync(RID, { ultNsu: nsu(5) })
    respostas.push(new TypeError('fetch failed'))
    expect(await rodar()).toEqual({ novas: 0, status: 'sefaz_fora' })
    expect(store.sync.get(RID)).toMatchObject({ ultNsu: nsu(5), ultimoErro: 'SEFAZ fora do ar', proximaEm: new Date(AGORA.getTime() + HORA) })
  })

  it('HTTP 503 também é "SEFAZ fora do ar"; HTTP 403 é "Certificado recusado"', async () => {
    respostas.push(new ErroTransporte(503))
    await rodar()
    expect(store.sync.get(RID)?.ultimoErro).toBe('SEFAZ fora do ar')
    await store.gravarSync(RID, { proximaEm: null })
    respostas.push(new ErroTransporte(403))
    expect((await rodar()).status).toBe('certificado_recusado')
    expect(store.sync.get(RID)?.ultimoErro).toBe('Certificado recusado')
  })

  it('falha na ciência só é registrada: a busca segue e o NSU avança', async () => {
    eventoResposta = new TypeError('fetch failed')
    respostas.push(await dist('138', 1, 1, [{ nsu: 1, schema: 'resNFe_v1.01.xsd', xml: fx('resumo.xml') }]))
    const r = await rodar()
    expect(r.novas).toBe(1)
    expect(store.sync.get(RID)).toMatchObject({ ultNsu: nsu(1), ultimoErro: null })
    expect(log).toHaveBeenCalledWith('nfe_ciencia_falhou', { restaurantId: RID, notas: 1, erro: 'TypeError' })
  })

  it('ciência rejeitada: registra cStat; definitiva ou não, não interrompe', async () => {
    eventoResposta = retEvento('650')
    respostas.push(await dist('138', 1, 1, [{ nsu: 1, schema: 'resNFe_v1.01.xsd', xml: fx('resumo.xml') }]))
    await rodar()
    expect(log).toHaveBeenCalledWith('nfe_ciencia_rejeitada', { restaurantId: RID, chave: RESUMO, cStat: '650' })
  })

  it('cron a cada 15 min: a SEFAZ só é consultada de novo depois de 1 hora', async () => {
    const em = (min: number) => new Date(AGORA.getTime() + min * 60_000)
    respostas.push(await dist('137', 0, 0))
    await rodar()
    for (const min of [15, 30, 45]) expect((await rodar({ agora: em(min) })).status).toBe('adiada')
    expect(consultas()).toHaveLength(1)
    respostas.push(await dist('137', 0, 0))
    expect((await rodar({ agora: em(60) })).status).toBe('137')
    expect(consultas()).toHaveLength(2)
  })

  it('ciência sem resposta é reenviada na próxima busca até ser registrada', async () => {
    eventoResposta = new TypeError('fetch failed')
    respostas.push(await dist('138', 1, 1, [{ nsu: 1, schema: 'resNFe_v1.01.xsd', xml: fx('resumo.xml') }]))
    await rodar()
    expect(store.ciencias.size).toBe(0)
    eventoResposta = retEvento('217') // NF-e ainda não consta: tenta de novo depois
    respostas.push(await dist('137', 1, 1))
    await rodar({ agora: new Date(AGORA.getTime() + HORA) })
    expect(store.ciencias.size).toBe(0)
    eventoResposta = retEvento('135')
    respostas.push(await dist('137', 1, 1))
    await rodar({ agora: new Date(AGORA.getTime() + 2 * HORA) })
    expect(chavesEnviadas()).toEqual([[RESUMO], [RESUMO], [RESUMO]])
    expect(store.ciencias.get(`${RID}|${RESUMO}`)).toEqual(new Date(AGORA.getTime() + 2 * HORA))
    // registrada: não vai de novo
    respostas.push(await dist('137', 1, 1))
    await rodar({ agora: new Date(AGORA.getTime() + 3 * HORA) })
    expect(ciencias()).toHaveLength(3)
  })

  it('ciência: até 20 resumos num lote só; rejeição definitiva também encerra; só resumo da sefaz', async () => {
    for (let i = 1; i <= 22; i++) await resumoGuardado(chaveN(i))
    await resumoGuardado(chaveN(90), 'xml')
    await resumoGuardado(chaveN(91), 'sefaz', 'lancada')
    eventoResposta = retEvento('135', { [chaveN(2)]: '650', [chaveN(3)]: '217' })
    respostas.push(await dist('137', 0, 0))
    await rodar()
    expect(chavesEnviadas()).toEqual([Array.from({ length: 20 }, (_, i) => chaveN(i + 1))])
    expect(store.ciencias.has(`${RID}|${chaveN(2)}`)).toBe(true)
    expect(store.ciencias.has(`${RID}|${chaveN(3)}`)).toBe(false)
    expect(store.ciencias.size).toBe(19)
    expect(log).toHaveBeenCalledWith('nfe_ciencia_rejeitada', { restaurantId: RID, chave: chaveN(2), cStat: '650' })
    expect(log).toHaveBeenCalledWith('nfe_ciencia_falhou', { restaurantId: RID, chave: chaveN(3), cStat: '217' })
    respostas.push(await dist('137', 0, 0))
    await rodar({ agora: new Date(AGORA.getTime() + HORA) })
    expect(chavesEnviadas()[1]).toEqual([chaveN(3), chaveN(21), chaveN(22)])
  })

  it('erro na busca (656, fora do ar) não manda ciência', async () => {
    await resumoGuardado(chaveN(1))
    respostas.push(await dist('656', 0, 0))
    await rodar()
    expect(ciencias()).toHaveLength(0)
  })

  it('lote de ciência rejeitado inteiro: nada marcado, cStat do lote no log', async () => {
    await resumoGuardado(chaveN(1))
    eventoResposta = () =>
      '<soap:Envelope xmlns:soap="http://www.w3.org/2003/05/soap-envelope"><soap:Body><r><retEnvEvento xmlns="http://www.portalfiscal.inf.br/nfe">' +
      '<cStat>215</cStat><xMotivo>x</xMotivo></retEnvEvento></r></soap:Body></soap:Envelope>'
    respostas.push(await dist('137', 0, 0))
    await rodar()
    expect(store.ciencias.size).toBe(0)
    expect(log).toHaveBeenCalledWith('nfe_ciencia_falhou', { restaurantId: RID, notas: 1, cStat: '215' })
  })

  it('nota com duplicata zerada pela SEFAZ: lança as outras e o NSU avança', async () => {
    const xml = fx('com-duplicatas.xml').replace('<vDup>115.00</vDup>', '<vDup>0.00</vDup>')
    respostas.push(await dist('138', 1, 1, [{ nsu: 1, schema: 'procNFe_v4.00.xsd', xml }]))
    expect((await rodar()).novas).toBe(1)
    expect(store.lancamentos).toHaveLength(2)
    expect(store.sync.get(RID)?.ultNsu).toBe(nsu(1))
  })

  it('documento que o banco recusa é registrado e pulado: os outros entram e o NSU avança', async () => {
    const orig = store.insertEntry.bind(store)
    store.insertEntry = async (e) => (e.description.startsWith('NF 1234') ? { erro: 'outro', detalhe: '23514' } : orig(e))
    respostas.push(await dist('138', 2, 2, [
      { nsu: 1, schema: 'procNFe_v4.00.xsd', xml: fx('com-duplicatas.xml') },
      { nsu: 2, schema: 'procNFe_v4.00.xsd', xml: fx('pix-avista.xml') },
    ]))
    const r = await rodar()
    expect(r.novas).toBe(1)
    expect(store.sync.get(RID)).toMatchObject({ ultNsu: nsu(2), ultimoErro: null })
    expect(log).toHaveBeenCalledWith('nfe_doc_erro', {
      restaurantId: RID, chave: '35261211222333000181550010000012341000012345', nsu: nsu(1), erro: 'ErroDocumento',
    })
  })

  it('queda do banco no meio de um documento não pula o documento: o NSU fica', async () => {
    await store.gravarSync(RID, { ultNsu: nsu(5) })
    store.insertEntry = async () => ({ erro: 'outro', detalhe: '' })
    respostas.push(await dist('138', 6, 6, [{ nsu: 6, schema: 'procNFe_v4.00.xsd', xml: fx('pix-avista.xml') }]))
    await expect(rodar()).rejects.toThrow()
    expect(store.sync.get(RID)?.ultNsu).toBe(nsu(5))
  })

  it('137 com maxNSU menor que o NSU atual não grava maxNSU para trás', async () => {
    await store.gravarSync(RID, { ultNsu: nsu(7), maxNsu: nsu(7) })
    respostas.push(await dist('137', 7, 3))
    await rodar()
    expect(store.sync.get(RID)).toMatchObject({ ultNsu: nsu(7), maxNsu: nsu(7) })
  })

  it('docZip ilegível vai para o log com o NSU e o NSU avança', async () => {
    const ruim = '<soap:Envelope xmlns:soap="http://www.w3.org/2003/05/soap-envelope"><soap:Body><r><retDistDFeInt xmlns="http://www.portalfiscal.inf.br/nfe"><cStat>138</cStat><xMotivo>x</xMotivo>' +
      `<ultNSU>${nsu(3)}</ultNSU><maxNSU>${nsu(3)}</maxNSU><loteDistDFeInt><docZip NSU="${nsu(3)}" schema="resNFe_v1.01.xsd">@@@</docZip></loteDistDFeInt></retDistDFeInt></r></soap:Body></soap:Envelope>`
    respostas.push(ruim)
    await rodar()
    expect(log).toHaveBeenCalledWith('nfe_doc_ilegivel', { restaurantId: RID, nsu: nsu(3) })
    expect(store.sync.get(RID)?.ultNsu).toBe(nsu(3))
  })

  it('o log não leva conteúdo da nota nem dados do certificado', async () => {
    respostas.push(await dist('138', 1, 1, [{ nsu: 1, schema: 'procNFe_v4.00.xsd', xml: fx('com-duplicatas.xml') }]))
    await rodar()
    const t = JSON.stringify(log.mock.calls)
    expect(t).not.toContain('Distribuidora')
    expect(t).not.toContain('PRIVATE KEY')
  })

  it('ultNSU vazio no 138 não derruba o NSU (nunca volta a zero)', async () => {
    await store.gravarSync(RID, { ultNsu: nsu(7) })
    respostas.push((await dist('138', 0, 0)).replace(/<ultNSU>\d+<\/ultNSU>/, '<ultNSU></ultNSU>'))
    await rodar()
    expect(store.sync.get(RID)?.ultNsu).toBe(nsu(7))
  })

  it('ultNSU menor que o atual no 138 não é gravado', async () => {
    await store.gravarSync(RID, { ultNsu: nsu(7) })
    respostas.push(await dist('138', 3, 9))
    await rodar()
    expect(store.sync.get(RID)?.ultNsu).toBe(nsu(7))
  })

  it('SOAP Fault sobre certificado: "Certificado recusado"', async () => {
    respostas.push(new ErroSoap('Certificado de transmissor inválido'))
    expect((await rodar()).status).toBe('certificado_recusado')
    expect(store.sync.get(RID)?.ultimoErro).toBe('Certificado recusado')
  })

  it('erro de transporte registra o status HTTP no log', async () => {
    respostas.push(new ErroTransporte(503))
    await rodar()
    expect(log).toHaveBeenCalledWith('nfe_sync_erro', { restaurantId: RID, erro: 'ErroTransporte', status: 503 })
  })

  it('consulta e Ciência usam o CNPJ do restaurante, não o do certificado (filial com A1 da matriz)', async () => {
    const filial = '12345678000270'
    respostas.push(await dist('138', 1, 1, [{ nsu: 1, schema: 'resNFe_v1.01.xsd', xml: fx('resumo.xml') }]))
    await rodar({ cnpj: filial })
    expect(consultas()[0].envelope).toContain(`<CNPJ>${filial}</CNPJ>`)
    expect(ciencias()[0].envelope).toContain(`<CNPJ>${filial}</CNPJ>`)
    expect(ciencias()[0].envelope).not.toContain(`<CNPJ>${CNPJ}</CNPJ>`)
  })
})

describe('sincronizarTodos', () => {
  const restaurante = (id: string) => ({ restaurantId: id, cnpj: CNPJ, uf: 'BA', timezone: 'America/Bahia', pfxCifrado: 'p', senhaCifrada: 's' })

  it('uma exceção não para os outros restaurantes', async () => {
    store.restaurantes_cert = [restaurante('r1'), restaurante('r2'), restaurante('r3')]
    respostas.push(await dist('137', 0, 0), await dist('137', 0, 0))
    const r = await sincronizarTodos({
      agora: AGORA, store,
      abrirCertificado: async (x) => {
        if (x.restaurantId === 'r2') throw new Error('senha: segredo')
        return cert
      },
      criarTransporte: () => transporte,
      log,
    })
    expect(r).toEqual({ restaurantes: 3, novas: 0 })
    expect(consultas()).toHaveLength(2)
    expect(store.sync.has('r1')).toBe(true)
    expect(store.sync.has('r3')).toBe(true)
    expect(log).toHaveBeenCalledWith('nfe_sync_falhou', { restaurantId: 'r2', erro: 'Error' })
    expect(JSON.stringify(log.mock.calls)).not.toContain('segredo')
  })

  it('um transporte por restaurante, fechado no fim (também quando dá erro)', async () => {
    store.restaurantes_cert = [restaurante('r1'), { ...restaurante('r2'), uf: 'XX' }]
    respostas.push(await dist('137', 0, 0))
    const fechados: number[] = []
    let n = 0
    await sincronizarTodos({
      agora: AGORA, store, abrirCertificado: async () => cert,
      criarTransporte: () => {
        const id = ++n
        return { post: transporte.post, close: () => fechados.push(id) }
      },
      log,
    })
    expect(n).toBe(2)
    expect(fechados).toEqual([1, 2])
  })

  it('soma as notas novas', async () => {
    store.restaurantes_cert = [restaurante(RID)]
    respostas.push(await dist('138', 1, 1, [{ nsu: 1, schema: 'procNFe_v4.00.xsd', xml: fx('pix-avista.xml') }]))
    const r = await sincronizarTodos({ agora: AGORA, store, abrirCertificado: async () => cert, criarTransporte: () => transporte, log })
    expect(r).toEqual({ restaurantes: 1, novas: 1 })
  })

  it('exceção inesperada grava "Erro na busca" e tenta de novo em 1 hora, sem mexer no NSU', async () => {
    store.restaurantes_cert = [{ ...restaurante('r1'), uf: 'XX' }]
    await store.gravarSync('r1', { ultNsu: nsu(4) })
    await sincronizarTodos({ agora: AGORA, store, abrirCertificado: async () => cert, criarTransporte: () => transporte, log })
    expect(store.sync.get('r1')).toMatchObject({ ultNsu: nsu(4), ultimoErro: 'Erro na busca', proximaEm: new Date(AGORA.getTime() + HORA) })
  })

  it('falha ao abrir o certificado: "Certificado recusado"', async () => {
    store.restaurantes_cert = [restaurante('r1')]
    await sincronizarTodos({
      agora: AGORA, store,
      abrirCertificado: async () => { throw new ErroCertificado('senha') },
      criarTransporte: () => transporte, log,
    })
    expect(store.sync.get('r1')).toMatchObject({ ultimoErro: 'Certificado recusado', proximaEm: new Date(AGORA.getTime() + HORA) })
  })

  it('se o próprio gravarSync falhar, o próximo restaurante continua', async () => {
    store.restaurantes_cert = [restaurante('r1'), restaurante('r2')]
    const orig = store.gravarSync.bind(store)
    store.gravarSync = async (id, c) => {
      if (id === 'r1') throw new Error('db fora')
      return orig(id, c)
    }
    respostas.push(await dist('137', 0, 0))
    const r = await sincronizarTodos({
      agora: AGORA, store,
      abrirCertificado: async (x) => { if (x.restaurantId === 'r1') throw new Error('x'); return cert },
      criarTransporte: () => transporte, log,
    })
    expect(r.restaurantes).toBe(2)
    expect(store.sync.has('r2')).toBe(true)
  })
})
