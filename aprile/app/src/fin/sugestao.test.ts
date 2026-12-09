import { describe, expect, it } from 'vitest'
import { normalizar, sugerirConta } from './sugestao.ts'

describe('normalizar', () => {
  it('limpa o texto', () => {
    expect(normalizar('Compras Rondelli 271,10')).toBe('compras rondelli')
    expect(normalizar('Hortifruit e hortaliças bar ')).toBe('hortifruit e hortalicas bar')
  })
})

describe('sugerirConta', () => {
  const aliases = new Map([['compras rondelli', 'acc-carnes']])
  const historico = [
    { textoNorm: 'feira hortifruit sul', accountId: 'acc-hort' },
    { textoNorm: 'hortifruit bar', accountId: 'acc-bar' },
    { textoNorm: 'hortifruit sul', accountId: 'acc-hort' },
  ]
  it('alias exato', () => {
    expect(sugerirConta('Compras Rondelli 99,00', aliases, historico)).toBe('acc-carnes')
  })
  it('conta mais frequente pela primeira palavra de 4+ letras', () => {
    expect(sugerirConta('de Hortifruit 10', aliases, historico)).toBe('acc-hort')
  })
  it('empate: o mais recente', () => {
    expect(sugerirConta('hortifruit', aliases, [historico[0], historico[1]])).toBe('acc-bar')
  })
  it('nada', () => {
    expect(sugerirConta('xyz', aliases, historico)).toBeNull()
    expect(sugerirConta('zzzz qqqq', aliases, historico)).toBeNull()
  })
})
