export const PADRAO_FUSO = 'America/Bahia'

/** Dia 1 do mês de hoje no fuso do restaurante. */
export function mesAtual(timezone: string, agora: Date = new Date()): string {
  let partes: Intl.DateTimeFormatPart[]
  try {
    partes = new Intl.DateTimeFormat('en-CA', { timeZone: timezone, year: 'numeric', month: '2-digit' }).formatToParts(agora)
  } catch {
    partes = new Intl.DateTimeFormat('en-CA', { timeZone: PADRAO_FUSO, year: 'numeric', month: '2-digit' }).formatToParts(agora)
  }
  const y = partes.find((p) => p.type === 'year')?.value
  const m = partes.find((p) => p.type === 'month')?.value
  return `${y}-${m}-01`
}


/** Hoje ('YYYY-MM-DD') no fuso do restaurante. */
export function hojeNoFuso(timezone: string, agora: Date = new Date()): string {
  const f = (tz: string) => new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(agora)
  try { return f(timezone) } catch { return f(PADRAO_FUSO) }
}
