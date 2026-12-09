// Evento "Ciência da operação" (210210), assinado (XMLDSig enveloped, RSA-SHA1, C14N 1.0), e leitura do retorno.
// Layout: envEvento (lote de até 20) / evento 1.00 da Manifestação do Destinatário (NT 2012.002), enviado ao NFeRecepcaoEvento4
// do Ambiente Nacional. Só este evento é emitido pelo Hub.
// O XML é montado já na forma canônica (sem espaços, sem declaração, atributos em ordem, elementos vazios
// abertos e fechados), então o texto digerido é o próprio texto do documento mais o namespace herdado.
import forge from 'node-forge'
import { C_ORGAO_AN, envelopeSoap, noDaResposta, NS_NFE, NS_WSDL_EVENTO, TP_AMB } from './dfe.ts'

const TP_EVENTO_CIENCIA = '210210'
const DESC_CIENCIA = 'Ciencia da Operacao'

const NS_DSIG = 'http://www.w3.org/2000/09/xmldsig#'
const ALG_C14N = 'http://www.w3.org/TR/2001/REC-xml-c14n-20010315'
const ALG_RSA_SHA1 = 'http://www.w3.org/2000/09/xmldsig#rsa-sha1'
const ALG_ENVELOPED = 'http://www.w3.org/2000/09/xmldsig#enveloped-signature'
const ALG_SHA1 = 'http://www.w3.org/2000/09/xmldsig#sha1'

/** AAAA-MM-DDThh:mm:ss-03:00 (horário de Brasília, sem horário de verão desde 2019, sem milissegundos). */
function dataHoraBrasilia(d: Date): string {
  return new Date(d.getTime() - 3 * 3600_000).toISOString().slice(0, 19) + '-03:00'
}

const b64 = (bytes: string) => forge.util.encode64(bytes)
const sha1B64 = (s: string) => b64(forge.md.sha1.create().update(s, 'utf8').digest().getBytes())

/** Conteúdo do infEvento a partir da abertura da tag (sem `xmlns`, que vem do evento). */
function infEvento(id: string, p: { chave: string; cnpj: string; agora: Date }): { abre: string; resto: string } {
  return {
    abre: `<infEvento Id="${id}">`,
    resto:
      `<cOrgao>${C_ORGAO_AN}</cOrgao><tpAmb>${TP_AMB}</tpAmb><CNPJ>${p.cnpj}</CNPJ><chNFe>${p.chave}</chNFe>` +
      `<dhEvento>${dataHoraBrasilia(p.agora)}</dhEvento><tpEvento>${TP_EVENTO_CIENCIA}</tpEvento><nSeqEvento>1</nSeqEvento>` +
      `<verEvento>1.00</verEvento><detEvento versao="1.00"><descEvento>${DESC_CIENCIA}</descEvento></detEvento></infEvento>`,
  }
}

function signedInfo(id: string, digest: string, xmlns: string): string {
  return (
    `<SignedInfo${xmlns}><CanonicalizationMethod Algorithm="${ALG_C14N}"></CanonicalizationMethod>` +
    `<SignatureMethod Algorithm="${ALG_RSA_SHA1}"></SignatureMethod><Reference URI="#${id}"><Transforms>` +
    `<Transform Algorithm="${ALG_ENVELOPED}"></Transform><Transform Algorithm="${ALG_C14N}"></Transform></Transforms>` +
    `<DigestMethod Algorithm="${ALG_SHA1}"></DigestMethod><DigestValue>${digest}</DigestValue></Reference></SignedInfo>`
  )
}

/** Até 20 eventos por lote (`envEvento`), o limite do leiaute de evento. */
export const MAX_EVENTOS_LOTE = 20

/** Um `evento` de Ciência da operação assinado com o certificado A1. */
function eventoAssinado(p: { chave: string; cnpj: string; agora: Date; certPem: string; keyPem: string }): string {
  if (!/^\d{44}$/.test(p.chave)) throw new Error('Chave de acesso inválida')
  if (!/^\d{14}$/.test(p.cnpj)) throw new Error('CNPJ inválido')
  const id = `ID${TP_EVENTO_CIENCIA}${p.chave}01` // 01 = nSeqEvento com 2 dígitos
  const inf = infEvento(id, p)

  // C14N de uma subárvore inclui o namespace padrão em escopo: o infEvento é digerido com o xmlns do evento.
  const digest = sha1B64(inf.abre.replace('<infEvento ', `<infEvento xmlns="${NS_NFE}" `) + inf.resto)
  const chave = forge.pki.privateKeyFromPem(p.keyPem)
  const md = forge.md.sha1.create().update(signedInfo(id, digest, ` xmlns="${NS_DSIG}"`), 'utf8')
  const assinatura = b64(chave.sign(md)) // RSASSA-PKCS1-v1_5
  const certB64 = p.certPem.replace(/-----(BEGIN|END) CERTIFICATE-----|\s/g, '')

  const signature =
    `<Signature xmlns="${NS_DSIG}">${signedInfo(id, digest, '')}<SignatureValue>${assinatura}</SignatureValue>` +
    `<KeyInfo><X509Data><X509Certificate>${certB64}</X509Certificate></X509Data></KeyInfo></Signature>`
  return `<evento xmlns="${NS_NFE}" versao="1.00">${inf.abre}${inf.resto}${signature}</evento>`
}

/** Lote (`envEvento`) com uma Ciência da operação assinada por chave (1 a 20 chaves). */
export function loteCiencia(p: { chaves: string[]; cnpj: string; agora: Date; certPem: string; keyPem: string }): string {
  if (p.chaves.length === 0 || p.chaves.length > MAX_EVENTOS_LOTE) throw new Error('Lote de eventos com tamanho inválido')
  const eventos = p.chaves.map((chave) => eventoAssinado({ chave, cnpj: p.cnpj, agora: p.agora, certPem: p.certPem, keyPem: p.keyPem }))
  // idLote: até 15 dígitos; o instante em ms basta (um lote por restaurante por rodada).
  const idLote = String(p.agora.getTime()).slice(-15)
  return `<envEvento xmlns="${NS_NFE}" versao="1.00"><idLote>${idLote}</idLote>${eventos.join('')}</envEvento>`
}

/** Lote com um só evento de Ciência da operação. */
export function eventoCiencia(p: { chave: string; cnpj: string; agora: Date; certPem: string; keyPem: string }): string {
  return loteCiencia({ chaves: [p.chave], cnpj: p.cnpj, agora: p.agora, certPem: p.certPem, keyPem: p.keyPem })
}

/** SOAP 1.2 do NFeRecepcaoEvento4 (enviar com a ação `ACAO_EVENTO` para `URL_EVENTO`). */
export function envelopeEvento(envEvento: string): string {
  return envelopeSoap(`<nfeDadosMsg xmlns="${NS_WSDL_EVENTO}">${envEvento}</nfeDadosMsg>`)
}

export interface RetornoEvento {
  /** Status do lote (`retEnvEvento`): 128 = processado. */
  cStat: string
  xMotivo: string
  /** Um resultado por evento do lote (vazio quando o lote inteiro foi rejeitado). */
  eventos: { chave: string; cStat: string; xMotivo: string }[]
}

/** Lê o `retEnvEvento` e cada `retEvento`. SOAP Fault lança ErroSoap; sem `retEnvEvento`, Error. */
export function lerRetornoEvento(xml: string): RetornoEvento {
  const ret = noDaResposta(xml, 'retEnvEvento')
  if (!ret || typeof ret !== 'object') throw new Error('Resposta da SEFAZ sem retEnvEvento')
  const lista = ret.retEvento === undefined ? [] : Array.isArray(ret.retEvento) ? ret.retEvento : [ret.retEvento]
  return {
    cStat: String(ret.cStat ?? ''),
    xMotivo: String(ret.xMotivo ?? ''),
    // deno-lint-ignore no-explicit-any
    eventos: lista.map((e: any) => ({
      chave: String(e?.infEvento?.chNFe ?? ''),
      cStat: String(e?.infEvento?.cStat ?? ''),
      xMotivo: String(e?.infEvento?.xMotivo ?? ''),
    })),
  }
}

/** 135/136: evento registrado; 573: duplicidade de evento (já tinha sido registrado). */
export const eventoRegistrado = (cStat: string) => cStat === '135' || cStat === '136' || cStat === '573'

/**
 * Rejeições do evento que não adianta reenviar: a mesma ciência seria rejeitada de novo.
 * Lista tirada de memória das tabelas de rejeição do MOC/NT de manifestação (não conferida no portal):
 * 236 chave com DV inválido; 489 CNPJ inválido; 572 Id do evento não confere com os campos;
 * 574 autor do evento diverge (não é o destinatário); 594 nSeqEvento acima do permitido;
 * 596 evento fora do prazo; 650 ciência para NF-e cancelada ou denegada;
 * 655 ciência depois da manifestação final do destinatário; 657 cOrgao diverge do órgão autorizador.
 * Fora da lista (tentar de novo depois): 217 NF-e ainda não consta na base, 578 data no futuro (relógio),
 * 656 consumo indevido, 108/109 serviço paralisado e qualquer código desconhecido.
 */
const REJEICOES_DEFINITIVAS = new Set(['236', '489', '572', '574', '594', '596', '650', '655', '657'])
export const rejeicaoDefinitiva = (cStat: string) => REJEICOES_DEFINITIVAS.has(cStat)
