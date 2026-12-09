// Conta dos sócios. Pró-labore e distribuição aparecem, mas não entram no saldo.

export function saldoSocio(moves: { partner_kind: string; cents: number }[]): {
  aportes: number
  emprestimos: number
  devolucoes: number
  consumo: number
  proLabore: number
  distribuicao: number
  saldo: number
} {
  const r = { aportes: 0, emprestimos: 0, devolucoes: 0, consumo: 0, proLabore: 0, distribuicao: 0, saldo: 0 }
  for (const m of moves) {
    if (m.partner_kind === 'aporte') r.aportes += m.cents
    else if (m.partner_kind === 'emprestimo_socio') r.emprestimos += m.cents
    else if (m.partner_kind === 'devolucao') r.devolucoes += m.cents
    else if (m.partner_kind === 'consumo_socio') r.consumo += m.cents
    else if (m.partner_kind === 'pro_labore') r.proLabore += m.cents
    else if (m.partner_kind === 'distribuicao') r.distribuicao += m.cents
  }
  r.saldo = r.aportes + r.emprestimos - r.devolucoes - r.consumo
  return r
}
