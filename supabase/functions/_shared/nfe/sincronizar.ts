// Busca automática das notas na SEFAZ (spec: "Busca automática na SEFAZ"): consulta por NSU, importa cada
// documento e manda a Ciência da operação dos resumos. Log: só ids, chave, NSU, códigos e nomes de erro.
// O cron chama a cada 15 minutos; quem decide se o restaurante consulta é `proxima_em` (1 hora depois da
// última busca, ou já, se ficou lote pendente), então a SEFAZ é consultada no máximo 1 vez por hora.
import { type Certificado, ErroCertificado } from './certificado.ts'
import {
  ACAO_DISTRIBUICAO, ACAO_EVENTO, envelopeDistNSU, ErroSoap, ErroTransporte, lerRetornoDistribuicao, type Transporte,
  UF_IBGE, URL_DISTRIBUICAO, URL_EVENTO,
} from './dfe.ts'
import { diaNoFuso } from './enviar-certificado.ts'
import { envelopeEvento, eventoRegistrado, lerRetornoEvento, loteCiencia, MAX_EVENTOS_LOTE, rejeicaoDefinitiva } from './evento.ts'
import { importarDocumento } from './importar.ts'
import { ErroDocumento, type NfeStore } from './store.ts'
import { lerDocumento } from './xml.ts'
import type { RestauranteSync, SyncStore } from './sync-store.ts'

export const MAX_LOTES = 5
const HORA_MS = 3_600_000

export type Log = (e: string, d: Record<string, unknown>) => void

export interface ParamsSincronizar {
  restaurantId: string
  cnpj: string
  uf: string
  timezone: string
  agora: Date
  deps: { store: NfeStore & SyncStore; transporte: Transporte; cert: Certificado; log: Log }
}

const depoisDe = (agora: Date, ms: number) => new Date(agora.getTime() + ms)

function erroDeConexao(e: unknown): string {
  if (e instanceof ErroTransporte && e.status === 403) return 'Certificado recusado'
  if (e instanceof ErroSoap && /certificat|certificad/i.test(e.message)) return 'Certificado recusado'
  return 'SEFAZ fora do ar'
}

/** O maior de dois NSUs (15 dígitos); vazio conta como zero. O NSU nunca anda para trás. */
const maiorNsu = (a: string, b: string) => (BigInt(a || '0') >= BigInt(b || '0') ? a || b : b)

/** Chave de acesso do documento (para o log), sem guardar mais nada dele. */
function chaveDoDocumento(xml: string): string | null {
  const d = lerDocumento(xml)
  return d.tipo === 'nfe' ? d.nota.chave : d.tipo === 'outro' ? null : d.chave
}

/**
 * Ciência da operação dos resumos da SEFAZ que ainda não a têm (os novos desta rodada e os que falharam antes),
 * num lote de até 20. Registrada (135/136/573) ou recusada de vez → `ciencia_em`; o resto volta na próxima busca.
 * Qualquer falha só é registrada: nunca interrompe a busca.
 */
async function enviarCiencias(p: ParamsSincronizar): Promise<void> {
  const { store, transporte, cert, log } = p.deps
  const rid = p.restaurantId
  let chaves: string[] = []
  try {
    chaves = await store.resumosSemCiencia(rid, MAX_EVENTOS_LOTE)
    if (chaves.length === 0) return
    const lote = loteCiencia({ chaves, cnpj: p.cnpj, agora: p.agora, certPem: cert.certPem, keyPem: cert.keyPem })
    const ret = lerRetornoEvento(await transporte.post(URL_EVENTO, ACAO_EVENTO, envelopeEvento(lote)))
    if (ret.eventos.length === 0) {
      log('nfe_ciencia_falhou', { restaurantId: rid, notas: chaves.length, cStat: ret.cStat })
      return
    }
    const doLote = new Set(chaves)
    const feitas: string[] = []
    for (const ev of ret.eventos) {
      if (!doLote.has(ev.chave)) continue
      if (eventoRegistrado(ev.cStat)) feitas.push(ev.chave)
      else if (rejeicaoDefinitiva(ev.cStat)) {
        feitas.push(ev.chave)
        log('nfe_ciencia_rejeitada', { restaurantId: rid, chave: ev.chave, cStat: ev.cStat })
      } else log('nfe_ciencia_falhou', { restaurantId: rid, chave: ev.chave, cStat: ev.cStat })
    }
    await store.marcarCiencia(rid, feitas, p.agora)
  } catch (e) {
    log('nfe_ciencia_falhou', { restaurantId: rid, notas: chaves.length, erro: e instanceof Error ? e.name : 'desconhecido' })
  }
}

export async function sincronizarRestaurante(p: ParamsSincronizar): Promise<{ novas: number; status: string }> {
  const { store, transporte, cert, log } = p.deps
  const { restaurantId: rid, agora } = p
  const estado = await store.lerSync(rid)
  if (estado?.proximaEm && estado.proximaEm.getTime() > agora.getTime()) return { novas: 0, status: 'adiada' }

  const daqui1h = depoisDe(agora, HORA_MS)
  const encerrar = async (erro: string, status: string, proximaEm: Date) => {
    await store.gravarSync(rid, { ultimoErro: erro, proximaEm })
    log('nfe_sync_erro', { restaurantId: rid, erro: status })
    return { novas: 0, status }
  }

  if (cert.validoAte < diaNoFuso(agora, p.timezone)) return encerrar('Certificado vencido', 'certificado_vencido', daqui1h)

  const cUF = UF_IBGE[p.uf]
  if (!cUF) throw new Error('UF inválida')

  let ultNsu = estado?.ultNsu ?? '000000000000000'
  let novas = 0
  let status = ''
  let temMais = false

  for (let lote = 0; lote < MAX_LOTES; lote++) {
    let ret
    try {
      const resposta = await transporte.post(URL_DISTRIBUICAO, ACAO_DISTRIBUICAO, envelopeDistNSU({ cnpj: p.cnpj, cUF, ultNSU: ultNsu }))
      ret = await lerRetornoDistribuicao(resposta)
    } catch (e) {
      const erro = erroDeConexao(e)
      await store.gravarSync(rid, { ultimoErro: erro, proximaEm: daqui1h })
      log('nfe_sync_erro', {
        restaurantId: rid, erro: e instanceof Error ? e.name : 'desconhecido',
        ...(e instanceof ErroTransporte ? { status: e.status } : {}),
      })
      return { novas, status: erro === 'Certificado recusado' ? 'certificado_recusado' : 'sefaz_fora' }
    }
    status = ret.cStat

    if (ret.cStat === '137') {
      ultNsu = maiorNsu(ret.ultNSU, ultNsu)
      await store.gravarSync(rid, { ultNsu, maxNsu: maiorNsu(ret.maxNSU, ultNsu) })
      temMais = false
      break
    }
    if (ret.cStat === '656') {
      return { novas, status: (await encerrar('Consultas demais, tentando de novo em 1 hora', '656', daqui1h)).status }
    }
    if (ret.cStat !== '138') {
      return { novas, status: (await encerrar(`SEFAZ: ${ret.cStat}`, ret.cStat, daqui1h)).status }
    }

    for (const f of ret.falhas) log('nfe_doc_ilegivel', { restaurantId: rid, nsu: f.nsu })
    for (const doc of ret.docs) {
      let r
      try {
        r = await importarDocumento({ restaurantId: rid, xml: doc.xml, origem: 'sefaz', store, log, agora: () => agora })
      } catch (e) {
        // Documento que o banco recusa travaria o NSU para sempre: registra e segue. Queda de conexão sobe.
        if (!(e instanceof ErroDocumento)) throw e
        log('nfe_doc_erro', { restaurantId: rid, chave: chaveDoDocumento(doc.xml), nsu: doc.nsu, erro: e.name })
        continue
      }
      if (r.status === 'lancada' || r.status === 'resumo') novas++
    }
    const novoNsu = maiorNsu(ret.ultNSU, ultNsu)
    await store.gravarSync(rid, { ultNsu: novoNsu, maxNsu: maiorNsu(ret.maxNSU, novoNsu) })
    const avancou = BigInt(novoNsu) > BigInt(ultNsu)
    ultNsu = novoNsu
    temMais = avancou && BigInt(ret.ultNSU || '0') < BigInt(ret.maxNSU || '0')
    if (!temMais) break
  }

  // Faltou lote para o que ainda está pendente: a próxima rodada do cron continua de onde parou.
  await store.gravarSync(rid, {
    ultimoErro: null, ultimoStatus: status, notasUltima: novas, ultimaEm: agora,
    proximaEm: temMais ? agora : daqui1h,
  })
  log('nfe_sync_ok', { restaurantId: rid, cStat: status, ultNSU: ultNsu, novas })
  // Depois da busca, na mesma rodada (mesma cadência de no máximo 1 vez por hora): resumos novos e pendentes.
  await enviarCiencias(p)
  return { novas, status }
}

export interface ParamsSincronizarTodos {
  agora: Date
  store: NfeStore & SyncStore
  /** Decifra e abre o .pfx do restaurante. */
  abrirCertificado: (r: RestauranteSync) => Promise<Certificado>
  criarTransporte: (cert: Certificado) => Transporte
  log: Log
}

/** Um restaurante por vez; a falha de um nunca impede os outros. */
export async function sincronizarTodos(p: ParamsSincronizarTodos): Promise<{ restaurantes: number; novas: number }> {
  const lista = await p.store.restaurantesComCertificado()
  let novas = 0
  for (const r of lista) {
    try {
      const cert = await p.abrirCertificado(r)
      // Um cliente TLS por restaurante e rodada (consultas e Ciência), sempre fechado no fim.
      const transporte = p.criarTransporte(cert)
      try {
        const res = await sincronizarRestaurante({
          restaurantId: r.restaurantId, cnpj: r.cnpj, uf: r.uf, timezone: r.timezone, agora: p.agora,
          deps: { store: p.store, transporte, cert, log: p.log },
        })
        novas += res.novas
      } finally {
        transporte.close?.()
      }
    } catch (e) {
      p.log('nfe_sync_falhou', { restaurantId: r.restaurantId, erro: e instanceof Error ? e.name : 'desconhecido' })
      // Deixa o motivo visível em Configurar; o NSU fica como estava. Nunca quebra o isolamento entre restaurantes.
      try {
        await p.store.gravarSync(r.restaurantId, {
          ultimoErro: e instanceof ErroCertificado ? 'Certificado recusado' : 'Erro na busca',
          proximaEm: depoisDe(p.agora, HORA_MS),
        })
      } catch (e2) {
        p.log('nfe_sync_falhou_gravar', { restaurantId: r.restaurantId, erro: e2 instanceof Error ? e2.name : 'desconhecido' })
      }
    }
  }
  return { restaurantes: lista.length, novas }
}
