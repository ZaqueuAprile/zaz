import { beforeEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({ log: [] as unknown[][], deleteError: null as unknown, upload: vi.fn() }))

function cadeia(nome: string) {
  const b: Record<string, unknown> = {}
  b.delete = () => {
    h.log.push([nome, 'delete'])
    return b
  }
  b.insert = (v: unknown) => {
    h.log.push([nome, 'insert', v])
    return Promise.resolve({ data: null, error: null })
  }
  b.eq = (c: string, v: unknown) => {
    h.log.push([nome, 'eq', c, v])
    return b
  }
  b.neq = (c: string, v: unknown) => {
    h.log.push([nome, 'neq', c, v])
    return b
  }
  b.then = (res: (v: unknown) => unknown, rej: (e: unknown) => unknown) =>
    Promise.resolve({ data: null, error: h.deleteError }).then(res, rej)
  return b
}
const sbFalso = { from: (n: string) => cadeia(n), storage: { from: (b: string) => ({ upload: (...a: unknown[]) => h.upload(b, ...a) }) } }
vi.mock('../lib/supabase', () => ({ getSupabase: () => sbFalso }))

import { enviarComprovante, mensagemErro, novaFolha, salvarVendaDia } from './api'

beforeEach(() => {
  h.log = []
  h.deleteError = null
  h.upload.mockReset().mockResolvedValue({ error: null })
})

const L = [{ payment_method: 'pix', channel: 'salao', amount_cents: 1000, orders: 2 }]

describe('salvarVendaDia', () => {
  it('apaga as linhas do dia (menos as importadas sem forma) e depois insere', async () => {
    const r = await salvarVendaDia('r1', '2026-07-03', L)
    expect(r.error).toBeNull()
    expect(h.log).toEqual([
      ['fin_sales_daily', 'delete'],
      ['fin_sales_daily', 'eq', 'restaurant_id', 'r1'],
      ['fin_sales_daily', 'eq', 'day', '2026-07-03'],
      ['fin_sales_daily', 'neq', 'payment_method', 'nao_informado'],
      ['fin_sales_daily', 'insert', [{ restaurant_id: 'r1', day: '2026-07-03', ...L[0] }]],
    ])
  })
  it('erro ao apagar não insere e é devolvido', async () => {
    h.deleteError = { code: 'FIN01', message: 'fechado' }
    const r = await salvarVendaDia('r1', '2026-07-03', L)
    expect(r.error).toEqual({ code: 'FIN01', message: 'fechado' })
    expect(h.log.some((x) => x[1] === 'insert')).toBe(false)
  })
})

describe('mensagemErro', () => {
  it('FIN01 e padrão', () => {
    expect(mensagemErro({ code: 'FIN01' })).toBe('Esse mês está fechado. Peça à dona para reabrir.')
    expect(mensagemErro({ code: 'FIN02' })).toBe('Escolha o sócio desse lançamento.')
    expect(mensagemErro({ code: 'x' })).toBe('Não foi possível salvar. Tente de novo.')
    expect(mensagemErro(null)).toBe('Não foi possível salvar. Tente de novo.')
  })
})

describe('enviarComprovante', () => {
  it('devolve o nome sem o bucket, com nome limpo e mês no fuso do restaurante', async () => {
    // 2026-08-01 02:00 UTC ainda é julho em America/Bahia (UTC-3)
    const arq = new File(['x'], 'nota fiscal ç#1.pdf', { type: 'application/pdf' })
    const r = await enviarComprovante('r1', arq, 'America/Bahia', new Date('2026-08-01T02:00:00Z'))
    expect(r.error).toBeNull()
    expect(r.data).toMatch(/^r1\/2026\/07\/[0-9a-f-]{36}-nota-fiscal---1\.pdf$/)
    expect(h.upload.mock.calls[0][0]).toBe('fin-comprovantes')
    expect(h.upload.mock.calls[0][1]).toBe(r.data)
  })
  it('erro do upload é devolvido sem caminho', async () => {
    h.upload.mockResolvedValue({ error: { message: 'x' } })
    const r = await enviarComprovante('r1', new File(['x'], 'a.pdf'))
    expect(r.data).toBeNull()
    expect(r.error?.message).toBe('x')
  })
})

describe('escritas da tela Configurar', () => {
  it('novaFolha grava como folha ativa e repassa partner_kind só quando informado', async () => {
    const base = { restaurant_id: 'r1', parent_id: 'c1', name: 'IPTU', dre_group: 'ocupacao', affects_cash: true, sort: 2 }
    await novaFolha(base)
    await novaFolha({ ...base, partner_kind: 'pro_labore' })
    const ins = h.log.filter((x) => x[1] === 'insert').map((x) => x[2])
    expect(ins[0]).toEqual({ level: 'folha', active: true, ...base })
    expect(ins[1]).toMatchObject({ partner_kind: 'pro_labore' })
  })
})
