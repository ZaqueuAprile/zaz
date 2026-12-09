// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({ calls: [] as unknown[][], rpc: vi.fn(), resp: {} as Record<string, unknown>, falha: {} as Record<string, unknown> }))

function tabela(t: string) {
  const b: Record<string, unknown> = {}
  for (const m of ['select', 'eq', 'order', 'insert', 'update', 'upsert', 'delete', 'maybeSingle'])
    b[m] = (...a: unknown[]) => { h.calls.push([t, m, ...a]); return b }
  b.then = (res: (v: unknown) => unknown, rej: (e: unknown) => unknown) =>
    Promise.resolve({ data: h.resp[t] ?? null, error: h.falha[t] ?? null }).then(res, rej)
  return b
}
vi.mock('../lib/supabase', () => ({ getSupabase: () => ({ from: tabela, rpc: (...a: unknown[]) => h.rpc(...a) }) }))

import { custos, desligar, itensSemInsumo, ligacoes, ligarItem, mensagemFicha, preparos, salvarLinhas, salvarPrecoManual } from './apiFicha'

beforeEach(() => { h.calls = []; h.resp = {}; h.falha = {}; h.rpc.mockReset(); h.rpc.mockResolvedValue({ data: [], error: null }) })

describe('apiFicha', () => {
  it('salvarPrecoManual faz upsert com origem manual e conflito na chave', async () => {
    await salvarPrecoManual('r1', 'i1', '2026-12-09', 4500)
    const c = h.calls.find((x) => x[1] === 'upsert')!
    expect(c[0]).toBe('fin_insumo_precos')
    expect(c[2]).toEqual({ restaurant_id: 'r1', insumo_id: 'i1', desde: '2026-12-09', preco_cents: 4500, origem: 'manual' })
    expect(c[3]).toEqual({ onConflict: 'insumo_id,desde,origem' })
  })

  it('salvarLinhas chama a RPC atômica', async () => {
    await salvarLinhas('r1', { menuItemId: 'm1' }, [{ insumoId: 'i1', quantidade: 200, fatorCorrecao: 1.1, ordem: 0 }])
    expect(h.rpc).toHaveBeenCalledWith('fin_salvar_receita', {
      rid: 'r1', p_menu_item: 'm1', p_preparo: null,
      p_linhas: [{ insumo_id: 'i1', componente_preparo_id: null, quantidade: 200, fator_correcao: 1.1, ordem: 0 }],
    })
  })

  it('salvarLinhas devolve o erro da RPC', async () => {
    h.rpc.mockResolvedValue({ data: null, error: { message: 'ciclo_preparo' } })
    const r = await salvarLinhas('r1', { preparoId: 'p1' }, [{ preparoId: 'p1', quantidade: 1, fatorCorrecao: 1, ordem: 0 }])
    expect(r.error?.message).toBe('ciclo_preparo')
  })

  it('preparos usa a dica de FK no embed das linhas', async () => {
    await preparos('r1')
    const sel = h.calls.find((x) => x[0] === 'fin_preparos' && x[1] === 'select')![2] as string
    expect(sel).toContain('fin_receita_linhas!fin_receita_linhas_preparo_fk(')
  })

  it('custos, itensSemInsumo e ligarItem chamam as RPCs', async () => {
    await custos('r1')
    await itensSemInsumo('r1')
    await ligarItem('r1', '111', 'A1', 'CX', null, null)
    await ligacoes('r1')
    expect(h.rpc).toHaveBeenCalledWith('fin_custo_fichas', { rid: 'r1' })
    expect(h.rpc).toHaveBeenCalledWith('fin_itens_sem_insumo', { rid: 'r1' })
    expect(h.rpc).toHaveBeenCalledWith('fin_ligar_item', { rid: 'r1', p_cnpj: '111', p_codigo: 'A1', p_unidade: 'CX', p_insumo: null, p_fator: null })
    expect(h.rpc).toHaveBeenCalledWith('fin_ligacoes', { rid: 'r1' })
  })

  it('ligacoes converte o fator para número', async () => {
    h.rpc.mockResolvedValue({ data: [{ emitente_cnpj: '1', emitente_nome: null, codigo: 'A', unidade_nota: 'CX', descricao: null, insumo_id: 'i1', insumo_nome: 'Ovo', fator: '12' }], error: null })
    expect((await ligacoes('r1')).data?.[0].fator).toBe(12)
  })

  it('desligar apaga a ligação pela chave (fornecedor, código, unidade)', async () => {
    await desligar('r1', { emitente_cnpj: '111', codigo: 'A1', unidade_nota: 'CX' })
    expect(h.calls.filter((x) => x[0] === 'fin_insumo_ligacoes').map((x) => x.slice(1))).toEqual([
      ['delete'], ['eq', 'restaurant_id', 'r1'], ['eq', 'emitente_cnpj', '111'], ['eq', 'codigo', 'A1'], ['eq', 'unidade_nota', 'CX'],
    ])
  })

  it('mensagemFicha traduz o ciclo', () => {
    expect(mensagemFicha({ message: 'ciclo_preparo' })).toBe('Um preparo não pode usar a si mesmo.')
    expect(mensagemFicha({ message: 'x' })).toBe('Não foi possível salvar. Tente de novo.')
    expect(mensagemFicha({ message: 'unidade_em_uso', code: '55006' })).toBe(
      'A unidade não pode mudar: este insumo já tem preço, receita ou ligação com nota. Crie outro insumo.')
  })
})
