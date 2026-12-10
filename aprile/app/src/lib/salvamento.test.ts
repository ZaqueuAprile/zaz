import { describe, expect, it, vi } from 'vitest'
import { criarSalvamento, ehGravacao, fetchComSalvamento } from './salvamento'

const U = 'https://x.supabase.co'

describe('ehGravacao', () => {
  it('escrita em tabela conta; leitura não', () => {
    expect(ehGravacao(`${U}/rest/v1/fin_entries`, 'POST')).toBe(true)
    expect(ehGravacao(`${U}/rest/v1/fin_entries?id=eq.1`, 'PATCH')).toBe(true)
    expect(ehGravacao(`${U}/rest/v1/fin_entries?id=eq.1`, 'DELETE')).toBe(true)
    expect(ehGravacao(`${U}/rest/v1/fin_entries?select=*`, 'GET')).toBe(false)
    expect(ehGravacao(`${U}/rest/v1/fin_entries`, 'HEAD')).toBe(false)
  })
  it('rpc só conta quando grava; consultas e o automático de recorrências não', () => {
    expect(ehGravacao(`${U}/rest/v1/rpc/fin_salvar_receita`, 'POST')).toBe(true)
    expect(ehGravacao(`${U}/rest/v1/rpc/fin_close_month`, 'POST')).toBe(true)
    expect(ehGravacao(`${U}/rest/v1/rpc/fin_month_totals`, 'POST')).toBe(false)
    expect(ehGravacao(`${U}/rest/v1/rpc/fin_ensure_recurring`, 'POST')).toBe(false)
    expect(ehGravacao(`${U}/rest/v1/rpc/fin_saipos_previa`, 'POST')).toBe(false)
  })
  it('funções que gravam contam; login e sessão não', () => {
    expect(ehGravacao(`${U}/functions/v1/fin-nfe-xml`, 'POST')).toBe(true)
    expect(ehGravacao(`${U}/functions/v1/staff-admin`, 'POST')).toBe(true)
    expect(ehGravacao(`${U}/functions/v1/staff-pin-login`, 'POST')).toBe(false)
    expect(ehGravacao(`${U}/auth/v1/token?grant_type=refresh_token`, 'POST')).toBe(false)
  })
})

describe('criarSalvamento', () => {
  it('salvando enquanto há gravação pendente; depois guarda a hora do último salvo', () => {
    const s = criarSalvamento(() => new Date('2026-12-10T17:32:00Z'))
    const visto = vi.fn()
    s.assinar(visto)
    const fim1 = s.iniciar()
    const fim2 = s.iniciar()
    expect(s.estado()).toMatchObject({ pendentes: 2, erro: false, ultimo: null })
    fim1(true)
    expect(s.estado().pendentes).toBe(1)
    fim2(true)
    expect(s.estado()).toMatchObject({ pendentes: 0, erro: false, ultimo: new Date('2026-12-10T17:32:00Z') })
    expect(visto).toHaveBeenCalledTimes(4)
  })
  it('falha fica marcada até a próxima gravação dar certo', () => {
    const s = criarSalvamento()
    s.iniciar()(false)
    expect(s.estado()).toMatchObject({ pendentes: 0, erro: true, ultimo: null })
    s.iniciar()(true)
    expect(s.estado().erro).toBe(false)
  })
})

describe('fetchComSalvamento', () => {
  it('marca a gravação pelo status da resposta e não mexe em leituras', async () => {
    const s = criarSalvamento()
    const base = vi.fn(async () => new Response(null, { status: 403 }))
    const f = fetchComSalvamento(base as unknown as typeof fetch, s)
    await f(`${U}/rest/v1/fin_entries?select=*`)
    expect(s.estado()).toMatchObject({ erro: false, ultimo: null })
    await f(`${U}/rest/v1/fin_entries`, { method: 'POST' })
    expect(s.estado()).toMatchObject({ pendentes: 0, erro: true })
  })
  it('falha de rede marca erro e repassa o erro', async () => {
    const s = criarSalvamento()
    const f = fetchComSalvamento((async () => { throw new TypeError('offline') }) as unknown as typeof fetch, s)
    await expect(f(new Request(`${U}/rest/v1/fin_entries`, { method: 'PATCH' }))).rejects.toThrow('offline')
    expect(s.estado()).toMatchObject({ pendentes: 0, erro: true })
  })
})
