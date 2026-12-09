import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { parcelasDaNota } from './lancamentos.ts'
import { lerDocumento, type Nota } from './xml.ts'

const nota = (nome: string): Nota => {
  const d = lerDocumento(readFileSync(new URL(`./fixtures/${nome}`, import.meta.url), 'utf8'))
  if (d.tipo !== 'nfe') throw new Error('fixture não é NF-e')
  return d.nota
}

describe('parcelasDaNota', () => {
  it('uma parcela por duplicata, a pagar, boleto, soma pode diferir de vNF', () => {
    const p = parcelasDaNota(nota('com-duplicatas.xml'))
    expect(p).toEqual([
      { parcela: 1, amountCents: 12000, dueOn: '2026-12-20', paidOn: null, paymentMethod: 'boleto', description: 'NF 1234 — Distribuidora Teste (1/3)', competenceOn: '2026-11-20' },
      { parcela: 2, amountCents: 11500, dueOn: '2027-01-20', paidOn: null, paymentMethod: 'boleto', description: 'NF 1234 — Distribuidora Teste (2/3)', competenceOn: '2026-11-20' },
      { parcela: 3, amountCents: 11000, dueOn: '2027-02-20', paidOn: null, paymentMethod: 'boleto', description: 'NF 1234 — Distribuidora Teste (3/3)', competenceOn: '2026-11-20' },
    ])
  })

  it('uma só duplicata: descrição sem (1/1)', () => {
    const base = nota('com-duplicatas.xml')
    const [p, ...resto] = parcelasDaNota({ ...base, duplicatas: [base.duplicatas[0]] })
    expect(resto).toEqual([])
    expect(p.description).toBe('NF 1234 — Distribuidora Teste')
  })

  it('tPag como constructor/toString não casa', () => {
    const base = nota('pix-avista.xml')
    expect(parcelasDaNota({ ...base, pagamentos: ['constructor'] })[0]).toMatchObject({ paymentMethod: null, paidOn: null })
    expect(parcelasDaNota({ ...base, pagamentos: ['toString'] })[0]).toMatchObject({ paymentMethod: null, paidOn: null })
  })

  it('pix: uma parcela paga na emissão, descrição sem (i/n)', () => {
    expect(parcelasDaNota(nota('pix-avista.xml'))).toEqual([
      { parcela: 1, amountCents: 30000, dueOn: '2026-11-21', paidOn: '2026-11-21', paymentMethod: 'pix', description: 'NF 1235 — Distribuidora Teste LTDA', competenceOn: '2026-11-21' },
    ])
  })

  it('sem pagamento (90): a pagar, vence na emissão, sem forma', () => {
    expect(parcelasDaNota(nota('sem-pag.xml'))).toEqual([
      { parcela: 1, amountCents: 30000, dueOn: '2026-11-22', paidOn: null, paymentMethod: null, description: 'NF 1236 — Distribuidora Teste LTDA', competenceOn: '2026-11-22' },
    ])
  })

  it('cartão de crédito (03): cartao_pj, pago', () => {
    const [p] = parcelasDaNota(nota('cartao.xml'))
    expect(p.paymentMethod).toBe('cartao_pj')
    expect(p.paidOn).toBe('2026-11-23')
  })

  it('sem pag no XML: a pagar na emissão', () => {
    const [p] = parcelasDaNota(nota('nfe-sem-proc.xml'))
    expect(p).toMatchObject({ paidOn: null, paymentMethod: null, dueOn: '2026-11-24', amountCents: 30000 })
  })

  it('tabela de tPag sem duplicatas', () => {
    const base = nota('pix-avista.xml')
    const por = (t: string[]) => parcelasDaNota({ ...base, pagamentos: t })[0]
    expect(por(['01'])).toMatchObject({ paymentMethod: 'dinheiro', paidOn: '2026-11-21' })
    expect(por(['04'])).toMatchObject({ paymentMethod: 'debito', paidOn: '2026-11-21' })
    expect(por(['16'])).toMatchObject({ paymentMethod: 'transferencia', paidOn: '2026-11-21' })
    expect(por(['18'])).toMatchObject({ paymentMethod: 'transferencia', paidOn: '2026-11-21' })
    expect(por(['15'])).toMatchObject({ paymentMethod: 'boleto', paidOn: null, dueOn: '2026-11-21' })
    expect(por(['99'])).toMatchObject({ paymentMethod: null, paidOn: null })
    expect(por([])).toMatchObject({ paymentMethod: null, paidOn: null })
  })

  it('com vários detPag usa o primeiro que não é 90', () => {
    const base = nota('pix-avista.xml')
    expect(parcelasDaNota({ ...base, pagamentos: ['90', '03'] })[0].paymentMethod).toBe('cartao_pj')
    expect(parcelasDaNota({ ...base, pagamentos: ['90', '90'] })[0]).toMatchObject({ paymentMethod: null, paidOn: null })
  })
})
