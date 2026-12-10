// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({
  vendas: [] as Record<string, unknown>[],
  upsert: vi.fn(),
  erro: false,
  custos: [] as Record<string, unknown>[],
  custosErro: false,
  salvarLinhas: vi.fn(),
  insert: vi.fn(),
  insertErro: false,
  semPreco: false,
  insumos: [] as Record<string, unknown>[],
}))
const FARINHA = { id: 'i1', nome: 'Farinha', unidade: 'kg', ativo: true, precos: [{ desde: '2026-01-01', preco_cents: 500, origem: 'manual', nfe_item_id: null, fornecedor: null }] }

const P = (price: number, cost: number | null) => [{ item_id: 'x', since: '2026-01-01', price_cents: price, cost_cents: cost }]
const ITENS = [
  { id: 'a', name: 'Estrela1', category: 'massas', menu_item_prices: P(5000, 1000) },
  { id: 'b', name: 'Burro1', category: 'massas', menu_item_prices: P(3000, 2000) },
  { id: 'c', name: 'Quebra1', category: 'massas', menu_item_prices: P(6000, 1000) },
  { id: 'd', name: 'Cao1', category: 'massas', menu_item_prices: P(2000, 1500) },
  { id: 'e', name: 'Semcusto1', category: 'massas', menu_item_prices: P(4000, null) },
  { id: 'f', name: 'Suco', category: 'bebidas', menu_item_prices: P(800, 200) },
]

function tabela(t: string) {
  const b: Record<string, unknown> = {}
  for (const m of ['select', 'eq', 'order']) b[m] = () => b
  b.upsert = (v: unknown, o: unknown) => { h.upsert(t, v, o); return Promise.resolve({ data: null, error: null }) }
  b.insert = (v: unknown) => {
    h.insert(t, v)
    const r = { data: t === 'menu_items' ? { id: 'novo' } : null, error: h.insertErro && t === 'menu_item_prices' ? { message: 'x' } : null }
    const x: Record<string, unknown> = { select: () => ({ maybeSingle: () => Promise.resolve(r) }) }
    x.then = (res: (v: unknown) => unknown, rej: (e: unknown) => unknown) => Promise.resolve(r).then(res, rej)
    return x
  }
  b.then = (res: (v: unknown) => unknown, rej: (e: unknown) => unknown) =>
    Promise.resolve(h.erro ? { data: null, error: { message: 'x' } } : { data: t === 'menu_items' ? ITENS : t === 'menu_sales' ? h.vendas : null, error: null }).then(res, rej)
  return b
}
vi.mock('../../lib/supabase', () => ({ getSupabase: () => ({ from: (t: string) => tabela(t) }) }))

vi.mock('../../fin/apiFicha', async (orig) => ({
  ...(await orig<typeof import('../../fin/apiFicha')>()),
  custos: async () => (h.custosErro ? { data: null, error: { message: 'x' } } : { data: h.custos, error: null }),
  insumos: async () => ({ data: h.insumos, error: null }),
  preparos: async () => ({ data: [], error: null }),
  linhas: async () => ({ data: [{ insumoId: 'i1', quantidade: 100, fatorCorrecao: 1, ordem: 0 }], error: null }),
  salvarLinhas: (...a: unknown[]) => { h.salvarLinhas(...a); return Promise.resolve({ data: null, error: null }) },
}))

import Cardapio from './Cardapio'

const S = (item_id: string, quantity: number, start = '2026-08-01', end = '2026-08-31') => ({ item_id, quantity, amount_cents: 0, period_start: start, period_end: end })

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date('2026-09-15T15:00:00Z'))
  h.erro = false
  h.insertErro = false
  h.custosErro = false
  h.insumos = [FARINHA]
  h.custos = [
    { tipo: 'prato', id: 'a', nome: 'Estrela1', custo: 1120, completo: true, faltando: null },
    { tipo: 'prato', id: 'b', nome: 'Burro1', custo: 1500, completo: false, faltando: ['Sal'] },
    { tipo: 'prato', id: 'c', nome: 'Quebra1', custo: 1000, completo: true, faltando: null },
    { tipo: 'prato', id: 'e', nome: 'Semcusto1', custo: 800, completo: true, faltando: null },
  ]
  h.vendas = [S('a', 100), S('b', 80), S('c', 5), S('d', 5), S('e', 50), S('f', 10), S('a', 1, '2026-07-01', '2026-07-31')]
})
afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.clearAllMocks()
})

describe('Cardapio', () => {
  it('um item em cada quadrante, e o sem custo à parte', async () => {
    render(<Cardapio rid="r1" timezone="America/Bahia" admin={false} />)
    const q = async (n: string) => within(await screen.findByRole('region', { name: n }))
    expect((await q('Estrela')).getByText('Estrela1')).toBeTruthy()
    expect((await q('Burro de carga')).getByText('Burro1')).toBeTruthy()
    expect((await q('Quebra-cabeça')).getByText('Quebra1')).toBeTruthy()
    expect((await q('Cão')).getByText('Cao1')).toBeTruthy()
    expect((await q('Sem custo')).getByText('Semcusto1')).toBeTruthy()
    expect(screen.queryByText(/em breve/)).toBeNull()
  })

  it('filtra por categoria', async () => {
    render(<Cardapio rid="r1" timezone="America/Bahia" admin={false} />)
    await screen.findByRole('region', { name: 'Estrela' })
    fireEvent.change(screen.getByLabelText('Categoria'), { target: { value: 'bebidas' } })
    expect(screen.queryByText('Burro1')).toBeNull()
    expect(screen.getAllByText('Suco').length).toBeGreaterThan(0)
  })

  it('gerente não vê botões de edição', async () => {
    render(<Cardapio rid="r1" timezone="America/Bahia" admin={false} />)
    await screen.findByRole('region', { name: 'Estrela' })
    expect(screen.queryByRole('button', { name: /Editar/ })).toBeNull()
  })

  it('admin edita o custo e grava preço com data de hoje', async () => {
    render(<Cardapio rid="r1" timezone="America/Bahia" admin />)
    await screen.findByRole('region', { name: 'Estrela' })
    fireEvent.click(screen.getByRole('button', { name: 'Editar Semcusto1' }))
    fireEvent.change(screen.getByLabelText('Custo de Semcusto1'), { target: { value: '12,34' } })
    fireEvent.click(screen.getByRole('button', { name: 'Salvar Semcusto1' }))
    await waitFor(() => expect(h.upsert).toHaveBeenCalled())
    expect(h.upsert.mock.calls[0][1]).toEqual({ item_id: 'e', since: '2026-09-15', price_cents: 4000, cost_cents: 1234 })
  })

  it('valor inválido bloqueia o salvamento', async () => {
    render(<Cardapio rid="r1" timezone="America/Bahia" admin />)
    await screen.findByRole('region', { name: 'Estrela' })
    fireEvent.click(screen.getByRole('button', { name: 'Editar Estrela1' }))
    fireEvent.change(screen.getByLabelText('Preço de Estrela1'), { target: { value: 'xx' } })
    fireEvent.click(screen.getByRole('button', { name: 'Salvar Estrela1' }))
    expect(await screen.findByText('Informe valores válidos.')).toBeTruthy()
    expect(h.upsert).not.toHaveBeenCalled()
  })

  it('sem vendas mostra o aviso', async () => {
    h.vendas = []
    render(<Cardapio rid="r1" timezone="America/Bahia" admin={false} />)
    expect(await screen.findByText('Ainda não há vendas de produtos. Importe "Itens vendidos" em Vendas → Importar do Saipos.')).toBeTruthy()
  })

  it('falha mostra erro e nenhum número', async () => {
    h.erro = true
    render(<Cardapio rid="r1" timezone="America/Bahia" admin={false} />)
    expect(await screen.findByRole('alert')).toBeTruthy()
    expect(screen.queryByText('Estrela1')).toBeNull()
  })

  it('o período usa o preço que valia nele: edição de hoje não muda a classe de agosto', async () => {
    const precos = ITENS[0].menu_item_prices
    ITENS[0].menu_item_prices = [...precos, { item_id: 'a', since: '2026-09-15', price_cents: 5000, cost_cents: 4900 }]
    try {
      render(<Cardapio rid="r1" timezone="America/Bahia" admin />)
      const estrela = within(await screen.findByRole('region', { name: 'Estrela' }))
      expect(estrela.getByText('Estrela1')).toBeTruthy()
      const linha = screen.getByRole('button', { name: 'Editar Estrela1' }).closest('tr')!
      expect(linha.textContent).toContain('R$ 10,00')
      expect(linha.textContent).toContain('Vale a partir de hoje')
      expect(linha.textContent).toContain('R$ 49,00')
      fireEvent.click(screen.getByRole('button', { name: 'Editar Estrela1' }))
      expect((screen.getByLabelText('Custo de Estrela1') as HTMLInputElement).value).toBe('49,00')
    } finally {
      ITENS[0].menu_item_prices = precos
    }
  })

  describe('ficha técnica (admin)', () => {
    const linhaDe = async (nome: string) => (await screen.findByRole('button', { name: `Ficha técnica de ${nome}` })).closest('tr')!

    it('mostra o custo pela ficha com a diferença %', async () => {
      render(<Cardapio rid="r1" timezone="America/Bahia" admin />)
      const l = await linhaDe('Estrela1')
      await waitFor(() => expect(l.textContent).toContain('R$ 11,20'))
      expect(l.textContent).toContain('+12%')
    })

    it('sem custo registrado mostra só o custo da ficha, sem %', async () => {
      render(<Cardapio rid="r1" timezone="America/Bahia" admin />)
      const l = await linhaDe('Semcusto1')
      await waitFor(() => expect(l.textContent).toContain('R$ 8,00'))
      expect(within(l).queryByText(/[+-]\d+%/)).toBeNull()
    })

    it('custo registrado 0 não mostra %', async () => {
      const precos = ITENS[0].menu_item_prices
      ITENS[0].menu_item_prices = P(5000, 0)
      try {
        render(<Cardapio rid="r1" timezone="America/Bahia" admin />)
        const l = await linhaDe('Estrela1')
        await waitFor(() => expect(l.textContent).toContain('R$ 11,20'))
        expect(within(l).queryByText(/[+-]\d+%/)).toBeNull()
      } finally { ITENS[0].menu_item_prices = precos }
    })

    it('sem preço vigente não oferece Atualizar custo', async () => {
      const precos = ITENS[0].menu_item_prices
      ITENS[0].menu_item_prices = [{ item_id: 'a', since: '2026-12-01', price_cents: 5000, cost_cents: 1000 }]
      try {
        render(<Cardapio rid="r1" timezone="America/Bahia" admin />)
        const l = await linhaDe('Estrela1')
        await waitFor(() => expect(l.textContent).toContain('R$ 11,20'))
        expect(within(l).queryByRole('button', { name: /Atualizar custo/ })).toBeNull()
      } finally { ITENS[0].menu_item_prices = precos }
    })

    it('prato sem linhas mostra sem ficha', async () => {
      render(<Cardapio rid="r1" timezone="America/Bahia" admin />)
      const l = await linhaDe('Cao1')
      await waitFor(() => expect(l.textContent).toContain('sem ficha'))
    })

    it('sem vendas ainda lista os pratos com Ficha técnica e sem ficha', async () => {
      h.vendas = []
      render(<Cardapio rid="r1" timezone="America/Bahia" admin />)
      expect(await screen.findByText('Ainda não há vendas de produtos. Importe "Itens vendidos" em Vendas → Importar do Saipos.')).toBeTruthy()
      const l = await linhaDe('Cao1')
      await waitFor(() => expect(l.textContent).toContain('sem ficha'))
    })

    it('ficha incompleta mostra o que falta e não oferece Atualizar custo', async () => {
      render(<Cardapio rid="r1" timezone="America/Bahia" admin />)
      const l = await linhaDe('Burro1')
      const aviso = await within(l).findByText('incompleta')
      expect(aviso.getAttribute('title')).toContain('Sal')
      expect(within(l).queryByRole('button', { name: /Atualizar custo/ })).toBeNull()
    })

    it('ficha igual ao registrado não oferece Atualizar custo', async () => {
      render(<Cardapio rid="r1" timezone="America/Bahia" admin />)
      const l = await linhaDe('Quebra1')
      await waitFor(() => expect(l.textContent).toContain('R$ 10,00'))
      expect(within(l).queryByRole('button', { name: /Atualizar custo/ })).toBeNull()
    })

    it('Atualizar custo grava com data de hoje, preço vigente e custo da ficha', async () => {
      render(<Cardapio rid="r1" timezone="America/Bahia" admin />)
      fireEvent.click(await screen.findByRole('button', { name: 'Atualizar custo de Estrela1' }))
      await waitFor(() => expect(h.upsert).toHaveBeenCalled())
      expect(h.upsert.mock.calls[0][0]).toBe('menu_item_prices')
      expect(h.upsert.mock.calls[0][1]).toEqual({ item_id: 'a', since: '2026-09-15', price_cents: 5000, cost_cents: 1120 })
    })

    it('com preço agendado para depois de hoje, avisa que ele vai substituir o custo na data', async () => {
      const precos = ITENS[0].menu_item_prices
      ITENS[0].menu_item_prices = [...P(5000, 1000), { item_id: 'a', since: '2026-10-01', price_cents: 5500, cost_cents: 1000 }]
      try {
        render(<Cardapio rid="r1" timezone="America/Bahia" admin />)
        const l = await linhaDe('Estrela1')
        await within(l).findByRole('button', { name: 'Atualizar custo de Estrela1' })
        expect(l.textContent).toContain('Há um preço agendado para 01/10/2026; nessa data ele substitui este custo.')
      } finally { ITENS[0].menu_item_prices = precos }
    })

    it('sem preço agendado não mostra o aviso', async () => {
      render(<Cardapio rid="r1" timezone="America/Bahia" admin />)
      const l = await linhaDe('Estrela1')
      await within(l).findByRole('button', { name: 'Atualizar custo de Estrela1' })
      expect(l.textContent).not.toContain('agendado')
    })

    it('abrir a ficha e salvar chama salvarLinhas do prato', async () => {
      render(<Cardapio rid="r1" timezone="America/Bahia" admin />)
      fireEvent.click(await screen.findByRole('button', { name: 'Ficha técnica de Estrela1' }))
      fireEvent.click(await screen.findByRole('button', { name: 'Salvar receita' }))
      await waitFor(() => expect(h.salvarLinhas).toHaveBeenCalled())
      expect(h.salvarLinhas.mock.calls[0].slice(0, 2)).toEqual(['r1', { menuItemId: 'a' }])
      expect(h.salvarLinhas.mock.calls[0][2]).toEqual([{ insumoId: 'i1', quantidade: 100, fatorCorrecao: 1, ordem: 0 }])
    })

    it('falha ao carregar as fichas avisa e não derruba a tabela', async () => {
      h.custosErro = true
      render(<Cardapio rid="r1" timezone="America/Bahia" admin />)
      const aviso = await screen.findByText('Não foi possível carregar as fichas técnicas.')
      expect(aviso.getAttribute('role')).toBe('alert')
      expect(screen.getByRole('button', { name: 'Editar Estrela1' })).toBeTruthy()
    })

    it('Novo prato cria o prato e o primeiro preço com data de hoje', async () => {
      render(<Cardapio rid="r1" timezone="America/Bahia" admin />)
      fireEvent.click(await screen.findByRole('button', { name: 'Novo prato' }))
      fireEvent.change(screen.getByLabelText('Nome do prato'), { target: { value: ' Lasanha ' } })
      fireEvent.change(screen.getByLabelText('Categoria', { selector: 'input' }), { target: { value: 'massas' } })
      fireEvent.change(screen.getByLabelText('Preço de venda'), { target: { value: '42,50' } })
      fireEvent.click(screen.getByRole('button', { name: 'Salvar prato' }))
      await waitFor(() => expect(h.insert).toHaveBeenCalledTimes(2))
      expect(h.insert.mock.calls[0]).toEqual(['menu_items', { restaurant_id: 'r1', name: 'Lasanha', category: 'massas', active: true }])
      expect(h.insert.mock.calls[1]).toEqual(['menu_item_prices', { item_id: 'novo', since: '2026-09-15', price_cents: 4250, cost_cents: null }])
    })

    it('Novo prato recusa nome ou categoria vazios e preço inválido', async () => {
      render(<Cardapio rid="r1" timezone="America/Bahia" admin />)
      fireEvent.click(await screen.findByRole('button', { name: 'Novo prato' }))
      fireEvent.change(screen.getByLabelText('Preço de venda'), { target: { value: '10' } })
      fireEvent.click(screen.getByRole('button', { name: 'Salvar prato' }))
      expect(await screen.findByText('Informe nome, categoria e um preço válido.')).toBeTruthy()
      fireEvent.change(screen.getByLabelText('Nome do prato'), { target: { value: 'X' } })
      fireEvent.change(screen.getByLabelText('Categoria', { selector: 'input' }), { target: { value: 'c' } })
      fireEvent.change(screen.getByLabelText('Preço de venda'), { target: { value: 'abc' } })
      fireEvent.click(screen.getByRole('button', { name: 'Salvar prato' }))
      expect(h.insert).not.toHaveBeenCalled()
    })

    it('Novo prato mostra o erro se o preço falhar', async () => {
      h.insertErro = true
      render(<Cardapio rid="r1" timezone="America/Bahia" admin />)
      fireEvent.click(await screen.findByRole('button', { name: 'Novo prato' }))
      fireEvent.change(screen.getByLabelText('Nome do prato'), { target: { value: 'X' } })
      fireEvent.change(screen.getByLabelText('Categoria', { selector: 'input' }), { target: { value: 'c' } })
      fireEvent.change(screen.getByLabelText('Preço de venda'), { target: { value: '10' } })
      fireEvent.click(screen.getByRole('button', { name: 'Salvar prato' }))
      expect(await screen.findByRole('alert')).toBeTruthy()
    })

    it('gerente não vê a seção, a coluna nem os botões da ficha', async () => {
      render(<Cardapio rid="r1" timezone="America/Bahia" admin={false} />)
      await screen.findByRole('region', { name: 'Estrela' })
      expect(screen.queryByText('Fichas técnicas')).toBeNull()
      expect(screen.queryByRole('button', { name: /Ficha técnica/ })).toBeNull()
      expect(screen.queryByRole('button', { name: /Atualizar custo/ })).toBeNull()
      expect(screen.queryByRole('button', { name: 'Novo prato' })).toBeNull()
      expect(screen.queryByText('sem ficha')).toBeNull()
    })
  })
})

describe('Cardapio — revenda', () => {
  const SUCO = { id: 's1', nome: 'Suco garrafa 300ml', unidade: 'un', ativo: true, precos: [] }
  const ESTRELA = { id: 'e1', nome: 'Estrela1 garrafa', unidade: 'un', ativo: true, precos: [] }

  it('prato sem ficha que bate com um insumo mostra a revenda e grava 1 un ao confirmar', async () => {
    h.insumos = [FARINHA, SUCO]
    render(<Cardapio rid="r1" timezone="America/Bahia" admin />)
    const fichas = within(await screen.findByRole('region', { name: 'Fichas técnicas' }))
    expect(await fichas.findByText('Revenda: 1 un de Suco garrafa 300ml')).toBeTruthy()
    fireEvent.click(fichas.getByRole('button', { name: 'É revenda: Suco' }))
    await waitFor(() => expect(h.salvarLinhas).toHaveBeenCalledWith('r1', { menuItemId: 'f' }, [{ insumoId: 's1', quantidade: 1, fatorCorrecao: 1, ordem: 0 }]))
  })

  it('prato que já tem ficha não recebe sugestão de revenda', async () => {
    h.insumos = [FARINHA, ESTRELA]
    render(<Cardapio rid="r1" timezone="America/Bahia" admin />)
    const fichas = within(await screen.findByRole('region', { name: 'Fichas técnicas' }))
    await fichas.findAllByText('sem ficha')
    expect(fichas.queryByRole('button', { name: 'É revenda: Estrela1' })).toBeNull()
  })

  it('Aplicar revendas sugeridas grava todas de uma vez, com confirmação', async () => {
    const confirmar = vi.fn(() => true)
    vi.stubGlobal('confirm', confirmar)
    h.insumos = [FARINHA, SUCO]
    render(<Cardapio rid="r1" timezone="America/Bahia" admin />)
    const fichas = within(await screen.findByRole('region', { name: 'Fichas técnicas' }))
    fireEvent.click(await fichas.findByRole('button', { name: 'Aplicar revendas sugeridas (1)' }))
    await waitFor(() => expect(h.salvarLinhas).toHaveBeenCalledWith('r1', { menuItemId: 'f' }, [{ insumoId: 's1', quantidade: 1, fatorCorrecao: 1, ordem: 0 }]))
    expect(confirmar).toHaveBeenCalledTimes(1)
    vi.unstubAllGlobals()
  })

  it('sem sugestão de revenda, o botão do lote não aparece', async () => {
    render(<Cardapio rid="r1" timezone="America/Bahia" admin />)
    const fichas = within(await screen.findByRole('region', { name: 'Fichas técnicas' }))
    await fichas.findAllByText('sem ficha')
    expect(fichas.queryByRole('button', { name: /Aplicar revendas/ })).toBeNull()
  })
})
