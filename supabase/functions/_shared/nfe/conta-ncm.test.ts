import { describe, expect, it } from 'vitest'
import type { ContaBot } from '../finbot/conta.ts'
import { contaPelosItens } from './conta-ncm.ts'

const folha = (id: string, nome: string, extra: Partial<ContaBot> = {}): ContaBot =>
  ({ id, nome, dreGroup: 'cmv_comida', partner: false, active: true, level: 'folha', ...extra })

const CONTAS: ContaBot[] = [
  folha('hf', 'Hortifruti cozinha'),
  folha('ref', 'Estoque refrigerado'),
  folha('seco', 'Estoque seco'),
  folha('alc', 'Alcoólicas', { dreGroup: 'cmv_bebidas' }),
  folha('nalc', 'Não alcoólicas', { dreGroup: 'cmv_bebidas' }),
  folha('unif', 'Uniformes', { dreGroup: 'pessoal' }),
  folha('peixe', 'Peixes e frutos do mar'),
]

const item = (ncm: string, valorCents: number) => ({ ncm, valorCents })

describe('contaPelosItens', () => {
  it('nota de vinhos vai para Alcoólicas', () => {
    expect(contaPelosItens([item('22042100', 43350), item('22042100', 30400)], CONTAS)).toBe('alc')
  })

  it('nota de hortifruti (frutas e legumes) vai para Hortifruti cozinha', () => {
    expect(contaPelosItens([item('08051000', 395), item('07020000', 3102), item('07032090', 2262)], CONTAS)).toBe('hf')
  })

  it('nota mista escolhe a conta de maior valor, não a de mais itens', () => {
    // 3 itens de hortifruti somando R$ 30 contra 1 ovo de R$ 56,82.
    expect(contaPelosItens([item('07020000', 1000), item('07031011', 1000), item('08055000', 1000), item('04072100', 5682)], CONTAS)).toBe('ref')
  })

  it('o prefixo mais longo vence: mel (0409) é estoque seco, laticínio (04) é refrigerado', () => {
    expect(contaPelosItens([item('04090000', 6729)], CONTAS)).toBe('seco')
    expect(contaPelosItens([item('04015021', 18552)], CONTAS)).toBe('ref')
  })

  it('roupa vai para Uniformes; peixe para Peixes', () => {
    expect(contaPelosItens([item('61099000', 154000)], CONTAS)).toBe('unif')
    expect(contaPelosItens([item('03028990', 100000)], CONTAS)).toBe('peixe')
  })

  it('NCM desconhecido ou vazio não recomenda nada', () => {
    expect(contaPelosItens([item('84181000', 500000)], CONTAS)).toBeNull()
    expect(contaPelosItens([item('', 1000)], CONTAS)).toBeNull()
    expect(contaPelosItens([], CONTAS)).toBeNull()
  })

  it('acha a conta pelo nome sem acento e sem diferença de maiúsculas', () => {
    expect(contaPelosItens([item('22021000', 1000)], [folha('x', 'nao ALCOOLICAS')])).toBe('x')
  })

  it('ignora conta inativa, de sócio ou que não é folha e usa a próxima de maior valor', () => {
    const contas = [
      folha('alc', 'Alcoólicas', { active: false }),
      folha('hf', 'Hortifruti cozinha'),
    ]
    expect(contaPelosItens([item('22042100', 90000), item('07020000', 1000)], contas)).toBe('hf')
    expect(contaPelosItens([item('07020000', 1000)], [folha('hf', 'Hortifruti cozinha', { partner: true })])).toBeNull()
    expect(contaPelosItens([item('07020000', 1000)], [folha('hf', 'Hortifruti cozinha', { level: 'conta' })])).toBeNull()
  })

  it('nunca recomenda conta de receita para nota de compra', () => {
    expect(contaPelosItens([item('07020000', 1000)], [folha('hf', 'Hortifruti cozinha', { dreGroup: 'receita' })])).toBeNull()
  })

  it('conta sem nome (ex.: carregada sem o campo) não casa', () => {
    expect(contaPelosItens([item('07020000', 1000)], [{ id: 'hf', dreGroup: 'cmv_comida', partner: false, active: true, level: 'folha' }])).toBeNull()
  })
})
