// Sugestão de conta pelo texto do lançamento.

export function normalizar(texto: string): string {
  return texto
    .toLowerCase()
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[^a-z\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

export function sugerirConta(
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
