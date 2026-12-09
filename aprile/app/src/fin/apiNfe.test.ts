// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({ invoke: vi.fn(), rpc: vi.fn() }))
vi.mock('../lib/supabase', () => ({
  getSupabase: () => ({ functions: { invoke: (...a: unknown[]) => h.invoke(...a) }, rpc: (...a: unknown[]) => h.rpc(...a) }),
}))

import { enviarCertificado, enviarXmls, removerCertificado, statusCertificado } from './apiNfe'

beforeEach(() => {
  h.invoke.mockReset()
  h.rpc.mockReset()
})

describe('apiNfe', () => {
  it('enviarXmls lê o texto dos arquivos e chama fin-nfe-xml', async () => {
    h.invoke.mockResolvedValue({ data: { resultados: [{ nome: 'a.xml', texto: 'Lançada' }] }, error: null })
    const r = await enviarXmls('r1', [new File(['<nfe/>'], 'a.xml', { type: 'text/xml' })])
    expect(h.invoke).toHaveBeenCalledWith('fin-nfe-xml', { body: { restaurantId: 'r1', arquivos: [{ nome: 'a.xml', xml: '<nfe/>' }] } })
    expect(r.data).toEqual([{ nome: 'a.xml', texto: 'Lançada' }])
  })

  it('enviarXmls recusa mais de 50 arquivos sem chamar a função', async () => {
    const files = Array.from({ length: 51 }, (_, i) => new File(['x'], `${i}.xml`))
    const r = await enviarXmls('r1', files)
    expect(h.invoke).not.toHaveBeenCalled()
    expect(r.error?.message).toBe('No máximo 50 arquivos por vez.')
  })

  it('enviarCertificado manda o pfx em base64 e a senha', async () => {
    h.invoke.mockResolvedValue({ data: { cnpj: '11222333000181', titular: 'Casa Teste', validoAte: '2027-03-01' }, error: null })
    const r = await enviarCertificado('r1', new File([new Uint8Array([1, 2, 3])], 'c.pfx'), 'segredo')
    expect(h.invoke).toHaveBeenCalledWith('fin-nfe-certificado', { body: { restaurantId: 'r1', acao: 'enviar', pfxBase64: 'AQID', senha: 'segredo' } })
    expect(r.data?.titular).toBe('Casa Teste')
  })

  it('enviarCertificado devolve o motivo da recusa', async () => {
    h.invoke.mockResolvedValue({ data: null, error: { context: { json: async () => ({ erro: 'Senha incorreta' }) } } })
    const r = await enviarCertificado('r1', new File(['x'], 'c.pfx'), 'errada')
    expect(r.error?.message).toBe('Senha incorreta')
  })

  it('removerCertificado chama a função com acao remover', async () => {
    h.invoke.mockResolvedValue({ data: { ok: true }, error: null })
    await removerCertificado('r1')
    expect(h.invoke).toHaveBeenCalledWith('fin-nfe-certificado', { body: { restaurantId: 'r1', acao: 'remover' } })
  })

  it('statusCertificado devolve a linha única', async () => {
    h.rpc.mockResolvedValue({ data: [{ cnpj: null, titular: null, valido_ate: null, ultima_em: null, proxima_em: null, ultimo_status: null, ultimo_erro: null, notas_ultima: 0 }], error: null })
    const r = await statusCertificado('r1')
    expect(h.rpc).toHaveBeenCalledWith('fin_nfe_cert_status', { rid: 'r1' })
    expect(r.data?.cnpj).toBeNull()
  })
})
