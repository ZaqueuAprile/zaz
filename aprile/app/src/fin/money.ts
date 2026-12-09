// Dinheiro em centavos inteiros. Sem dependências: usado pelo app e pelo importador em Node.

function milhar(digits: string): string {
  return digits.replace(/\B(?=(\d{3})+(?!\d))/g, '.')
}

/** 123456 → 'R$ 1.234,56'; -5 → '-R$ 0,05'. */
export function formatBRL(cents: number): string {
  const c = Math.round(cents)
  const abs = Math.abs(c)
  const reais = Math.floor(abs / 100)
  const resto = String(abs % 100).padStart(2, '0')
  return `${c < 0 ? '-' : ''}R$ ${milhar(String(reais))},${resto}`
}

/**
 * Lê um valor em reais e devolve centavos, ou null se o texto não for um valor.
 * Com vírgula, ela é o decimal e os pontos são milhar ('1.234,56').
 * Sem vírgula, um ponto seguido de 1 ou 2 dígitos é decimal ('12.5'); grupos de 3 são milhar ('1.234').
 */
export function parseBRL(text: string): number | null {
  let s = text.trim().replace(/\s+/g, '')
  let neg = false
  if (s.startsWith('-')) {
    neg = true
    s = s.slice(1)
  }
  if (s.startsWith('R$')) s = s.slice(2)
  if (!neg && s.startsWith('-')) {
    neg = true
    s = s.slice(1)
  }
  let int: string
  let frac = ''
  let m: RegExpMatchArray | null
  if ((m = s.match(/^([1-9]\d{0,2}(?:\.\d{3})+|\d+),(\d+)$/)) || (m = s.match(/^([1-9]\d{0,2}(?:\.\d{3})+|\d+)$/))) {
    int = m[1].replace(/\./g, '')
    frac = m[2] ?? ''
  } else if ((m = s.match(/^(\d+)\.(\d{1,2})$/))) {
    int = m[1]
    frac = m[2]
  } else {
    return null
  }
  let cents = Number(int) * 100 + Number((frac + '00').slice(0, 2))
  if (frac.length > 2 && Number(frac[2]) >= 5) cents += 1
  if (!Number.isSafeInteger(cents)) return null
  return neg ? -cents : cents
}

/** Fração em porcentagem com uma casa: 0.3125 → '31,3%'; null → '—'. */
export function formatPct(x: number | null): string {
  if (x === null || !Number.isFinite(x)) return '—'
  const s = (x * 100).toFixed(1).replace('.', ',')
  return `${s === '-0,0' ? '0,0' : s}%`
}
