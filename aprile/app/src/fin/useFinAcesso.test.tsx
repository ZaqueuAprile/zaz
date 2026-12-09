// @vitest-environment jsdom
import { renderHook, waitFor } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'

const rpc = vi.hoisted(() => vi.fn())
vi.mock('../lib/supabase', () => ({ getSupabase: () => ({ rpc }) }))
import { useFinAcesso } from './useFinAcesso'

describe('useFinAcesso', () => {
  it('dona e suporte: tudo, sem pedido; outros: nada', () => {
    expect(renderHook(() => useFinAcesso('r1', 'dona')).result.current).toEqual({ carregando: false, ver: true, admin: true, socios: true })
    expect(renderHook(() => useFinAcesso('r1', 'suporte')).result.current.ver).toBe(true)
    expect(renderHook(() => useFinAcesso('r1', 'atendente')).result.current).toEqual({ carregando: false, ver: false, admin: false, socios: false })
    expect(rpc).not.toHaveBeenCalled()
  })
  it('gerente: carrega e usa fin_access', async () => {
    rpc.mockResolvedValue({ data: [{ ver: true, admin: false, socios: false }], error: null })
    const { result } = renderHook(() => useFinAcesso('r1', 'gerente'))
    expect(result.current.carregando).toBe(true)
    await waitFor(() => expect(result.current.carregando).toBe(false))
    expect(result.current.ver).toBe(true)
    expect(rpc).toHaveBeenCalledWith('fin_access', { rid: 'r1' })
  })
})
