// Caixa realizado e previsão. Datas ISO 'YYYY-MM-DD', contas em UTC; dinheiro em centavos inteiros.

const DIA_MS = 86_400_000

function paraMs(iso: string): number {
  const [y, m, d] = iso.split('-').map(Number)
  return Date.UTC(y, m - 1, d)
}

function deMs(ms: number): string {
  return new Date(ms).toISOString().slice(0, 10)
}

export function saldoCorrido(
  inicio: number,
  dias: { day: string; in: number; out: number }[],
): { day: string; saldo: number }[] {
  let saldo = inicio
  return dias.map((d) => {
    saldo += d.in - d.out
    return { day: d.day, saldo }
  })
}

export function previsao(p: {
  hoje: string
  saldoHoje: number
  vendasUltimas4Semanas: { day: string; cents: number }[]
  contasAPagar: { due_on: string; cents: number }[]
  dias?: number
}): { dias: { day: string; vendaPrevista: number; pagar: number; saldo: number }[]; primeiroNegativo: string | null } {
  const n = p.dias ?? 35
  const hoje = paraMs(p.hoje)
  const vendaPorDia = new Map<string, number>()
  for (const v of p.vendasUltimas4Semanas) vendaPorDia.set(v.day, (vendaPorDia.get(v.day) ?? 0) + v.cents)

  const primeiro = deMs(hoje + DIA_MS)
  const pagarPorDia = new Map<string, number>()
  for (const c of p.contasAPagar) {
    const dia = c.due_on < primeiro ? primeiro : c.due_on
    pagarPorDia.set(dia, (pagarPorDia.get(dia) ?? 0) + c.cents)
  }

  const dias: { day: string; vendaPrevista: number; pagar: number; saldo: number }[] = []
  let saldo = p.saldoHoje
  let primeiroNegativo: string | null = null
  for (let i = 1; i <= n; i++) {
    const alvo = hoje + i * DIA_MS
    const day = deMs(alvo)
    // As 4 ocorrências mais recentes do mesmo dia da semana antes de hoje (hoje ainda não fechou).
    const k0 = Math.floor(i / 7) + 1
    let soma = 0
    for (let k = k0; k < k0 + 4; k++) soma += vendaPorDia.get(deMs(alvo - k * 7 * DIA_MS)) ?? 0
    const vendaPrevista = Math.floor(soma / 4)
    const pagar = pagarPorDia.get(day) ?? 0
    saldo = saldo + vendaPrevista - pagar
    if (primeiroNegativo === null && saldo < 0) primeiroNegativo = day
    dias.push({ day, vendaPrevista, pagar, saldo })
  }
  return { dias, primeiroNegativo }
}
