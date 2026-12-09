// Mapa de faturamento do mês: semanas de segunda a domingo.

export function mapaDoMes(
  month: string,
  vendas: { day: string; cents: number }[],
): { semanas: (number | null)[][]; totalSemana: number[]; totalDia: number[]; total: number } {
  const [y, m] = month.split('-').map(Number)
  const diasNoMes = new Date(Date.UTC(y, m, 0)).getUTCDate()
  const offset = (new Date(Date.UTC(y, m - 1, 1)).getUTCDay() + 6) % 7 // segunda = 0
  const nSemanas = Math.ceil((offset + diasNoMes) / 7)
  const prefixo = `${String(y).padStart(4, '0')}-${String(m).padStart(2, '0')}-`

  const porDia = new Map<number, number>()
  for (const v of vendas) {
    if (!v.day.startsWith(prefixo)) continue
    const d = Number(v.day.slice(8, 10))
    if (d >= 1 && d <= diasNoMes) porDia.set(d, (porDia.get(d) ?? 0) + v.cents)
  }

  const semanas: (number | null)[][] = Array.from({ length: nSemanas }, () => Array<number | null>(7).fill(null))
  const totalSemana = Array<number>(nSemanas).fill(0)
  const totalDia = Array<number>(7).fill(0)
  let total = 0
  for (let d = 1; d <= diasNoMes; d++) {
    const pos = offset + d - 1
    const s = Math.floor(pos / 7)
    const c = pos % 7
    const valor = porDia.get(d) ?? 0
    semanas[s][c] = valor
    totalSemana[s] += valor
    totalDia[c] += valor
    total += valor
  }
  return { semanas, totalSemana, totalDia, total }
}
