// PIN de 6 dígitos com hash PBKDF2-SHA256 (Web Crypto: roda em Node e Deno).
const ITERATIONS = 100_000
const SALT_BYTES = 16
const HASH_BITS = 256

const b64 = (b: Uint8Array): string => btoa(String.fromCharCode(...b))
const unb64 = (s: string): Uint8Array<ArrayBuffer> => Uint8Array.from(atob(s), (c) => c.charCodeAt(0))

async function derive(pin: string, salt: Uint8Array<ArrayBuffer>, iterations: number): Promise<Uint8Array> {
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(pin), 'PBKDF2', false, ['deriveBits'])
  const bits = await crypto.subtle.deriveBits(
    { name: 'PBKDF2', hash: 'SHA-256', salt, iterations },
    key,
    HASH_BITS,
  )
  return new Uint8Array(bits)
}

export function isValidPin(pin: string): boolean {
  return /^\d{6}$/.test(pin)
}

export async function hashPin(pin: string): Promise<string> {
  const salt = crypto.getRandomValues(new Uint8Array(SALT_BYTES))
  const hash = await derive(pin, salt, ITERATIONS)
  return `pbkdf2$${ITERATIONS}$${b64(salt)}$${b64(hash)}`
}

function constantTimeEqual(a: Uint8Array, b: Uint8Array): boolean {
  let diff = a.length ^ b.length
  const n = Math.max(a.length, b.length)
  for (let i = 0; i < n; i++) diff |= (a[i] ?? 0) ^ (b[i] ?? 0)
  return diff === 0
}

export async function verifyPin(pin: string, stored: string): Promise<boolean> {
  try {
    const [scheme, iter, saltB64, hashB64] = stored.split('$')
    const iterations = Number(iter)
    if (scheme !== 'pbkdf2' || !Number.isInteger(iterations) || iterations <= 0 || !saltB64 || !hashB64) return false
    const expected = unb64(hashB64)
    const actual = await derive(pin, unb64(saltB64), iterations)
    return constantTimeEqual(actual, expected)
  } catch {
    return false
  }
}
