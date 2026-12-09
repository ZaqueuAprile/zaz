import { describe, expect, it } from 'vitest'
import { matriz, precoVigente } from './cardapio.ts'

describe('precoVigente', () => {
  const p = [
    { since: '2026-01-01', price_cents: 3000, cost_cents: 1000 },
    { since: '2026-06-01', price_cents: 3500, cost_cents: null },
  ]
  it('usa o último que começou até o dia', () => {
    expect(precoVigente(p, '2026-05-31')?.price_cents).toBe(3000)
    expect(precoVigente(p, '2026-06-01')?.price_cents).toBe(3500)
    expect(precoVigente(p, '2025-12-31')).toBeNull()
  })
})

describe('matriz', () => {
  const itens = [
    { id: 'a', category: 'massas', price: 5000, cost: 1000, quantity: 100 }, // margem 4000, popular
    { id: 'b', category: 'massas', price: 3000, cost: 2000, quantity: 80 }, // margem 1000, popular
    { id: 'c', category: 'massas', price: 6000, cost: 1000, quantity: 5 }, // margem 5000, rara
    { id: 'd', category: 'massas', price: 2000, cost: 1500, quantity: 5 }, // margem 500, rara
    { id: 'e', category: 'massas', price: 4000, cost: null, quantity: 50 },
  ]
  const r = Object.fromEntries(matriz(itens).map((x) => [x.id, x]))
  it('um por quadrante', () => {
    expect(r.a.classe).toBe('estrela')
    expect(r.b.classe).toBe('burro_de_carga')
    expect(r.c.classe).toBe('quebra_cabeca')
    expect(r.d.classe).toBe('cao')
  })
  it('sem custo fica de fora das médias', () => {
    expect(r.e.classe).toBe('sem_custo')
    expect(r.e.cmvPct).toBeNull()
    expect(r.e.margem).toBeNull()
    expect(r.a.cmvPct).toBeCloseTo(0.2)
    expect(r.a.margem).toBe(4000)
    expect(r.a.participacao).toBeCloseTo(100 / 240)
    expect(r.e.participacao).toBeCloseTo(50 / 240)
  })
  it('categorias são independentes', () => {
    const m = matriz([
      { id: 'x', category: 'A', price: 100, cost: 10, quantity: 1 },
      { id: 'y', category: 'B', price: 100, cost: 10, quantity: 0 },
    ])
    expect(m[0].classe).toBe('estrela')
    expect(m[1].classe).toBe('quebra_cabeca')
  })
})
