// Envio de XMLs de NF-e pelo Hub (spec: "Envio do XML"): só dona/suporte, até 50 arquivos de 1 MB por vez.
import type { HttpResult } from '../http.ts'
import { importarDocumento, textoResultado } from './importar.ts'
import type { NfeStore } from './store.ts'

const MAX_ARQUIVOS = 50
const MAX_XML = 1_000_000

export interface DepsEnviarXml {
  podeAdmin: (restaurantId: string) => Promise<boolean>
  store: NfeStore
  log: (e: string, d: Record<string, unknown>) => void
}

const erro = (status: number, error: string): HttpResult => ({ status, body: { error } })

export async function handleEnviarXml(body: unknown, deps: DepsEnviarXml): Promise<HttpResult> {
  const b = body as { restaurantId?: unknown; arquivos?: unknown } | null
  if (!b || typeof b !== 'object' || typeof b.restaurantId !== 'string' || !Array.isArray(b.arquivos)) return erro(400, 'invalid_request')
  const arquivos = b.arquivos as unknown[]
  if (!arquivos.every((a) => !!a && typeof (a as { nome?: unknown }).nome === 'string' && typeof (a as { xml?: unknown }).xml === 'string')) {
    return erro(400, 'invalid_request')
  }
  if (!(await deps.podeAdmin(b.restaurantId))) return erro(403, 'forbidden')
  if (arquivos.length > MAX_ARQUIVOS) return erro(400, 'too_many_files')

  const resultados: { nome: string; texto: string }[] = []
  for (const a of arquivos as { nome: string; xml: string }[]) {
    if (a.xml.length > MAX_XML) {
      resultados.push({ nome: a.nome, texto: 'Arquivo grande demais' })
      continue
    }
    try {
      const r = await importarDocumento({ restaurantId: b.restaurantId, xml: a.xml, origem: 'xml', store: deps.store, log: deps.log })
      resultados.push({ nome: a.nome, texto: textoResultado(r) })
    } catch (e) {
      // Só o nome do erro: a mensagem pode trazer dados do banco ou do XML.
      deps.log('nfe_xml_erro', { erro: e instanceof Error ? e.name : 'desconhecido' })
      resultados.push({ nome: a.nome, texto: 'Não foi possível importar' })
    }
  }
  return { status: 200, body: { resultados } }
}
