// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({ calls: [] as unknown[][], rpc: vi.fn(), resp: {} as Record<string, unknown> }))
const confirmar = vi.fn(() => true)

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
const LIGACOES = [
  { emitente_cnpj: '111', emitente_nome: 'Atacado Sol', codigo: 'OV', unidade_nota: 'CX', descricao: 'OVO VERMELHO', insumo_id: 'i2', insumo_nome: 'Ovo', fator: 30 },
  { emitente_cnpj: '22333444000155', emitente_nome: null, codigo: 'GAS', unidade_nota: 'UN', descricao: null, insumo_id: null, insumo_nome: null, fator: null },
]

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date('2026-12-09T15:00:00Z'))
  h.calls = []
  h.resp = { fin_insumos: INSUMOS, fin_preparos: PREPAROS, itens: ITENS, ligacoes: LIGACOES }
  confirmar.mockReset()
  confirmar.mockReturnValue(true)
  vi.stubGlobal('confirm', confirmar)
  h.rpc.mockImplementation(async (nome: string) =>
    nome === 'fin_itens_sem_insumo' ? { data: h.resp.itens, error: null }
      : nome === 'fin_ligacoes' ? { data: h.resp.ligacoes, error: null }
      : nome === 'fin_custo_fichas' ? { data: [{ tipo: 'preparo', id: 'p1', nome: 'Massa', custo: 0.5, completo: true, faltando: null }], error: null }
        : { data: null, error: null })
})
afterEach(() => { cleanup(); vi.useRealTimers(); vi.unstubAllGlobals() })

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
    await waitFor(() => expect(h.rpc).toHaveBeenCalledWith('fin_ligar_item', { rid: 'r1', p_cnpj: '111', p_codigo: 'A1', p_unidade: 'CX', p_insumo: 'i2', p_fator: 12 }))
  })

  it('fator 0 bloqueia o botão', async () => {
    render(<Insumos rid="r1" timezone="America/Bahia" />)
    const s = await secao('Itens de notas sem insumo')
    fireEvent.click(await s.findByRole('button', { name: 'Ligar OVO BRANCO CX 12' }))
    fireEvent.change(screen.getByLabelText('Fator de OVO BRANCO CX 12'), { target: { value: '0' } })
    expect((screen.getByRole('button', { name: 'Confirmar ligação' }) as HTMLButtonElement).disabled).toBe(true)
  })

  it('Ignorar pede confirmação e chama fin_ligar_item com nulos e a unidade da nota', async () => {
    render(<Insumos rid="r1" timezone="America/Bahia" />)
    const s = await secao('Itens de notas sem insumo')
    fireEvent.click(await s.findByRole('button', { name: 'Ignorar Manteiga' }))
    expect(confirmar).toHaveBeenCalled()
    await waitFor(() => expect(h.rpc).toHaveBeenCalledWith('fin_ligar_item', { rid: 'r1', p_cnpj: '111', p_codigo: 'B2', p_unidade: 'KG', p_insumo: null, p_fator: null }))
  })

  it('Ignorar cancelado não chama nada', async () => {
    confirmar.mockReturnValue(false)
    render(<Insumos rid="r1" timezone="America/Bahia" />)
    const s = await secao('Itens de notas sem insumo')
    fireEvent.click(await s.findByRole('button', { name: 'Ignorar Manteiga' }))
    expect(confirmar).toHaveBeenCalled()
    expect(h.rpc).not.toHaveBeenCalledWith('fin_ligar_item', expect.anything())
  })

  it('o mesmo produto em duas unidades aparece duas vezes, cada um com sua unidade', async () => {
    h.resp.itens = [
      { emitente_cnpj: '111', emitente_nome: 'X', codigo: 'O', descricao: 'Ovo', unidade: 'CX', valor_unit_cents: 5400, emitida_em: '2026-12-03' },
      { emitente_cnpj: '111', emitente_nome: 'X', codigo: 'O', descricao: 'Ovo', unidade: 'UN', valor_unit_cents: 95, emitida_em: '2026-12-04' },
    ]
    render(<Insumos rid="r1" timezone="America/Bahia" />)
    const s = await secao('Itens de notas sem insumo')
    expect((await s.findAllByRole('button', { name: /^Ligar Ovo/ })).length).toBe(2)
    fireEvent.click(s.getByRole('button', { name: 'Ignorar Ovo (UN)' }))
    await waitFor(() => expect(h.rpc).toHaveBeenCalledWith('fin_ligar_item', { rid: 'r1', p_cnpj: '111', p_codigo: 'O', p_unidade: 'UN', p_insumo: null, p_fator: null }))
  })

  it('editar insumo existente não deixa trocar a unidade; novo insumo deixa', async () => {
    render(<Insumos rid="r1" timezone="America/Bahia" />)
    const s = await secao('Insumos')
    fireEvent.click(await s.findByRole('button', { name: 'Editar Ovo' }))
    expect((s.getByLabelText('Unidade do insumo') as HTMLSelectElement).disabled).toBe(true)
    expect(s.getByText('A unidade não muda depois de criado o insumo.')).toBeTruthy()
    fireEvent.click(s.getByRole('button', { name: 'Cancelar' }))
    fireEvent.click(s.getByRole('button', { name: 'Novo insumo' }))
    expect((s.getByLabelText('Unidade do insumo') as HTMLSelectElement).disabled).toBe(false)
  })

  it('lista as ligações com fornecedor (ou CNPJ), código, unidade, insumo ou ignorado e fator', async () => {
    render(<Insumos rid="r1" timezone="America/Bahia" />)
    const s = await secao('Ligações')
    const itens = await s.findAllByRole('listitem')
    expect(itens).toHaveLength(2)
    expect(itens[0].textContent).toContain('OVO VERMELHO')
    expect(itens[0].textContent).toContain('Atacado Sol · código OV · CX')
    expect(itens[0].textContent).toContain('Ovo · 1 CX = 30 un')
    expect(itens[1].textContent).toContain('22333444000155 · código GAS · UN')
    expect(itens[1].textContent).toContain('ignorado')
    expect(within(itens[1]).queryByRole('button', { name: /Alterar fator/ })).toBeNull()
  })

  it('Alterar fator chama fin_ligar_item com o mesmo insumo e o novo fator', async () => {
    render(<Insumos rid="r1" timezone="America/Bahia" />)
    const s = await secao('Ligações')
    fireEvent.click(await s.findByRole('button', { name: 'Alterar fator de OVO VERMELHO (CX)' }))
    const campo = s.getByLabelText('Novo fator de OVO VERMELHO (CX)') as HTMLInputElement
    expect(campo.value).toBe('30')
    fireEvent.change(campo, { target: { value: '0' } })
    expect((s.getByRole('button', { name: 'Salvar fator' }) as HTMLButtonElement).disabled).toBe(true)
    fireEvent.change(campo, { target: { value: '12,5' } })
    fireEvent.click(s.getByRole('button', { name: 'Salvar fator' }))
    await waitFor(() => expect(h.rpc).toHaveBeenCalledWith('fin_ligar_item', { rid: 'r1', p_cnpj: '111', p_codigo: 'OV', p_unidade: 'CX', p_insumo: 'i2', p_fator: 12.5 }))
  })

  it('Desligar pede confirmação e apaga a ligação', async () => {
    render(<Insumos rid="r1" timezone="America/Bahia" />)
    const s = await secao('Ligações')
    fireEvent.click(await s.findByRole('button', { name: 'Desligar GAS (UN)' }))
    expect(confirmar).toHaveBeenCalled()
    await waitFor(() => expect(h.calls.some((c) => c[0] === 'fin_insumo_ligacoes' && c[1] === 'delete')).toBe(true))
    expect(h.calls.filter((c) => c[0] === 'fin_insumo_ligacoes' && c[1] === 'eq').map((c) => c.slice(2))).toEqual([
      ['restaurant_id', 'r1'], ['emitente_cnpj', '22333444000155'], ['codigo', 'GAS'], ['unidade_nota', 'UN'],
    ])
  })

  it('Desligar cancelado não apaga', async () => {
    confirmar.mockReturnValue(false)
    render(<Insumos rid="r1" timezone="America/Bahia" />)
    const s = await secao('Ligações')
    fireEvent.click(await s.findByRole('button', { name: 'Desligar GAS (UN)' }))
    expect(h.calls.some((c) => c[0] === 'fin_insumo_ligacoes')).toBe(false)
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
    await waitFor(() => expect(h.rpc).toHaveBeenCalledWith('fin_ligar_item', { rid: 'r1', p_cnpj: '111', p_codigo: 'B2', p_unidade: 'KG', p_insumo: 'novo', p_fator: 1 }))
    expect(h.calls.find((c) => c[0] === 'fin_insumos' && c[1] === 'insert')![2]).toEqual({ restaurant_id: 'r1', nome: 'Manteiga', unidade: 'kg', ativo: true })
  })

  describe('sugestões pela nota', () => {
    const AZEITE = { emitente_cnpj: '222', emitente_nome: 'OESA', codigo: 'AZ', descricao: 'AZEITE OLIVA EXT VIRG 5,05L LA PASTINA', unidade: 'UN', valor_unit_cents: 39899, emitida_em: '2026-12-08', ncm: '15092000' }
    const CALCA = { emitente_cnpj: '333', emitente_nome: 'MH Uniformes', codigo: 'CL', descricao: 'CALCA SARUEL VERDE', unidade: 'UN', valor_unit_cents: 154000, emitida_em: '2026-12-05', ncm: '61099000' }
    const OVOS = { emitente_cnpj: '444', emitente_nome: 'Granja', codigo: 'OV', descricao: 'OVOS DE GALINHA', unidade: 'CT', valor_unit_cents: 5682, emitida_em: '2026-12-05', ncm: '04072100' }

    it('Ligar já vem preenchido: insumo novo em L com fator 5,05 e a conta', async () => {
      h.resp.itens = [AZEITE]
      render(<Insumos rid="r1" timezone="America/Bahia" />)
      const s = await secao('Itens de notas sem insumo')
      const nome = AZEITE.descricao
      fireEvent.click(await s.findByRole('button', { name: `Ligar ${nome}` }))
      expect((screen.getByLabelText(`Insumo de ${nome}`) as HTMLSelectElement).value).toBe('__novo')
      expect((screen.getByLabelText('Nome do novo insumo') as HTMLInputElement).value).toBe('Azeite oliva ext virg 5,05l la pastina')
      expect((screen.getByLabelText('Unidade do novo insumo') as HTMLSelectElement).value).toBe('L')
      expect((screen.getByLabelText(`Fator de ${nome}`) as HTMLInputElement).value).toBe('5,05')
      expect(screen.getByText('1 UN = 5,05 L → R$ 79,01 por L')).toBeTruthy()
      fireEvent.click(screen.getByRole('button', { name: 'Confirmar ligação' }))
      await waitFor(() => expect(h.rpc).toHaveBeenCalledWith('fin_ligar_item', { rid: 'r1', p_cnpj: '222', p_codigo: 'AZ', p_unidade: 'UN', p_insumo: 'novo', p_fator: 5.05 }))
    })

    it('cada item mostra a sugestão antes de abrir', async () => {
      h.resp.itens = [AZEITE, CALCA, OVOS]
      render(<Insumos rid="r1" timezone="America/Bahia" />)
      const s = await secao('Itens de notas sem insumo')
      expect(await s.findByText('Sugestão: criar Azeite oliva ext virg 5,05l la pastina · 1 UN = 5,05 L')).toBeTruthy()
      expect(s.getByText('Sugestão: ignorar (não é comida nem bebida)')).toBeTruthy()
      expect(s.getByText('Sugestão: Ovos de galinha em un · confira quantas vêm em 1 CT')).toBeTruthy()
    })

    it('Aplicar sugestões seguras liga e ignora de uma vez, sem mexer no que precisa conferir', async () => {
      h.resp.itens = [AZEITE, CALCA, OVOS]
      render(<Insumos rid="r1" timezone="America/Bahia" />)
      const s = await secao('Itens de notas sem insumo')
      fireEvent.click(await s.findByRole('button', { name: 'Aplicar sugestões seguras (2)' }))
      await waitFor(() => expect(h.rpc).toHaveBeenCalledWith('fin_ligar_item', { rid: 'r1', p_cnpj: '333', p_codigo: 'CL', p_unidade: 'UN', p_insumo: null, p_fator: null }))
      expect(confirmar).toHaveBeenCalledTimes(1)
      expect(h.rpc).toHaveBeenCalledWith('fin_ligar_item', { rid: 'r1', p_cnpj: '222', p_codigo: 'AZ', p_unidade: 'UN', p_insumo: 'novo', p_fator: 5.05 })
      expect(h.rpc.mock.calls.filter((c) => c[0] === 'fin_ligar_item' && (c[1] as { p_codigo: string }).p_codigo === 'OV')).toEqual([])
      expect(h.calls.find((c) => c[0] === 'fin_insumos' && c[1] === 'insert')![2]).toEqual({ restaurant_id: 'r1', nome: 'Azeite oliva ext virg 5,05l la pastina', unidade: 'L', ativo: true })
      expect(await screen.findByText('2 itens resolvidos.')).toBeTruthy()
    })

    it('Aplicar sugestões cancelado não faz nada; sem sugestão segura o botão não aparece', async () => {
      confirmar.mockReturnValue(false)
      h.resp.itens = [AZEITE, OVOS]
      render(<Insumos rid="r1" timezone="America/Bahia" />)
      const s = await secao('Itens de notas sem insumo')
      fireEvent.click(await s.findByRole('button', { name: 'Aplicar sugestões seguras (1)' }))
      expect(h.rpc.mock.calls.filter((c) => c[0] === 'fin_ligar_item')).toEqual([])
      cleanup()
      h.resp.itens = [OVOS]
      render(<Insumos rid="r1" timezone="America/Bahia" />)
      const s2 = await secao('Itens de notas sem insumo')
      await s2.findByText('OVOS DE GALINHA')
      expect(s2.queryByRole('button', { name: /Aplicar sugestões/ })).toBeNull()
    })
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
