import { describe, expect, it } from 'vitest'
import { normalizar as normalizarApp, sugerirConta as sugerirContaApp } from '../../../../aprile/app/src/fin/sugestao.ts'
import { normalizar, sugerirContaBot, type ContaBot } from './conta.ts'

const folha = (id: string, dreGroup: string, extra: Partial<ContaBot> = {}): ContaBot =>
  ({ id, dreGroup, partner: false, active: true, level: 'folha', ...extra })

const contas: ContaBot[] = [
  folha('gas', 'cmv'),
  folha('vendas', 'receita'),
  folha('socio', 'retirada', { partner: true }),
  folha('velha', 'cmv', { active: false }),
  { id: 'pai', dreGroup: 'cmv', partner: false, active: true, level: 'conta' },
]

const base = { fornecedor: null, descricao: '', kind: 'saida' as const, aliases: new Map<string, string>(), historico: [], contas }

describe('normalizar', () => {
  it.each(['Peixaria São João Ltda.', 'GÁS 13kg', '  Água  &  Luz 2x '])('igual ao do app: %s', (t) => {
    expect(normalizar(t)).toBe(normalizarApp(t))
  })
})

describe('sugerirContaBot', () => {
  it('alias exato pelo fornecedor', () => {
    expect(sugerirContaBot({ ...base, fornecedor: 'Ultragaz', aliases: new Map([['ultragaz', 'gas']]) })).toBe('gas')
  })
  it('histórico pela descrição quando o fornecedor não ajuda', () => {
    const historico = [{ textoNorm: 'botijao gas', accountId: 'gas' }]
    expect(sugerirContaBot({ ...base, fornecedor: 'Fulano', descricao: 'Botijão de gás', historico })).toBe('gas')
  })
  it('mesma lógica do app', () => {
    const aliases = new Map([['ultragaz', 'gas']])
    const historico = [{ textoNorm: 'peixe fresco', accountId: 'gas' }]
    for (const t of ['Ultragaz', 'peixe do dia', 'xyz']) {
      expect(sugerirContaBot({ ...base, fornecedor: t, aliases, historico })).toBe(sugerirContaApp(t, aliases, historico))
    }
  })
  it('folha de sócio vira null', () => {
    expect(sugerirContaBot({ ...base, fornecedor: 'Joao', aliases: new Map([['joao', 'socio']]) })).toBeNull()
  })
  it('folha inativa vira null', () => {
    expect(sugerirContaBot({ ...base, fornecedor: 'Antiga', aliases: new Map([['antiga', 'velha']]) })).toBeNull()
  })
  it('conta que não é folha ou inexistente vira null', () => {
    expect(sugerirContaBot({ ...base, fornecedor: 'a', aliases: new Map([['a', 'pai']]) })).toBeNull()
    expect(sugerirContaBot({ ...base, fornecedor: 'a', aliases: new Map([['a', 'nao-existe']]) })).toBeNull()
  })
  it('folha receita para saída vira null; despesa para entrada também', () => {
    expect(sugerirContaBot({ ...base, fornecedor: 'Cliente', aliases: new Map([['cliente', 'vendas']]) })).toBeNull()
    expect(sugerirContaBot({ ...base, kind: 'entrada', fornecedor: 'Cliente', aliases: new Map([['cliente', 'vendas']]) })).toBe('vendas')
    expect(sugerirContaBot({ ...base, kind: 'entrada', fornecedor: 'Ultragaz', aliases: new Map([['ultragaz', 'gas']]) })).toBeNull()
  })
})
