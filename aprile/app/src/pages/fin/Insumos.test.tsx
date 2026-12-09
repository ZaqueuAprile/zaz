// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({ calls: [] as unknown[][], rpc: vi.fn(), resp: {} as Record<string, unknown> }))

function tabela(t: string) {
  const b: Record<string, unknown> = {}
  let isInsert = false
  for (const m of ['select', 'eq', 'order', 'insert', 'update', 'upsert', 'delete', 'maybeSingle'])
    b[m] = (...a: unknown[]) => { if (m === 'insert') isInsert = true; h.calls.push([t, m, ...a]); return b }
  b.then = (res: (v: unknown) => unknown, rej: (e: unknown) => unknown) => {
    return Promise.resolve({ data: isInsert && t === 'fin_insumos' ? { id: 'novo' } : h.resp[t] ?? null, error: null }).then(res, rej)
  }
  return b
}
vi.mock('../../lib/supabase', () => ({ getSupabase: () => ({ from: tabela, rpc: (...a: unknown[]) => h.rpc(...a) }) }))

import Insumos from './Insumos'

const INSUMOS = [
  {
    id: 'i1', nome: 'Farinha de trigo', unidade: 'kg', ativo: true,
    fin_insumo_precos: [
      { desde: '2026-12-05', preco_cents: 500, origem: 'nota', nfe_item_id: 'n1', fin_nfe_itens: { fin_nfe: { emitente_nome: 'Moinho' } } },
      { desde: '2026-11-01', preco_cents: 400, origem: 'manual', nfe_item_id: null, fin_nfe_itens: null },
    ],
  },
  { id: 'i2', nome: 'Ovo', unidade: 'un', ativo: true, fin_insumo_precos: [] },
]
const PREPAROS = [{ id: 'p1', nome: 'Massa', rendimento: 1000, unidade_rendimento: 'g', ativo: true, fin_receita_linhas: [] }]
const ITENS = [
  { emitente_cnpj: '111', emitente_nome: 'Atacado Sol', codigo: 'A1', descricao: 'OVO BRANCO CX 12', unidade: 'CX', valor_unit_cents: 5400, emitida_em: '2026-12-03' },
  { emitente_cnpj: '111', emitente_nome: 'Atacado Sol', codigo: 'B2', descricao: 'Manteiga', unidade: 'KG', valor_unit_cents: 4000, emitida_em: '2026-12-03' },
]

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date('2026-12-09T15:00:00Z'))
  h.calls = []
  h.resp = { fin_insumos: INSUMOS, fin_preparos: PREPAROS, itens: ITENS }
  h.rpc.mockImplementation(async (nome: string) =>
    nome === 'fin_itens_sem_insumo' ? { data: h.resp.itens, error: null }
      : nome === 'fin_custo_fichas' ? { data: [{ tipo: 'preparo', id: 'p1', nome: 'Massa', custo: 0.5, completo: true, faltando: null }], error: null }
        : { data: null, error: null })
})
afterEach(() => { cleanup(); vi.useRealTimers() })

const secao = async (n: string) => within(await screen.findByRole('region', { name: n }))

describe('Insumos', () => {
  it('lista o preço vigente, a origem e a variação', async () => {
    render(<Insumos rid="r1" timezone="America/Bahia" />)
    const s = await secao('Insumos')
    expect(await s.findByText('R$ 5,00 por kg')).toBeTruthy()
    expect(s.getByText('nota de Moinho em 05/12')).toBeTruthy()
    expect(s.getByText('+25,0%')).toBeTruthy()
    expect(s.getByText('sem preço')).toBeTruthy()
  })

  it('registrar preço grava upsert manual com a data de hoje', async () => {
    render(<Insumos rid="r1" timezone="America/Bahia" />)
    const s = await secao('Insumos')
    fireEvent.click(await s.findByRole('button', { name: 'Registrar preço de Ovo' }))
    fireEvent.change(screen.getByLabelText('Preço de Ovo (R$ por un)'), { target: { value: '0,90' } })
    fireEvent.click(screen.getByRole('button', { name: 'Salvar preço de Ovo' }))
    await waitFor(() => expect(h.calls.some((c) => c[1] === 'upsert')).toBe(true))
    const c = h.calls.find((x) => x[1] === 'upsert')!
    expect(c[2]).toEqual({ restaurant_id: 'r1', insumo_id: 'i2', desde: '2026-12-09', preco_cents: 90, origem: 'manual' })
  })

  it('Ligar com fator 12 mostra a conta e chama fin_ligar_item', async () => {
    render(<Insumos rid="r1" timezone="America/Bahia" />)
    const s = await secao('Itens de notas sem insumo')
    fireEvent.click(await s.findByRole('button', { name: 'Ligar OVO BRANCO CX 12' }))
    expect((screen.getByLabelText('Insumo de OVO BRANCO CX 12') as HTMLSelectElement).value).toBe('i2') // sugerido pelo nome
    fireEvent.change(screen.getByLabelText('Fator de OVO BRANCO CX 12'), { target: { value: '12' } })
    expect(screen.getByText('1 CX = 12 un → R$ 4,50 por un')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Confirmar ligação' }))
    await waitFor(() => expect(h.rpc).toHaveBeenCalledWith('fin_ligar_item', { rid: 'r1', p_cnpj: '111', p_codigo: 'A1', p_insumo: 'i2', p_fator: 12 }))
  })

  it('fator 0 bloqueia o botão', async () => {
    render(<Insumos rid="r1" timezone="America/Bahia" />)
    const s = await secao('Itens de notas sem insumo')
    fireEvent.click(await s.findByRole('button', { name: 'Ligar OVO BRANCO CX 12' }))
    fireEvent.change(screen.getByLabelText('Fator de OVO BRANCO CX 12'), { target: { value: '0' } })
    expect((screen.getByRole('button', { name: 'Confirmar ligação' }) as HTMLButtonElement).disabled).toBe(true)
  })

  it('Ignorar chama fin_ligar_item com nulos', async () => {
    render(<Insumos rid="r1" timezone="America/Bahia" />)
    const s = await secao('Itens de notas sem insumo')
    fireEvent.click(await s.findByRole('button', { name: 'Ignorar Manteiga' }))
    await waitFor(() => expect(h.rpc).toHaveBeenCalledWith('fin_ligar_item', { rid: 'r1', p_cnpj: '111', p_codigo: 'B2', p_insumo: null, p_fator: null }))
  })

  it('Criar insumo pré-preenche nome e unidade (KG) e liga ao novo insumo', async () => {
    render(<Insumos rid="r1" timezone="America/Bahia" />)
    const s = await secao('Itens de notas sem insumo')
    fireEvent.click(await s.findByRole('button', { name: 'Ligar Manteiga' }))
    fireEvent.change(screen.getByLabelText('Insumo de Manteiga'), { target: { value: '__novo' } })
    expect((screen.getByLabelText('Nome do novo insumo') as HTMLInputElement).value).toBe('Manteiga')
    expect((screen.getByLabelText('Unidade do novo insumo') as HTMLSelectElement).value).toBe('kg')
    fireEvent.change(screen.getByLabelText('Fator de Manteiga'), { target: { value: '1' } })
    fireEvent.click(screen.getByRole('button', { name: 'Confirmar ligação' }))
    await waitFor(() => expect(h.rpc).toHaveBeenCalledWith('fin_ligar_item', { rid: 'r1', p_cnpj: '111', p_codigo: 'B2', p_insumo: 'novo', p_fator: 1 }))
    expect(h.calls.find((c) => c[0] === 'fin_insumos' && c[1] === 'insert')![2]).toEqual({ restaurant_id: 'r1', nome: 'Manteiga', unidade: 'kg', ativo: true })
  })

  it('fator vazio bloqueia o botão', async () => {
    render(<Insumos rid="r1" timezone="America/Bahia" />)
    const s = await secao('Itens de notas sem insumo')
    fireEvent.click(await s.findByRole('button', { name: 'Ligar OVO BRANCO CX 12' }))
    expect((screen.getByRole('button', { name: 'Confirmar ligação' }) as HTMLButtonElement).disabled).toBe(true)
  })

  it('Criar insumo pré-preenche L e UN', async () => {
    h.resp.itens = [
      { emitente_cnpj: '111', emitente_nome: 'X', codigo: 'L1', descricao: 'Leite', unidade: 'l', valor_unit_cents: 500, emitida_em: '2026-12-03' },
      { emitente_cnpj: '111', emitente_nome: 'X', codigo: 'U1', descricao: 'Pão', unidade: 'Un', valor_unit_cents: 100, emitida_em: '2026-12-03' },
    ]
    render(<Insumos rid="r1" timezone="America/Bahia" />)
    const s = await secao('Itens de notas sem insumo')
    fireEvent.click(await s.findByRole('button', { name: 'Ligar Leite' }))
    fireEvent.change(screen.getByLabelText('Insumo de Leite'), { target: { value: '__novo' } })
    expect((screen.getByLabelText('Unidade do novo insumo') as HTMLSelectElement).value).toBe('L')
    fireEvent.click(screen.getByRole('button', { name: 'Cancelar' }))
    fireEvent.click(screen.getByRole('button', { name: 'Ligar Pão' }))
    fireEvent.change(screen.getByLabelText('Insumo de Pão'), { target: { value: '__novo' } })
    expect((screen.getByLabelText('Unidade do novo insumo') as HTMLSelectElement).value).toBe('un')
  })

  it('se a ligação falha depois de criar o insumo, recarrega e não cria de novo', async () => {
    render(<Insumos rid="r1" timezone="America/Bahia" />)
    const s = await secao('Itens de notas sem insumo')
    fireEvent.click(await s.findByRole('button', { name: 'Ligar Manteiga' }))
    fireEvent.change(screen.getByLabelText('Insumo de Manteiga'), { target: { value: '__novo' } })
    fireEvent.change(screen.getByLabelText('Fator de Manteiga'), { target: { value: '1' } })
    const antes = h.calls.filter((c) => c[0] === 'fin_insumos' && c[1] === 'select').length
    h.rpc.mockImplementation(async (nome: string) =>
      nome === 'fin_ligar_item' ? { data: null, error: { message: 'x' } }
        : nome === 'fin_itens_sem_insumo' ? { data: ITENS, error: null } : { data: [], error: null })
    h.resp.fin_insumos = [...INSUMOS, { id: 'novo', nome: 'Manteiga', unidade: 'kg', ativo: true, fin_insumo_precos: [] }]
    fireEvent.click(screen.getByRole('button', { name: 'Confirmar ligação' }))
    await waitFor(() => expect(h.calls.filter((c) => c[0] === 'fin_insumos' && c[1] === 'select').length).toBeGreaterThan(antes))
    const s2 = await secao('Itens de notas sem insumo')
    fireEvent.click(await s2.findByRole('button', { name: 'Ligar Manteiga' }))
    expect((screen.getByLabelText('Insumo de Manteiga') as HTMLSelectElement).value).toBe('novo')
    expect(h.calls.filter((c) => c[0] === 'fin_insumos' && c[1] === 'insert').length).toBe(1)
  })

  it('lista preparos com custo e o editor não oferece o próprio preparo', async () => {
    render(<Insumos rid="r1" timezone="America/Bahia" />)
    const s = await secao('Preparos')
    expect(await s.findByText('R$ 5,00 por kg')).toBeTruthy() // 0,5 centavo por g
    fireEvent.click(s.getByRole('button', { name: 'Editar Massa' }))
    fireEvent.change(screen.getByLabelText('Buscar insumo ou preparo'), { target: { value: 'mass' } })
    expect(screen.queryByRole('button', { name: /Adicionar Massa/ })).toBeNull()
  })
})
