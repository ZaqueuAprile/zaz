import { beforeEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({ log: [] as unknown[][], rpc: vi.fn() }))

function cadeia(nome: string) {
  const b: Record<string, unknown> = {}
  for (const m of ['select', 'eq', 'gte', 'order']) b[m] = (...a: unknown[]) => { h.log.push([nome, m, ...a]); return b }
  b.then = (res: (v: unknown) => unknown, rej: (e: unknown) => unknown) => Promise.resolve({ data: [], count: 4, error: null }).then(res, rej)
  return b
}
vi.mock('../lib/supabase', () => ({ getSupabase: () => ({ from: (n: string) => cadeia(n), rpc: (...a: unknown[]) => h.rpc(...a) }) }))

import { contarConferir, dispensarMensagem, filaConferir, mensagensBot } from './api'

beforeEach(() => {
  h.log = []
  h.rpc.mockReset().mockResolvedValue({ data: null, error: null })
})

describe('fila do bot', () => {
  it('filaConferir pede os a_conferir, do mais antigo ao mais novo', async () => {
    await filaConferir('r1')
    expect(h.log).toContainEqual(['fin_entries', 'eq', 'status', 'a_conferir'])
    expect(h.log).toContainEqual(['fin_entries', 'order', 'created_at', { ascending: true }])
  })
  it('mensagensBot filtra por restaurante e data', async () => {
    await mensagensBot('r1', '2026-11-09T00:00:00Z')
    expect(h.log).toContainEqual(['fin_bot_messages', 'eq', 'restaurant_id', 'r1'])
    expect(h.log).toContainEqual(['fin_bot_messages', 'gte', 'created_at', '2026-11-09T00:00:00Z'])
  })
  it('contarConferir devolve o total', async () => {
    expect((await contarConferir('r1')).data).toBe(4)
  })
  it('dispensarMensagem chama fin_bot_dismiss', async () => {
    await dispensarMensagem('m1')
    expect(h.rpc).toHaveBeenCalledWith('fin_bot_dismiss', { p_id: 'm1' })
  })
})
