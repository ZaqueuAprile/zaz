// Engenharia de cardápio, por categoria.

export type Classe = 'estrela' | 'burro_de_carga' | 'quebra_cabeca' | 'cao' | 'sem_custo'

/** O preço/custo que valia no dia: o de início mais recente que não passa do dia. */
export function precoVigente<T extends { since: string }>(precos: T[], dia: string): T | null {
  let melhor: T | null = null
  for (const p of precos) {
    if (p.since <= dia && (melhor === null || p.since >= melhor.since)) melhor = p
  }
  return melhor
}

export function matriz(
  itens: { id: string; category: string; price: number; cost: number | null; quantity: number }[],
): { id: string; cmvPct: number | null; margem: number | null; participacao: number; classe: Classe }[] {
  const porCategoria = new Map<string, typeof itens>()
  for (const it of itens) {
    const l = porCategoria.get(it.category)
    if (l) l.push(it)
    else porCategoria.set(it.category, [it])
  }

  const out = new Map<string, { id: string; cmvPct: number | null; margem: number | null; participacao: number; classe: Classe }>()
  for (const lista of porCategoria.values()) {
    const totalQtd = lista.reduce((s, i) => s + i.quantity, 0)
    const comCusto = lista.filter((i) => i.cost !== null)
    const n = comCusto.length
    const somaQtd = comCusto.reduce((s, i) => s + i.quantity, 0)
    const margemDe = (i: (typeof itens)[number]) => i.price - (i.cost as number)
    const margemMedia =
      n === 0
        ? 0
        : somaQtd > 0
          ? comCusto.reduce((s, i) => s + margemDe(i) * i.quantity, 0) / somaQtd
          : comCusto.reduce((s, i) => s + margemDe(i), 0) / n

    for (const i of lista) {
      const participacao = totalQtd > 0 ? i.quantity / totalQtd : 0
      if (i.cost === null) {
        out.set(i.id, { id: i.id, cmvPct: null, margem: null, participacao, classe: 'sem_custo' })
        continue
      }
      const margem = margemDe(i)
      const popular = i.quantity > 0 && participacao >= 0.7 * (1 / n)
      const rentavel = margem >= margemMedia
      const classe: Classe = popular ? (rentavel ? 'estrela' : 'burro_de_carga') : rentavel ? 'quebra_cabeca' : 'cao'
      out.set(i.id, { id: i.id, cmvPct: i.price > 0 ? i.cost / i.price : null, margem, participacao, classe })
    }
  }
  return itens.map((i) => out.get(i.id) as NonNullable<ReturnType<typeof out.get>>)
}
