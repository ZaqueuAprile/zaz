import { XMLParser } from 'fast-xml-parser'

export interface Nota {
  chave: string; numero: string; serie: string; emitidaEm: string
  emitenteCnpj: string; emitenteNome: string; destCnpj: string | null
  valorCents: number; duplicatas: { n: string; vencimento: string; valorCents: number }[]
  pagamentos: string[] // tPag
  itens: { n: number; codigo: string; descricao: string; ncm: string; cfop: string; unidade: string; quantidade: string; valorUnitCents: number; valorCents: number }[]
}

export type Documento =
  | { tipo: 'nfe'; nota: Nota }
  | { tipo: 'resumo'; chave: string; emitenteCnpj: string; emitenteNome: string; emitidaEm: string; valorCents: number }
  | { tipo: 'cancelamento'; chave: string; em: string }
  | { tipo: 'outro' }

/** "1234.56" → 123456, sem float. Mais de 2 casas arredonda para cima na metade. Lança se não for número decimal sem sinal. */
export function centavos(v: string): number {
  const m = /^(\d+)(?:\.(\d+))?$/.exec(v)
  if (!m) throw new Error('valor monetário inválido')
  const frac = m[2] ?? ''
  let cents = Number(m[1] + (frac + '00').slice(0, 2))
  if (frac.length > 2 && frac.charCodeAt(2) >= 53) cents += 1 // 3ª casa >= 5
  if (!Number.isSafeInteger(cents)) throw new Error('valor monetário grande demais')
  return cents
}

const parser = new XMLParser({
  ignoreAttributes: false,
  attributeNamePrefix: '@_',
  removeNSPrefix: true,
  parseTagValue: false,
  parseAttributeValue: false,
  trimValues: true,
  isArray: (nome) => nome === 'det' || nome === 'dup' || nome === 'detPag',
})

// deno-lint-ignore no-explicit-any
type No = any

const texto = (v: unknown): string => (typeof v === 'string' ? v : typeof v === 'number' ? String(v) : '')
const lista = (v: unknown): No[] => (Array.isArray(v) ? v : v == null || v === '' ? [] : [v])

function dia(v: unknown): string {
  const s = texto(v).slice(0, 10)
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) throw new Error('data inválida')
  return s
}

function chaveValida(v: string): string {
  if (!/^\d{44}$/.test(v)) throw new Error('chave inválida')
  return v
}

function lerNota(nfe: No): Documento {
  const inf = nfe?.infNFe
  if (!inf) return { tipo: 'outro' }
  const ide = inf.ide ?? {}
  if (texto(ide.mod) !== '55') return { tipo: 'outro' }
  const emit = inf.emit ?? {}
  const dest = inf.dest ?? {}
  const lidos = lista(inf.det).map((d) => {
    const p = d.prod ?? {}
    return {
      n: Number(d['@_nItem']),
      codigo: texto(p.cProd),
      descricao: texto(p.xProd),
      ncm: texto(p.NCM),
      cfop: texto(p.CFOP),
      unidade: texto(p.uCom),
      quantidade: texto(p.qCom),
      valorUnitCents: centavos(texto(p.vUnCom)),
      valorCents: centavos(texto(p.vProd)),
    }
  })
  // nItem repetido quebraria a unicidade (nfe_id, n): renumera na ordem do documento.
  const repetido = new Set(lidos.map((i) => i.n)).size !== lidos.length
  const itens = repetido ? lidos.map((i, k) => ({ ...i, n: k + 1 })) : lidos
  const nota: Nota = {
    chave: chaveValida(texto(inf['@_Id']).replace(/^NFe/, '')),
    numero: texto(ide.nNF),
    serie: texto(ide.serie),
    emitidaEm: dia(ide.dhEmi ?? ide.dEmi),
    emitenteCnpj: texto(emit.CNPJ) || texto(emit.CPF), // produtor rural: CPF
    emitenteNome: texto(emit.xFant) || texto(emit.xNome),
    destCnpj: texto(dest.CNPJ) || null,
    valorCents: centavos(texto(inf.total?.ICMSTot?.vNF)),
    duplicatas: lista(inf.cobr?.dup).map((d) => ({ n: texto(d.nDup), vencimento: dia(d.dVenc), valorCents: centavos(texto(d.vDup)) })),
    pagamentos: lista(inf.pag?.detPag).map((d) => texto(d.tPag)).filter(Boolean),
    itens,
  }
  if (!nota.numero || !nota.emitenteCnpj || itens.some((i) => !Number.isInteger(i.n))) return { tipo: 'outro' }
  return { tipo: 'nfe', nota }
}

function lerResumo(r: No): Documento {
  return {
    tipo: 'resumo',
    chave: chaveValida(texto(r.chNFe)),
    emitenteCnpj: texto(r.CNPJ),
    emitenteNome: texto(r.xNome),
    emitidaEm: dia(r.dhEmi),
    valorCents: centavos(texto(r.vNF)),
  }
}

function lerEvento(inf: No): Documento {
  if (texto(inf?.tpEvento) !== '110111') return { tipo: 'outro' }
  return { tipo: 'cancelamento', chave: chaveValida(texto(inf.chNFe)), em: dia(inf.dhEvento) }
}

export function lerDocumento(xml: string): Documento {
  try {
    const raiz = parser.parse(xml) as No
    if (raiz?.nfeProc?.NFe) return lerNota(raiz.nfeProc.NFe)
    if (raiz?.NFe) return lerNota(raiz.NFe)
    if (raiz?.resNFe) return lerResumo(raiz.resNFe)
    if (raiz?.procEventoNFe?.evento?.infEvento) return lerEvento(raiz.procEventoNFe.evento.infEvento)
    if (raiz?.resEvento) return lerEvento(raiz.resEvento)
  } catch {
    // XML inválido ou campo malformado: não é um documento que o Hub entenda
  }
  return { tipo: 'outro' }
}
