// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { CustoFicha, Insumo, Preparo } from '../../fin/apiFicha'
import EditorReceita from './EditorReceita'

const P = (preco: number) => [{ desde: '2026-12-01', preco_cents: preco, origem: 'manual' as const, nfe_item_id: null, fornecedor: null }]
const INSUMOS: Insumo[] = [
  { id: 'i1', nome: 'Farinha', unidade: 'kg', ativo: true, precos: P(500) },
  { id: 'i2', nome: 'Tomate', unidade: 'kg', ativo: true, precos: [] },
  { id: 'i3', nome: 'Sal antigo', unidade: 'kg', ativo: false, precos: P(100) },
]
const PREPAROS: Preparo[] = [
  { id: 'p1', nome: 'Massa', rendimento: 1000, unidade_rendimento: 'g', ativo: true, linhas: [] },
  { id: 'p2', nome: 'Molho', rendimento: 500, unidade_rendimento: 'g', ativo: true, linhas: [] },
]
const CUSTOS: CustoFicha[] = [{ tipo: 'preparo', id: 'p2', nome: 'Molho', custo: 2, completo: true, faltando: null }]

afterEach(cleanup)

describe('EditorReceita', () => {
  it('soma as linhas e marca a sem preço', () => {
    render(<EditorReceita insumos={INSUMOS} preparos={PREPAROS} custos={CUSTOS} onSalvar={vi.fn()}
      linhas={[
        { insumoId: 'i1', quantidade: 200, fatorCorrecao: 1.1, ordem: 0 },
        { insumoId: 'i2', quantidade: 100, fatorCorrecao: 1, ordem: 1 },
        { preparoId: 'p2', quantidade: 50, fatorCorrecao: 1, ordem: 2 },
      ]} />)
    // 200 g * 1,1 * 0,5 c/g = 110 c; molho 50 * 2 = 100 c
    expect(screen.getByText('R$ 1,10')).toBeTruthy()
    expect(screen.getByText('R$ 1,00')).toBeTruthy()
    expect(screen.getByText('sem preço')).toBeTruthy()
    expect(screen.getByText('Total: R$ 2,10')).toBeTruthy()
  })

  it('a busca só oferece insumos ativos e preparos, sem o próprio', () => {
    render(<EditorReceita insumos={INSUMOS} preparos={PREPAROS} custos={CUSTOS} onSalvar={vi.fn()} linhas={[]} excluirPreparoId="p1" />)
    const busca = screen.getByLabelText('Buscar insumo ou preparo')
    fireEvent.change(busca, { target: { value: 'farin' } })
    expect(screen.getByRole('button', { name: /Adicionar Farinha/ })).toBeTruthy()
    fireEvent.change(busca, { target: { value: 'mo' } })
    expect(screen.getByRole('button', { name: /Adicionar Molho/ })).toBeTruthy()
    fireEvent.change(busca, { target: { value: 'mass' } })
    expect(screen.queryByRole('button', { name: /Adicionar Massa/ })).toBeNull()
    fireEvent.change(busca, { target: { value: 'sal' } })
    expect(screen.queryByRole('button', { name: /Adicionar Sal antigo/ })).toBeNull()
  })

  it('adiciona linha e salva com quantidade e fator', () => {
    const onSalvar = vi.fn()
    render(<EditorReceita insumos={INSUMOS} preparos={PREPAROS} custos={CUSTOS} onSalvar={onSalvar} linhas={[]} />)
    fireEvent.change(screen.getByLabelText('Buscar insumo ou preparo'), { target: { value: 'farin' } })
    fireEvent.click(screen.getByRole('button', { name: /Adicionar Farinha/ }))
    fireEvent.change(screen.getByLabelText('Quantidade de Farinha'), { target: { value: '150' } })
    expect((screen.getByLabelText('Fator de correção de Farinha') as HTMLInputElement).value).toBe('1')
    fireEvent.click(screen.getByRole('button', { name: 'Salvar receita' }))
    expect(onSalvar).toHaveBeenCalledWith([{ insumoId: 'i1', quantidade: 150, fatorCorrecao: 1, ordem: 0 }])
  })

  it('não salva quantidade inválida', () => {
    const onSalvar = vi.fn()
    render(<EditorReceita insumos={INSUMOS} preparos={PREPAROS} custos={CUSTOS} onSalvar={onSalvar}
      linhas={[{ insumoId: 'i1', quantidade: 100, fatorCorrecao: 1, ordem: 0 }]} />)
    fireEvent.change(screen.getByLabelText('Quantidade de Farinha'), { target: { value: '0' } })
    fireEvent.click(screen.getByRole('button', { name: 'Salvar receita' }))
    expect(onSalvar).not.toHaveBeenCalled()
    expect(screen.getByRole('alert').textContent).toContain('quantidade')
  })

  it('preparo incompleto conta como sem preço', () => {
    render(<EditorReceita insumos={INSUMOS} preparos={PREPAROS} onSalvar={vi.fn()}
      custos={[{ tipo: 'preparo', id: 'p2', nome: 'Molho', custo: 2, completo: false, faltando: ['Tomate'] }]}
      linhas={[{ preparoId: 'p2', quantidade: 50, fatorCorrecao: 1, ordem: 0 }]} />)
    expect(screen.getByText('sem preço')).toBeTruthy()
    expect(screen.getByText('(faltam preços)')).toBeTruthy()
    expect(screen.getByText('Total: R$ 0,00')).toBeTruthy()
  })

  it('não oferece preparo que contém o preparo em edição, direta ou indiretamente', () => {
    const preps: Preparo[] = [
      { id: 'p1', nome: 'Massa', rendimento: 1, unidade_rendimento: 'g', ativo: true, linhas: [] },
      { id: 'p2', nome: 'Molho', rendimento: 1, unidade_rendimento: 'g', ativo: true, linhas: [{ preparoId: 'p1', quantidade: 1, fatorCorrecao: 1, ordem: 0 }] },
      { id: 'p3', nome: 'Pizza base', rendimento: 1, unidade_rendimento: 'g', ativo: true, linhas: [{ preparoId: 'p2', quantidade: 1, fatorCorrecao: 1, ordem: 0 }] },
      { id: 'p4', nome: 'Calda', rendimento: 1, unidade_rendimento: 'g', ativo: true, linhas: [] },
    ]
    render(<EditorReceita insumos={INSUMOS} preparos={preps} custos={[]} onSalvar={vi.fn()} linhas={[]} excluirPreparoId="p1" />)
    const busca = screen.getByLabelText('Buscar insumo ou preparo')
    fireEvent.change(busca, { target: { value: 'molho' } })
    expect(screen.queryByRole('button', { name: /Adicionar Molho/ })).toBeNull()
    fireEvent.change(busca, { target: { value: 'pizza' } })
    expect(screen.queryByRole('button', { name: /Adicionar Pizza base/ })).toBeNull()
    fireEvent.change(busca, { target: { value: 'calda' } })
    expect(screen.getByRole('button', { name: /Adicionar Calda/ })).toBeTruthy()
  })

  it('o botão fica desabilitado enquanto salva', async () => {
    let fim: () => void = () => {}
    const onSalvar = vi.fn(() => new Promise<void>((r) => { fim = r }))
    render(<EditorReceita insumos={INSUMOS} preparos={PREPAROS} custos={CUSTOS} onSalvar={onSalvar}
      linhas={[{ insumoId: 'i1', quantidade: 100, fatorCorrecao: 1, ordem: 0 }]} />)
    const b = screen.getByRole('button', { name: 'Salvar receita' }) as HTMLButtonElement
    fireEvent.click(b)
    await waitFor(() => expect(b.disabled).toBe(true))
    fireEvent.click(b)
    expect(onSalvar).toHaveBeenCalledTimes(1)
    fim()
    await waitFor(() => expect(b.disabled).toBe(false))
  })
})
