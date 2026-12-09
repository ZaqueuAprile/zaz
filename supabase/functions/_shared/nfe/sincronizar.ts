// Busca automática das notas na SEFAZ (spec: "Busca automática na SEFAZ"): consulta por NSU, importa cada
// documento e manda a Ciência da operação dos resumos. Log: só ids, chave, NSU, códigos e nomes de erro.
import { type Certificado, ErroCertificado } from './certificado.ts'
import {
  ACAO_DISTRIBUICAO, ACAO_EVENTO, envelopeDistNSU, ErroSoap, ErroTransporte, lerRetornoDistribuicao, type Transporte,
  UF_IBGE, URL_DISTRIBUICAO, URL_EVENTO,
} from './dfe.ts'
import { diaNoFuso } from './enviar-certificado.ts'
import { envelopeEvento, eventoCiencia, eventoRegistrado, lerRetornoEvento, rejeicaoDefinitiva } from './evento.ts'
import { importarDocumento } from './importar.ts'
import type { NfeStore } from './store.ts'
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

/** Ciência da operação de um resumo. Qualquer falha só é registrada: nunca interrompe a busca. */
async function enviarCiencia(p: ParamsSincronizar, chave: string): Promise<void> {
  const { transporte, cert, log } = p.deps
  try {
    const evento = eventoCiencia({ chave, cnpj: p.cnpj, agora: p.agora, certPem: cert.certPem, keyPem: cert.keyPem })
    const resposta = await transporte.post(URL_EVENTO, ACAO_EVENTO, envelopeEvento(evento))
    const { cStat } = lerRetornoEvento(resposta)
    if (eventoRegistrado(cStat)) return
    log(rejeicaoDefinitiva(cStat) ? 'nfe_ciencia_rejeitada' : 'nfe_ciencia_falhou', { restaurantId: p.restaurantId, chave, cStat })
  } catch (e) {
    log('nfe_ciencia_falhou', { restaurantId: p.restaurantId, chave, erro: e instanceof Error ? e.name : 'desconhecido' })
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
      await store.gravarSync(rid, { ultNsu: maiorNsu(ret.ultNSU, ultNsu), maxNsu: ret.maxNSU || ultNsu })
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
      const r = await importarDocumento({ restaurantId: rid, xml: doc.xml, origem: 'sefaz', store, log, agora: () => agora })
      if (r.status === 'lancada') novas++
      if (r.status === 'resumo') {
        novas++
        await enviarCiencia(p, r.chave)
      }
    }
    const novoNsu = maiorNsu(ret.ultNSU, ultNsu)
    await store.gravarSync(rid, { ultNsu: novoNsu, maxNsu: ret.maxNSU || novoNsu })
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
      const res = await sincronizarRestaurante({
        restaurantId: r.restaurantId, cnpj: r.cnpj, uf: r.uf, timezone: r.timezone, agora: p.agora,
        deps: { store: p.store, transporte: p.criarTransporte(cert), cert, log: p.log },
      })
      novas += res.novas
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
