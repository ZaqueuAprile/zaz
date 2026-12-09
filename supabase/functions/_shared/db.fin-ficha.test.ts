import { beforeEach, describe, expect, it } from 'vitest'
import { createTestDb } from './db-test.ts'

type Db = Awaited<ReturnType<typeof createTestDb>>

const U = {
  dona: '00000000-0000-0000-0000-00000000000a',
  gerente: '00000000-0000-0000-0000-00000000000b',
  suporte: '00000000-0000-0000-0000-00000000000c',
  donaB: '00000000-0000-0000-0000-00000000000d',
}

async function membro(t: Db, rid: string, userId: string, role: string) {
  await t.db.query(`insert into auth.users (id) values ($1) on conflict do nothing`, [userId])
  await t.db.query(`insert into members (restaurant_id, user_id, role, name, pin_hash) values ($1, $2, $3, $3, 'hash')`, [rid, userId, role])
}

const priv = { code: '42501' }
const TABELAS = ['fin_insumos', 'fin_insumo_precos', 'fin_preparos', 'fin_receita_linhas', 'fin_insumo_ligacoes']

describe('ficha técnica (banco)', () => {
  let t: Db
  let a: string
  let b: string
  let prato: string
  let insumo: string
  let insumoB: string

  beforeEach(async () => {
    t = await createTestDb()
    a = (await t.db.query<{ id: string }>(`insert into restaurants (name, instance, team_phone) values ('A', 'ia', '1') returning id`)).rows[0].id
    b = (await t.db.query<{ id: string }>(`insert into restaurants (name, instance, team_phone) values ('B', 'ib', '2') returning id`)).rows[0].id
    await membro(t, a, U.dona, 'dona')
    await membro(t, a, U.gerente, 'gerente')
    await membro(t, a, U.suporte, 'suporte')
    await membro(t, b, U.donaB, 'dona')
    await t.db.query(`update fin_settings set gerente_liberada = true where restaurant_id = $1`, [a])
    prato = (await t.db.query<{ id: string }>(
      `insert into menu_items (restaurant_id, name, category) values ($1, 'Pizza', 'Pizzas') returning id`, [a])).rows[0].id
    insumo = (await t.db.query<{ id: string }>(
      `insert into fin_insumos (restaurant_id, nome, unidade) values ($1, 'Farinha', 'kg') returning id`, [a])).rows[0].id
    insumoB = (await t.db.query<{ id: string }>(
      `insert into fin_insumos (restaurant_id, nome, unidade) values ($1, 'Farinha', 'kg') returning id`, [b])).rows[0].id
  })

  const contar = async (tabela: string) =>
    Number((await t.db.query<{ n: string }>(`select count(*) as n from ${tabela}`)).rows[0].n)
  const preparo = async (rid: string, nome: string) => (await t.db.query<{ id: string }>(
    `insert into fin_preparos (restaurant_id, nome, rendimento, unidade_rendimento) values ($1, $2, 1000, 'g') returning id`, [rid, nome])).rows[0].id
  const usa = (rid: string, dono: string, comp: string) => t.db.query(
    `insert into fin_receita_linhas (restaurant_id, preparo_id, componente_preparo_id, quantidade) values ($1, $2, $3, 10)`, [rid, dono, comp])

  it('dona cria insumo, preço, preparo e linhas; gerente não lê nenhuma tabela (0 linhas) e não insere (42501)', async () => {
    await t.as(U.dona)
    await t.db.query(`insert into fin_insumo_precos (insumo_id, restaurant_id, desde, preco_cents, origem) values ($1, $2, '2026-10-01', 650, 'manual')`, [insumo, a])
    const p = await preparo(a, 'Massa')
    await t.db.query(`insert into fin_receita_linhas (restaurant_id, preparo_id, insumo_id, quantidade) values ($1, $2, $3, 500)`, [a, p, insumo])
    await t.db.query(`insert into fin_receita_linhas (restaurant_id, menu_item_id, componente_preparo_id, quantidade, fator_correcao) values ($1, $2, $3, 1, 1.1)`, [a, prato, p])
    await t.db.query(`insert into fin_insumo_ligacoes (restaurant_id, emitente_cnpj, codigo, insumo_id, fator) values ($1, '12345678000195', 'X1', $2, 25)`, [a, insumo])
    for (const tb of TABELAS) expect(await contar(tb)).toBeGreaterThan(0)

    await t.as(U.suporte)
    for (const tb of TABELAS) expect(await contar(tb)).toBeGreaterThan(0)

    await t.as(U.gerente)
    for (const tb of TABELAS) expect(await contar(tb)).toBe(0)
    await expect(t.db.query(`insert into fin_insumos (restaurant_id, nome, unidade) values ($1, 'Sal', 'kg')`, [a])).rejects.toMatchObject(priv)
  })

  it('donaB não lê nem escreve no restaurante A', async () => {
    await t.as(U.donaB)
    expect(await contar('fin_insumos')).toBe(1)
    expect((await t.db.query<{ id: string }>(`select id from fin_insumos`)).rows[0].id).toBe(insumoB)
    await expect(t.db.query(`insert into fin_insumos (restaurant_id, nome, unidade) values ($1, 'Sal', 'kg')`, [a])).rejects.toMatchObject(priv)
    await expect(t.db.query(`insert into fin_preparos (restaurant_id, nome, rendimento, unidade_rendimento) values ($1, 'X', 1, 'g')`, [a])).rejects.toMatchObject(priv)
    const r = await t.db.query(`update fin_insumos set nome = 'Hack' where id = $1`, [insumo])
    expect(r.affectedRows).toBe(0)
    const d = await t.db.query(`delete from fin_insumos where id = $1`, [insumo])
    expect(d.affectedRows).toBe(0)
  })

  it('nome de insumo repetido com caixa diferente dá 23505', async () => {
    await t.as(U.dona)
    await expect(t.db.query(`insert into fin_insumos (restaurant_id, nome, unidade) values ($1, 'FARINHA', 'kg')`, [a])).rejects.toMatchObject({ code: '23505' })
  })

  it('linha com menu_item_id e preparo_id juntos é recusada (23514)', async () => {
    await t.as(U.dona)
    const p = await preparo(a, 'Massa')
    await expect(t.db.query(
      `insert into fin_receita_linhas (restaurant_id, menu_item_id, preparo_id, insumo_id, quantidade) values ($1, $2, $3, $4, 1)`,
      [a, prato, p, insumo])).rejects.toMatchObject({ code: '23514' })
  })

  it('linha sem componente é recusada', async () => {
    await t.as(U.dona)
    await expect(t.db.query(
      `insert into fin_receita_linhas (restaurant_id, menu_item_id, quantidade) values ($1, $2, 1)`, [a, prato])).rejects.toMatchObject({ code: '23514' })
  })

  it('ligação com insumo e fator 0 é recusada; ligação ignorada (insumo e fator nulos) é aceita', async () => {
    await t.as(U.dona)
    await expect(t.db.query(
      `insert into fin_insumo_ligacoes (restaurant_id, emitente_cnpj, codigo, insumo_id, fator) values ($1, '1', 'A', $2, 0)`, [a, insumo])).rejects.toMatchObject({ code: '23514' })
    await t.db.query(`insert into fin_insumo_ligacoes (restaurant_id, emitente_cnpj, codigo) values ($1, '1', 'B')`, [a])
    expect(await contar('fin_insumo_ligacoes')).toBe(1)
  })

  it('ligação com insumo e fator omitido ou negativo é recusada (23514)', async () => {
    await t.as(U.dona)
    await expect(t.db.query(
      `insert into fin_insumo_ligacoes (restaurant_id, emitente_cnpj, codigo, insumo_id) values ($1, '1', 'C', $2)`, [a, insumo])).rejects.toMatchObject({ code: '23514' })
    await expect(t.db.query(
      `insert into fin_insumo_ligacoes (restaurant_id, emitente_cnpj, codigo, insumo_id, fator) values ($1, '1', 'D', $2, -1)`, [a, insumo])).rejects.toMatchObject({ code: '23514' })
  })

  it('update que torna uma linha cíclica dá ciclo_preparo; update inofensivo passa', async () => {
    await t.as(U.dona)
    const pa = await preparo(a, 'A')
    const pb = await preparo(a, 'B')
    const pc = await preparo(a, 'C')
    await usa(a, pa, pb)
    await usa(a, pb, pc)
    await expect(t.db.query(
      `update fin_receita_linhas set componente_preparo_id = $1 where preparo_id = $2`, [pa, pb])).rejects.toThrow(/ciclo_preparo/)
    await t.db.query(`update fin_receita_linhas set quantidade = 99 where preparo_id = $1`, [pb])
    await t.db.query(`update fin_receita_linhas set componente_preparo_id = $1 where preparo_id = $2`, [pc, pb])
    expect(await contar('fin_receita_linhas')).toBe(2)
  })

  it('preparo usando a si mesmo dá ciclo_preparo', async () => {
    await t.as(U.dona)
    const p = await preparo(a, 'Massa')
    await expect(usa(a, p, p)).rejects.toThrow(/ciclo_preparo/)
  })

  it('A usa B, B usa A dá ciclo_preparo', async () => {
    await t.as(U.dona)
    const pa = await preparo(a, 'A')
    const pb = await preparo(a, 'B')
    await usa(a, pa, pb)
    await expect(usa(a, pb, pa)).rejects.toThrow(/ciclo_preparo/)
  })

  it('A usa B, B usa C é aceito (e C usar A dá ciclo)', async () => {
    await t.as(U.dona)
    const pa = await preparo(a, 'A')
    const pb = await preparo(a, 'B')
    const pc = await preparo(a, 'C')
    await usa(a, pa, pb)
    await usa(a, pb, pc)
    expect(await contar('fin_receita_linhas')).toBe(2)
    await expect(usa(a, pc, pa)).rejects.toThrow(/ciclo_preparo/)
  })

  it('insumo de B não entra em ficha de A (23503)', async () => {
    await t.as(U.dona)
    await expect(t.db.query(
      `insert into fin_receita_linhas (restaurant_id, menu_item_id, insumo_id, quantidade) values ($1, $2, $3, 1)`,
      [a, prato, insumoB])).rejects.toMatchObject({ code: '23503' })
  })
})
