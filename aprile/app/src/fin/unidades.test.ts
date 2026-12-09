import { describe, expect, it } from 'vitest'
import { custoUnitarioBase, normalizar, precoPorFator, sugerirInsumo, textoConta, unidadeBase } from './unidades'

describe('unidades', () => {
  it('unidade base de cada insumo', () => {
    expect(unidadeBase('kg')).toBe('g')
    expect(unidadeBase('L')).toBe('mL')
    expect(unidadeBase('un')).toBe('un')
  })
  it('custo por unidade base', () => {
    expect(custoUnitarioBase(4000, 'kg')).toBe(4)
    expect(custoUnitarioBase(900, 'L')).toBe(0.9)
    expect(custoUnitarioBase(450, 'un')).toBe(450)
  })
  it('preço por fator arredonda', () => {
    expect(precoPorFator(5400, 12)).toBe(450)
    expect(precoPorFator(1000, 3)).toBe(333)
    expect(precoPorFator(1001, 2)).toBe(501)
  })
  it('texto da conta', () => {
    expect(textoConta('CX', 12, 'un', 5400)).toBe('1 CX = 12 un → R$ 4,50 por un')
    expect(textoConta('SC', 25, 'kg', 10000)).toBe('1 SC = 25 kg → R$ 4,00 por kg')
  })
  it('texto da conta usa vírgula decimal', () => {
    expect(textoConta('KG', 0.5, 'kg', 1000)).toBe('1 KG = 0,5 kg → R$ 20,00 por kg')
  })
  it('normaliza e sugere por palavras em comum', () => {
    expect(normalizar('  Açúcar-Refinado 1KG ')).toBe('acucar refinado 1kg')
    const l = [{ id: '1', nome: 'Farinha de trigo' }, { id: '2', nome: 'Açúcar' }, { id: '3', nome: 'Queijo muçarela' }]
    expect(sugerirInsumo('ACUCAR REFINADO UNIAO 1KG', l)?.id).toBe('2')
    expect(sugerirInsumo('FARINHA TRIGO TIPO 1', l)?.id).toBe('1')
    expect(sugerirInsumo('Molho de tomate', l)).toBeNull()
    expect(sugerirInsumo('Orégano', l)).toBeNull()
  })
})
