import type { Nota } from './xml.ts'

export interface Parcela {
  parcela: number; amountCents: number; dueOn: string; paidOn: string | null
  paymentMethod: 'pix' | 'dinheiro' | 'boleto' | 'cartao_pj' | 'debito' | 'transferencia' | null
  description: string; competenceOn: string
}

// tPag que indicam pagamento na hora; 15 (boleto) fica a pagar.
const PAGO_NA_HORA = new Map<string, NonNullable<Parcela['paymentMethod']>>([
  ['01', 'dinheiro'], ['03', 'cartao_pj'], ['04', 'debito'], ['17', 'pix'], ['16', 'transferencia'], ['18', 'transferencia'],
])

/** Lançamentos que uma nota gera (regras do spec, "Da nota para lançamentos"). */
export function parcelasDaNota(nota: Nota): Parcela[] {
  const base = `NF ${nota.numero} — ${nota.emitenteNome}`
  const competenceOn = nota.emitidaEm

  if (nota.duplicatas.length > 0) {
    const n = nota.duplicatas.length
    return nota.duplicatas.map((d, i) => ({
      parcela: i + 1,
      amountCents: d.valorCents,
      dueOn: d.vencimento,
      paidOn: null,
      paymentMethod: 'boleto',
      description: n > 1 ? `${base} (${i + 1}/${n})` : base,
      competenceOn,
    }))
  }

  const tPag = nota.pagamentos.find((t) => t !== '90')
  const metodo = tPag ? PAGO_NA_HORA.get(tPag) : undefined
  return [{
    parcela: 1,
    amountCents: nota.valorCents,
    dueOn: nota.emitidaEm,
    paidOn: metodo ? nota.emitidaEm : null,
    paymentMethod: metodo ?? (tPag === '15' ? 'boleto' : null),
    description: base,
    competenceOn,
  }]
}
