// Sugestão de conta para o lançamento do bot. Cópia de aprile/app/src/fin/sugestao.ts (a Edge Function não
// importa do app); conta.test.ts compara as duas.

export function normalizar(texto: string): string {
  return texto
    .toLowerCase()
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[^a-z\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

function sugerirConta(
  texto: string,
  aliases: Map<string, string>,
  historico: { textoNorm: string; accountId: string }[],
): string | null {
  const norm = normalizar(texto)
  const exato = aliases.get(norm)
  if (exato !== undefined) return exato

  const chave = norm.split(' ').find((t) => t.length >= 4)
  if (!chave) return null

  const contagem = new Map<string, { n: number; ultimo: number }>()
  historico.forEach((h, idx) => {
    if (!h.textoNorm.split(' ').includes(chave)) return
    const c = contagem.get(h.accountId) ?? { n: 0, ultimo: -1 }
    c.n++
    c.ultimo = idx
    contagem.set(h.accountId, c)
  })

  let melhor: string | null = null
  let mc: { n: number; ultimo: number } | null = null
  for (const [id, c] of contagem) {
    if (mc === null || c.n > mc.n || (c.n === mc.n && c.ultimo > mc.ultimo)) {
      melhor = id
      mc = c
    }
  }
  return melhor
}

export interface ContaBot {
  id: string
  dreGroup: string
  /** Folha de sócio: a folha ou a conta acima tem partner_kind, ou o grupo é 'retirada' (calculado por quem chama). */
  partner: boolean
  active: boolean
  level: 'conta' | 'folha'
  /** Nome da folha; usado para achar a conta pelo NCM da nota (nfe/conta-ncm.ts). */
  nome?: string
}

/** Sugere a folha pelo fornecedor e depois pela descrição; descarta o que o bot nunca pode usar. */
export function sugerirContaBot(p: {
  fornecedor: string | null
  descricao: string
  kind: 'entrada' | 'saida'
  aliases: Map<string, string>
  historico: { textoNorm: string; accountId: string }[]
  contas: ContaBot[]
}): string | null {
  const porId = new Map(p.contas.map((c) => [c.id, c]))
  for (const texto of [p.fornecedor, p.descricao]) {
    if (!texto) continue
    const id = sugerirConta(texto, p.aliases, p.historico)
    if (id === null) continue
    const c = porId.get(id)
    if (!c || c.level !== 'folha' || !c.active || c.partner) continue
    if ((c.dreGroup === 'receita') !== (p.kind === 'entrada')) continue
    return id
  }
  return null
}
