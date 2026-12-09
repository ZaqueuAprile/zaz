import { describe, expect, it } from 'vitest'
import { FakeDb } from './fake-db.ts'
import { carregarPlano } from './plano-db.ts'

const R = 'rest-1'

function banco() {
  const db = new FakeDb({
    fin_accounts: [
      { id: 'c1', restaurant_id: R, parent_id: null, level: 'conta', name: 'Vendas', dre_group: 'receita', partner_kind: null, sort: 1, active: true },
      { id: 'f1', restaurant_id: R, parent_id: 'c1', level: 'folha', name: 'Vendas em dinheiro', dre_group: 'receita', partner_kind: null, sort: 1, active: true },
      { id: 'f2', restaurant_id: R, parent_id: 'c1', level: 'folha', name: 'Velha', dre_group: 'receita', partner_kind: null, sort: 2, active: false },
    ],
    fin_aliases: [
      { restaurant_id: R, text_norm: 'alugel', account_id: 'f1' },
      { restaurant_id: 'outro', text_norm: 'x', account_id: 'f9' },
    ],
    fin_partners: [{ id: 'p1', restaurant_id: R, name: 'Ana' }],
  })
  // Sem coluna id em fin_aliases (a chave é restaurant_id + text_norm), como no banco.
  db.colunas = {
    fin_accounts: ['id', 'restaurant_id', 'parent_id', 'level', 'name', 'dre_group', 'partner_kind', 'sort', 'active'],
    fin_aliases: ['restaurant_id', 'text_norm', 'account_id'],
    fin_partners: ['id', 'restaurant_id', 'name'],
  }
  return db
}

describe('carregarPlano', () => {
  it('carrega contas ativas, apelidos aprendidos e sócios do restaurante', async () => {
    const p = await carregarPlano(banco().asClient(), R)
    expect(p.contas.map((c) => c.id)).toEqual(['c1', 'f1'])
    expect([...p.aliases]).toEqual([['alugel', 'f1']])
    expect(p.socios).toEqual([{ id: 'p1', restaurant_id: R, name: 'Ana' }].map(({ id, name }) => ({ id, name })))
  })

  it('erro de leitura aparece com a tabela, sem ser engolido', async () => {
    const db = banco()
    db.colunas.fin_aliases = ['restaurant_id', 'account_id']
    await expect(carregarPlano(db.asClient(), R)).rejects.toThrow(/fin_aliases/)
  })
})
