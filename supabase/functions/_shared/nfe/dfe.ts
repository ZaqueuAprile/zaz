// Cliente da Distribuição de DF-e (NFeDistribuicaoDFe 1.01, Ambiente Nacional) e constantes da SEFAZ.
// Fontes: Nota Técnica 2014.002 (Web Service de Distribuição de DF-e de Interesse dos Atores da NF-e, v1.01+),
// WSDL NFeDistribuicaoDFe.asmx, NT 2012.002 / Manual de Orientação do Contribuinte (eventos, NFeRecepcaoEvento4)
// e a tabela de códigos de UF do IBGE. Conferidas de memória da documentação oficial (o portal não estava
// acessível daqui); confirmar no primeiro teste real.
// O transporte (TLS com certificado de cliente) fica atrás da porta `Transporte`.
import { XMLParser } from 'fast-xml-parser'

// --- constantes ------------------------------------------------------------------------------

/** Produção, Ambiente Nacional. */
export const URL_DISTRIBUICAO = 'https://www1.nfe.fazenda.gov.br/NFeDistribuicaoDFe/NFeDistribuicaoDFe.asmx'
export const URL_EVENTO = 'https://www.nfe.fazenda.gov.br/NFeRecepcaoEvento4/NFeRecepcaoEvento4.asmx'

export const NS_NFE = 'http://www.portalfiscal.inf.br/nfe'
export const NS_WSDL_DISTRIBUICAO = 'http://www.portalfiscal.inf.br/nfe/wsdl/NFeDistribuicaoDFe'
export const NS_WSDL_EVENTO = 'http://www.portalfiscal.inf.br/nfe/wsdl/NFeRecepcaoEvento4'
export const ACAO_DISTRIBUICAO = `${NS_WSDL_DISTRIBUICAO}/nfeDistDFeInteresse`
export const ACAO_EVENTO = `${NS_WSDL_EVENTO}/nfeRecepcaoEvento`

/** 1 = produção. */
export const TP_AMB = 1
/** Órgão do Ambiente Nacional (eventos do destinatário). */
export const C_ORGAO_AN = 91

/** Sigla da UF → código IBGE (cUF / cUFAutor). */
export const UF_IBGE: Record<string, number> = {
  RO: 11, AC: 12, AM: 13, RR: 14, PA: 15, AP: 16, TO: 17,
  MA: 21, PI: 22, CE: 23, RN: 24, PB: 25, PE: 26, AL: 27, SE: 28, BA: 29,
  MG: 31, ES: 32, RJ: 33, SP: 35,
  PR: 41, SC: 42, RS: 43,
  MS: 50, MT: 51, GO: 52, DF: 53,
}

const ENVELOPE_INI =
  '<?xml version="1.0" encoding="utf-8"?>' +
  '<soap12:Envelope xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" xmlns:xsd="http://www.w3.org/2001/XMLSchema" xmlns:soap12="http://www.w3.org/2003/05/soap-envelope">' +
  '<soap12:Body>'
const ENVELOPE_FIM = '</soap12:Body></soap12:Envelope>'

/** Embrulha o conteúdo do Body num envelope SOAP 1.2. */
export const envelopeSoap = (corpo: string) => ENVELOPE_INI + corpo + ENVELOPE_FIM

// --- transporte ------------------------------------------------------------------------------

/** TLS com certificado de cliente fica no adaptador. Devolve o corpo da resposta (também em SOAP Fault). */
export interface Transporte {
  post(url: string, soapAction: string, envelope: string): Promise<string>
  /** Solta a conexão (o cliente TLS) ao fim da rodada do restaurante. */
  close?(): void
}

/** Falha de transporte: `status` HTTP, ou 0 quando não houve resposta (rede, tempo esgotado). */
export class ErroTransporte extends Error {
  constructor(public readonly status: number) {
    super(status ? `SEFAZ respondeu HTTP ${status}` : 'SEFAZ sem resposta')
    this.name = 'ErroTransporte'
  }
}

/** Tempo máximo de cada chamada à SEFAZ. */
export const TEMPO_LIMITE_MS = 30_000

interface DenoHttp {
  createHttpClient(o: { cert: string; key: string; caCerts?: string[] }): { close(): void }
}

/**
 * Transporte do Deno: `Deno.createHttpClient({ cert, key })` + `fetch(..., { client })`. Um cliente só por
 * transporte (uma rodada de um restaurante), criado na primeira chamada e fechado em `close()`.
 * `caCerts`: cadeia ICP-Brasil, se o runtime não confiar no certificado do servidor da SEFAZ.
 */
export function criarTransporteDeno(cert: { certPem: string; keyPem: string }, opcoes: { caCerts?: string[] } = {}): Transporte {
  let client: { close(): void } | null = null
  return {
    async post(url, soapAction, envelope) {
      const deno = (globalThis as { Deno?: Partial<DenoHttp> }).Deno
      if (typeof deno?.createHttpClient !== 'function') throw new Error('Transporte com certificado só roda no Deno')
      client ??= deno.createHttpClient({ cert: cert.certPem, key: cert.keyPem, ...(opcoes.caCerts ? { caCerts: opcoes.caCerts } : {}) })
      let r: Response
      let texto: string
      try {
        r = await fetch(url, {
          method: 'POST',
          headers: { 'Content-Type': `application/soap+xml; charset=utf-8; action="${soapAction}"` },
          body: envelope,
          client,
          signal: AbortSignal.timeout(TEMPO_LIMITE_MS),
        } as RequestInit)
        texto = await r.text()
      } catch {
        // Rede, TLS ou tempo esgotado: sem resposta para ler.
        throw new ErroTransporte(0)
      }
      // SOAP Fault vem com 500 e corpo XML; o resto (403 do TLS, 503) não tem o que ler.
      if (!r.ok && !(r.status === 500 && texto.includes('Envelope'))) throw new ErroTransporte(r.status)
      return texto
    },
    close() {
      client?.close()
      client = null
    },
  }
}

// --- consulta --------------------------------------------------------------------------------

const NSU_TAM = 15

function nsu15(nsu: string): string {
  if (!/^\d{0,15}$/.test(nsu)) throw new Error('NSU inválido')
  return nsu.padStart(NSU_TAM, '0')
}

/** Envelope da consulta `distNSU` (documentos depois do último NSU recebido). */
export function envelopeDistNSU(p: { cnpj: string; cUF: number; ultNSU: string }): string {
  if (!/^\d{14}$/.test(p.cnpj)) throw new Error('CNPJ inválido')
  if (!Object.values(UF_IBGE).includes(p.cUF)) throw new Error('UF inválida')
  const dist =
    `<distDFeInt xmlns="${NS_NFE}" versao="1.01"><tpAmb>${TP_AMB}</tpAmb><cUFAutor>${p.cUF}</cUFAutor>` +
    `<CNPJ>${p.cnpj}</CNPJ><distNSU><ultNSU>${nsu15(p.ultNSU)}</ultNSU></distNSU></distDFeInt>`
  return envelopeSoap(`<nfeDistDFeInteresse xmlns="${NS_WSDL_DISTRIBUICAO}"><nfeDadosMsg>${dist}</nfeDadosMsg></nfeDistDFeInteresse>`)
}

export interface RetornoDistribuicao {
  cStat: string
  xMotivo: string
  ultNSU: string
  maxNSU: string
  /** Documentos lidos, em ordem de NSU. */
  docs: { nsu: string; schema: string; xml: string }[]
  /**
   * docZip que não abriram (base64 ou gzip corrompido). Não derrubam o lote: os outros documentos
   * seguem e ultNSU/maxNSU continuam valendo. Quem chama decide o que fazer (registrar o NSU no log).
   */
  falhas: { nsu: string; schema: string }[]
}

export const parserSoap = new XMLParser({
  ignoreAttributes: false,
  attributeNamePrefix: '@_',
  removeNSPrefix: true,
  parseTagValue: false,
  parseAttributeValue: false,
  trimValues: true,
  isArray: (nome) => nome === 'docZip',
})

// deno-lint-ignore no-explicit-any
type No = any

/** SOAP Fault devolvido pela SEFAZ; a mensagem traz só o texto do motivo. */
export class ErroSoap extends Error {
  constructor(motivo: string) {
    super(`SOAP Fault: ${motivo}`.slice(0, 300))
    this.name = 'ErroSoap'
  }
}

const texto = (v: unknown): string => (v === undefined || v === null ? '' : String(v))
const textoNo = (v: No): string => {
  const x = Array.isArray(v) ? v[0] : v
  return texto(x && typeof x === 'object' ? x['#text'] : x)
}

/** Primeiro nó com este nome, em profundidade. */
function acharNo(no: No, nome: string): No | undefined {
  if (!no || typeof no !== 'object') return undefined
  if (nome in no) return no[nome]
  for (const v of Object.values(no)) {
    const achado = acharNo(v, nome)
    if (achado !== undefined) return achado
  }
  return undefined
}

/**
 * Nó `nome` dentro do Body do envelope SOAP (o invólucro *Response/*Result varia entre servidores).
 * SOAP Fault (1.2 Reason/Text ou 1.1 faultstring) vira ErroSoap; sem envelope ou sem o nó, undefined.
 */
export function noDaResposta(xml: string, nome: string): No | undefined {
  let raiz: No
  try {
    raiz = parserSoap.parse(xml)
  } catch {
    return undefined
  }
  const body = raiz?.Envelope?.Body
  if (!body || typeof body !== 'object') return undefined
  if (body.Fault !== undefined) {
    const f = body.Fault
    throw new ErroSoap(textoNo(f?.Reason?.Text) || textoNo(f?.faultstring) || 'sem motivo')
  }
  return acharNo(body, nome)
}

async function gunzipB64(b64: string): Promise<string> {
  const bytes = Uint8Array.from(atob(b64.replace(/\s/g, '')), (c) => c.charCodeAt(0))
  const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'))
  return await new Response(stream).text()
}

/** Lê o `retDistDFeInt`; cada `docZip` vem em base64 + gzip e volta como texto XML. Lança só sem `retDistDFeInt`. */
export async function lerRetornoDistribuicao(xml: string): Promise<RetornoDistribuicao> {
  const ret = noDaResposta(xml, 'retDistDFeInt')
  if (!ret || typeof ret !== 'object') throw new Error('Resposta da SEFAZ sem retDistDFeInt')
  const zips: No[] = ret.loteDistDFeInt?.docZip ?? []
  const docs: RetornoDistribuicao['docs'] = []
  const falhas: RetornoDistribuicao['falhas'] = []
  for (const z of zips) {
    const nsu = texto(z['@_NSU'])
    const schema = texto(z['@_schema'])
    try {
      docs.push({ nsu, schema, xml: await gunzipB64(texto(z['#text'])) })
    } catch {
      falhas.push({ nsu, schema })
    }
  }
  return { cStat: texto(ret.cStat), xMotivo: texto(ret.xMotivo), ultNSU: texto(ret.ultNSU), maxNSU: texto(ret.maxNSU), docs, falhas }
}
