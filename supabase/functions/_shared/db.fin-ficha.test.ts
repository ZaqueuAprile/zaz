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

  describe('custo e preços das notas', () => {
    type Linha = { tipo: string; id: string; nome: string; custo: string | null; completo: boolean; faltando: string[] }
    let chaves = 0

    const novoInsumo = async (nome: string, unidade: string) => (await t.db.query<{ id: string }>(
      `insert into fin_insumos (restaurant_id, nome, unidade) values ($1, $2, $3) returning id`, [a, nome, unidade])).rows[0].id
    const preco = (ins: string, cents: number, desde = '2026-10-01', origem = 'manual') => t.db.query(
      `insert into fin_insumo_precos (insumo_id, restaurant_id, desde, preco_cents, origem) values ($1, $2, $3, $4, $5)`,
      [ins, a, desde, cents, origem])
    const novoPrato = async (nome: string) => (await t.db.query<{ id: string }>(
      `insert into menu_items (restaurant_id, name, category) values ($1, $2, 'X') returning id`, [a, nome])).rows[0].id
    const novoPreparo = async (nome: string, rendimento: number, unidade: string) => (await t.db.query<{ id: string }>(
      `insert into fin_preparos (restaurant_id, nome, rendimento, unidade_rendimento) values ($1, $2, $3, $4) returning id`,
      [a, nome, rendimento, unidade])).rows[0].id
    const linha = (dono: { prato?: string; preparo?: string }, comp: { insumo?: string; preparo?: string }, qtd: number, fc = 1) =>
      t.db.query(
        `insert into fin_receita_linhas (restaurant_id, menu_item_id, preparo_id, insumo_id, componente_preparo_id, quantidade, fator_correcao)
         values ($1, $2, $3, $4, $5, $6, $7)`,
        [a, dono.prato ?? null, dono.preparo ?? null, comp.insumo ?? null, comp.preparo ?? null, qtd, fc])
    const custos = async () => {
      await t.as(U.dona)
      return (await t.db.query<Linha>(`select * from fin_custo_fichas($1)`, [a])).rows
    }
    const de = (rows: Linha[], id: string) => rows.find((r) => r.id === id)

    // Nota com itens; emitida há `dias` dias. Itens: [n, codigo, valor_unit_cents, unidade = 'CX', quantidade = 1, valor_cents = null].
    type ItemNota = [number, string | null, number | null, string?, number?, number?]
    const nota = async (cnpj: string, dias: number, itens: ItemNota[], situacao = 'lancada', rid = a) => {
      chaves += 1
      const id = (await t.db.query<{ id: string }>(
        `insert into fin_nfe (restaurant_id, chave, emitida_em, emitente_cnpj, emitente_nome, valor_cents, situacao, origem)
         values ($1, $2, current_date - $3::int, $4, 'Fornecedor ' || $4, 1, $5, 'xml') returning id`,
        [rid, String(chaves).padStart(44, '0'), dias, cnpj, situacao])).rows[0].id
      for (const [n, codigo, v, un = 'CX', q = 1, total = null] of itens) {
        await t.db.query(
          `insert into fin_nfe_itens (nfe_id, n, codigo, descricao, unidade, quantidade, valor_unit_cents, valor_cents) values ($1, $2, $3, $4, $5, $6, $7, $8)`,
          [id, n, codigo, `Produto ${codigo}`, un, q, v, total])
      }
      return id
    }
    const ligar = (cnpj: string, codigo: string, ins: string | null, fator: number | null, unidade = 'CX') => t.db.query(
      `insert into fin_insumo_ligacoes (restaurant_id, emitente_cnpj, codigo, unidade_nota, insumo_id, fator) values ($1, $2, $3, $4, $5, $6)`,
      [a, cnpj, codigo, unidade, ins, fator])
    const semInsumo = async () => (await t.db.query<{ emitente_cnpj: string; codigo: string; unidade: string }>(
      `select * from fin_itens_sem_insumo($1)`, [a])).rows.map((r) => [r.emitente_cnpj, r.codigo, r.unidade])
    const precosDe = async (ins: string) => (await t.db.query<{ desde: string; preco_cents: string; origem: string; nfe_item_id: string | null }>(
      `select desde::text, preco_cents::text, origem, nfe_item_id from fin_insumo_precos where insumo_id = $1 order by desde`, [ins])).rows

    it('custo de prato com insumo kg em g', async () => {
      const tomate = await novoInsumo('Tomate', 'kg')
      await preco(tomate, 800)
      const p = await novoPrato('Salada')
      await linha({ prato: p }, { insumo: tomate }, 250, 1.2)
      const r = de(await custos(), p)!
      expect(r).toMatchObject({ tipo: 'prato', nome: 'Salada', completo: true, faltando: [] })
      expect(Number(r.custo)).toBe(240)
    })

    it('L em mL e un', async () => {
      const azeite = await novoInsumo('Azeite', 'L')
      const ovo = await novoInsumo('Ovo', 'un')
      await preco(azeite, 4000)
      await preco(ovo, 90)
      const p1 = await novoPrato('Bruschetta')
      const p2 = await novoPrato('Omelete')
      await linha({ prato: p1 }, { insumo: azeite }, 15)
      await linha({ prato: p2 }, { insumo: ovo }, 2)
      const rows = await custos()
      expect(Number(de(rows, p1)!.custo)).toBe(60)
      expect(Number(de(rows, p2)!.custo)).toBe(180)
    })

    it('preparo dentro de preparo', async () => {
      const tomate = await novoInsumo('Tomate', 'kg')
      await preco(tomate, 800)
      const molho = await novoPreparo('Molho', 2000, 'g')
      await linha({ preparo: molho }, { insumo: tomate }, 1000)
      const recheio = await novoPreparo('Recheio', 1000, 'g')
      await linha({ preparo: recheio }, { preparo: molho }, 500)
      const lasanha = await novoPrato('Lasanha')
      await linha({ prato: lasanha }, { preparo: molho }, 300)
      const nhoque = await novoPrato('Nhoque')
      await linha({ prato: nhoque }, { preparo: recheio }, 100)
      const rows = await custos()
      expect(de(rows, molho)).toMatchObject({ tipo: 'preparo', completo: true, faltando: [] })
      expect(Number(de(rows, molho)!.custo)).toBeCloseTo(0.4, 10)
      expect(Number(de(rows, recheio)!.custo)).toBeCloseTo(0.2, 10)
      expect(Number(de(rows, lasanha)!.custo)).toBe(120)
      expect(Number(de(rows, nhoque)!.custo)).toBe(20)
    })

    it('preparo em un', async () => {
      const farinha = await novoInsumo('Farinha de trigo', 'kg')
      await preco(farinha, 500)
      const massa = await novoPreparo('Massa', 10, 'un')
      await linha({ preparo: massa }, { insumo: farinha }, 1000)
      const pizza = await novoPrato('Margherita')
      await linha({ prato: pizza }, { preparo: massa }, 1)
      const rows = await custos()
      expect(Number(de(rows, massa)!.custo)).toBe(50)
      expect(Number(de(rows, pizza)!.custo)).toBe(50)
    })

    it('incompleto lista o que falta sem repetir, inclusive via preparo; prato sem linhas não aparece; preparo sem linhas aparece sem custo', async () => {
      const queijo = await novoInsumo('Queijo', 'kg')
      const alho = await novoInsumo('Alho', 'kg')
      const tomate = await novoInsumo('Tomate', 'kg')
      await preco(tomate, 800)
      const molho = await novoPreparo('Molho', 1000, 'g')
      await linha({ preparo: molho }, { insumo: queijo }, 100)
      await linha({ preparo: molho }, { insumo: tomate }, 1000)
      const p = await novoPrato('Lasanha')
      await linha({ prato: p }, { insumo: queijo }, 50)
      await linha({ prato: p }, { insumo: alho }, 10)
      await linha({ prato: p }, { preparo: molho }, 100)
      const vazio = await novoPrato('Sem ficha')
      const vazioPrep = await novoPreparo('Vazio', 1, 'un')
      const rows = await custos()
      const r = de(rows, p)!
      expect(r.completo).toBe(false)
      expect(r.faltando).toEqual(['Alho', 'Queijo'])
      expect(Number(r.custo)).toBe(80) // parcial: só o tomate via molho
      expect(de(rows, molho)).toMatchObject({ completo: false, faltando: ['Queijo'] })
      expect(de(rows, vazio)).toBeUndefined()
      expect(rows.filter((x) => x.id === prato)).toEqual([])
      expect(de(rows, vazioPrep)).toMatchObject({ tipo: 'preparo', custo: null, completo: false, faltando: [] })
    })

    it('prato que usa preparo sem linhas fica incompleto e cita o preparo', async () => {
      const vazio = await novoPreparo('Base', 1, 'un')
      const p = await novoPrato('Focaccia')
      await linha({ prato: p }, { preparo: vazio }, 1)
      expect(de(await custos(), p)).toMatchObject({ completo: false, faltando: ['Base'] })
    })

    it('ciclo que entrou nos dados (gatilho desligado) não trava fin_custo_fichas', async () => {
      const sal = await novoInsumo('Sal', 'kg')
      await preco(sal, 200)
      const pa = await novoPreparo('A', 1000, 'g')
      const pb = await novoPreparo('B', 1000, 'g')
      await linha({ preparo: pa }, { insumo: sal }, 100)
      await linha({ preparo: pa }, { preparo: pb }, 10)
      await t.db.exec('alter table fin_receita_linhas disable trigger fin_receita_sem_ciclo')
      await linha({ preparo: pb }, { preparo: pa }, 10)
      await t.db.exec('alter table fin_receita_linhas enable trigger fin_receita_sem_ciclo')
      const p = await novoPrato('Circular')
      await linha({ prato: p }, { preparo: pa }, 100)
      const rows = await custos()
      expect(de(rows, p)).toMatchObject({ completo: false })
      expect(de(rows, pa)).toMatchObject({ completo: false })
      expect(de(rows, pb)).toMatchObject({ completo: false })
    })

    it('insumo desativado ainda custa', async () => {
      const sal = await novoInsumo('Sal', 'kg')
      await preco(sal, 200)
      await t.db.query(`update fin_insumos set ativo = false where id = $1`, [sal])
      const pr = await novoPreparo('Salmoura', 1000, 'mL')
      await linha({ preparo: pr }, { insumo: sal }, 100)
      const rows = await custos()
      expect(de(rows, pr)).toMatchObject({ completo: true })
      expect(Number(de(rows, pr)!.custo)).toBeCloseTo(0.02, 10)
    })

    it('preço vigente: mais recente; no mesmo dia manual ganha de nota', async () => {
      const tomate = await novoInsumo('Tomate', 'kg')
      const p = await novoPrato('Salada')
      await linha({ prato: p }, { insumo: tomate }, 1000)
      await preco(tomate, 500, '2026-09-01', 'manual')
      await preco(tomate, 700, '2026-10-01', 'nota')
      expect(Number(de(await custos(), p)!.custo)).toBe(700)
      await t.db.exec('reset role')
      await preco(tomate, 650, '2026-10-01', 'manual')
      expect(Number(de(await custos(), p)!.custo)).toBe(650)
      await t.db.exec('reset role')
      await preco(tomate, 900, '2026-10-02', 'nota')
      expect(Number(de(await custos(), p)!.custo)).toBe(900)
    })

    it('gerente e dona de outro restaurante recebem zero linhas de fin_custo_fichas', async () => {
      await preco(insumo, 500)
      await linha({ prato }, { insumo }, 100)
      expect((await custos()).length).toBeGreaterThan(0)
      await t.as(U.gerente)
      expect((await t.db.query(`select * from fin_custo_fichas($1)`, [a])).rows).toEqual([])
      await t.as(U.donaB)
      expect((await t.db.query(`select * from fin_custo_fichas($1)`, [a])).rows).toEqual([])
    })

    it('fin_insumos_da_nota grava preço convertido; sem ligação e ignorado não gravam; repetido vale a última linha', async () => {
      const ovo = await novoInsumo('Ovo', 'un')
      const leite = await novoInsumo('Leite', 'L')
      await ligar('111', 'OVO12', ovo, 12)
      await ligar('111', 'LEITE', leite, 1)
      await ligar('111', 'GAS', null, null)
      const nf = await nota('111', 3, [[1, 'OVO12', 5400], [2, 'GAS', 9000], [3, 'NADA', 100], [4, 'LEITE', 500], [5, 'LEITE', 520], [6, null, 1]])
      await t.asService()
      expect((await t.db.query<{ n: number }>(`select fin_insumos_da_nota($1) as n`, [nf])).rows[0].n).toBe(2)
      await t.db.exec('reset role')
      const po = await precosDe(ovo)
      expect(po).toHaveLength(1)
      expect(po[0]).toMatchObject({ preco_cents: '450', origem: 'nota' })
      const item5 = (await t.db.query<{ id: string }>(`select id from fin_nfe_itens where nfe_id = $1 and n = 5`, [nf])).rows[0].id
      expect(await precosDe(leite)).toMatchObject([{ preco_cents: '520', nfe_item_id: item5 }])
      expect(await contar('fin_insumo_precos')).toBe(2)

      // Reprocessar a mesma nota (mesmo dia) atualiza em vez de duplicar.
      await t.db.query(`update fin_nfe_itens set valor_unit_cents = 6000 where nfe_id = $1 and n = 1`, [nf])
      await t.asService()
      await t.db.query(`select fin_insumos_da_nota($1)`, [nf])
      await t.db.exec('reset role')
      expect(await precosDe(ovo)).toMatchObject([{ preco_cents: '500' }])
    })

    it('fin_insumos_da_nota: dois produtos da nota ligados ao mesmo insumo gravam um só preço', async () => {
      const ovo = await novoInsumo('Ovo', 'un')
      await ligar('111', 'OVO12', ovo, 12)
      await ligar('111', 'OVO30', ovo, 30)
      const nf = await nota('111', 1, [[1, 'OVO12', 5400], [2, 'OVO30', 15000]])
      await t.asService()
      expect((await t.db.query<{ n: number }>(`select fin_insumos_da_nota($1) as n`, [nf])).rows[0].n).toBe(1)
      await t.db.exec('reset role')
      expect(await precosDe(ovo)).toMatchObject([{ preco_cents: '500' }])
    })

    it('fin_insumos_da_nota: authenticated não pode executar (42501)', async () => {
      const nf = await nota('111', 1, [[1, 'X', 100]])
      await t.as(U.dona)
      await expect(t.db.query(`select fin_insumos_da_nota($1)`, [nf])).rejects.toMatchObject(priv)
    })

    it('fin_itens_sem_insumo lista produto sem ligação; esconde ligado, ignorado, nota antiga, cancelada e sem código', async () => {
      const ovo = await novoInsumo('Ovo', 'un')
      await ligar('111', 'LIGADO', ovo, 1)
      await ligar('111', 'IGN', null, null)
      await nota('111', 20, [[1, 'NOVO', 300], [2, 'LIGADO', 1], [3, 'IGN', 1], [4, null, 1]])
      await nota('111', 5, [[1, 'NOVO', 350]])
      await nota('222', 100, [[1, 'VELHO', 1]])
      await nota('222', 2, [[1, 'CANC', 1]], 'cancelada')
      await nota('222', 2, [[1, 'ABACAXI', 1], [2, 'ZEBU', 1]])
      await nota('333', 2, [[1, 'DE_B', 1]], 'lancada', b)
      await t.db.query(`update fin_nfe_itens set ncm = '07020000' where codigo = 'NOVO'`)
      await t.as(U.dona)
      const rows = (await t.db.query<Record<string, unknown>>(`select * from fin_itens_sem_insumo($1)`, [a])).rows
      expect(rows.map((r) => [r.emitente_cnpj, r.codigo])).toEqual([['111', 'NOVO'], ['222', 'ABACAXI'], ['222', 'ZEBU']])
      expect(rows[0]).toMatchObject({ emitente_nome: 'Fornecedor 111', descricao: 'Produto NOVO', unidade: 'CX', ncm: '07020000' })
      expect(Number(rows[0].valor_unit_cents)).toBe(350)
      await t.as(U.gerente)
      expect((await t.db.query(`select * from fin_itens_sem_insumo($1)`, [a])).rows).toEqual([])
    })

    it('fin_ligar_item com insumo já grava o preço da nota mais recente; ignorar grava ligação nula; fator 0 é recusado', async () => {
      const ovo = await novoInsumo('Ovo', 'un')
      await nota('111', 30, [[1, 'OVO12', 4800]])
      await nota('111', 3, [[1, 'OVO12', 5400], [2, 'OUTRO', 10]])
      await nota('111', 1, [[1, 'OVO12', 9999]], 'cancelada')
      const semValor = await nota('111', 2, [[1, 'OVO12', 1]])
      await t.db.query(`update fin_nfe_itens set valor_unit_cents = null where nfe_id = $1`, [semValor])
      await t.as(U.dona)
      await t.db.query(`select fin_ligar_item($1, '111', 'OVO12', 'CX', $2, 12)`, [a, ovo])
      const pr = (await t.db.query<{ preco_cents: string; origem: string; desde: string; hoje: string }>(
        `select preco_cents::text, origem, desde::text, (current_date - 3)::text as hoje from fin_insumo_precos where insumo_id = $1`, [ovo])).rows
      expect(pr).toHaveLength(1)
      expect(pr[0]).toMatchObject({ preco_cents: '450', origem: 'nota' })
      expect(pr[0].desde).toBe(pr[0].hoje)

      await t.db.query(`select fin_ligar_item($1, '111', 'OUTRO', 'CX', null, null)`, [a])
      const lg = (await t.db.query(`select insumo_id, fator from fin_insumo_ligacoes where codigo = 'OUTRO'`)).rows
      expect(lg).toEqual([{ insumo_id: null, fator: null }])
      // Religar troca a ligação (upsert).
      await t.db.query(`select fin_ligar_item($1, '111', 'OUTRO', 'CX', $2, 1)`, [a, ovo])
      expect(await contar('fin_insumo_ligacoes')).toBe(2)

      await expect(t.db.query(`select fin_ligar_item($1, '111', 'X', 'CX', $2, 0)`, [a, ovo])).rejects.toMatchObject({ code: '23514' })
      await t.as(U.gerente)
      await expect(t.db.query(`select fin_ligar_item($1, '111', 'Y', 'CX', $2, 1)`, [a, ovo])).rejects.toMatchObject(priv)
    })

    it('a mesma nota com CX e depois UN: o fator do CX não vale para UN; UN aparece para confirmar e ganha fator próprio', async () => {
      const ovo = await novoInsumo('Ovo', 'un')
      await nota('111', 10, [[1, 'OVO', 5400, 'CX']])
      await t.as(U.dona)
      await t.db.query(`select fin_ligar_item($1, '111', 'OVO', 'CX', $2, 12)`, [a, ovo])
      await t.db.exec('reset role')
      expect(await precosDe(ovo)).toMatchObject([{ preco_cents: '450' }])

      const nfUn = await nota('111', 2, [[1, 'OVO', 95, ' un ']])
      await t.asService()
      expect((await t.db.query<{ n: number }>(`select fin_insumos_da_nota($1) as n`, [nfUn])).rows[0].n).toBe(0)
      await t.db.exec('reset role')
      expect(await precosDe(ovo)).toHaveLength(1)
      await t.as(U.dona)
      expect(await semInsumo()).toEqual([['111', 'OVO', ' un ']])

      // Ligar o UN (unidade normalizada) grava o preço da nota UN com fator 1 e não mexe no CX.
      await t.db.query(`select fin_ligar_item($1, '111', 'OVO', ' un ', $2, 1)`, [a, ovo])
      expect(await semInsumo()).toEqual([])
      const lgs = (await t.db.query<{ unidade_nota: string; fator: string }>(
        `select unidade_nota, fator::text from fin_insumo_ligacoes order by unidade_nota`)).rows
      expect(lgs).toEqual([{ unidade_nota: 'CX', fator: '12' }, { unidade_nota: 'UN', fator: '1' }])
      await t.db.exec('reset role')
      expect((await precosDe(ovo)).map((p) => p.preco_cents)).toEqual(['450', '95'])
    })

    it('ignorar vale só para a unidade ignorada', async () => {
      await nota('111', 5, [[1, 'GAS', 9000, 'CX']])
      await nota('111', 2, [[1, 'GAS', 900, 'UN']])
      await t.as(U.dona)
      await t.db.query(`select fin_ligar_item($1, '111', 'GAS', 'cx', null, null)`, [a])
      expect(await semInsumo()).toEqual([['111', 'GAS', 'UN']])
    })

    it('preço da nota usa valor total ÷ quantidade, arredondando uma vez só', async () => {
      const queijo = await novoInsumo('Queijo', 'kg')
      await ligar('111', 'QJ', queijo, 0.1, 'UN') // 1 UN da nota = 100 g
      const nf = await nota('111', 1, [[1, 'QJ', 333, 'UN', 3, 1000]])
      await t.asService()
      await t.db.query(`select fin_insumos_da_nota($1)`, [nf])
      await t.db.exec('reset role')
      expect(await precosDe(queijo)).toMatchObject([{ preco_cents: '3333' }]) // e não round(333 ÷ 0,1) = 3330
    })

    it('fin_itens_sem_insumo não lista item sem valor unitário', async () => {
      await nota('111', 2, [[1, 'SEMVALOR', null], [2, 'COMVALOR', 100]])
      await t.as(U.dona)
      expect(await semInsumo()).toEqual([['111', 'COMVALOR', 'CX']])
    })

    it('desligar (apagar a ligação) faz o item voltar para os itens sem insumo', async () => {
      const ovo = await novoInsumo('Ovo', 'un')
      await nota('111', 2, [[1, 'OVO', 5400]])
      await t.as(U.dona)
      await t.db.query(`select fin_ligar_item($1, '111', 'OVO', 'CX', $2, 12)`, [a, ovo])
      expect(await semInsumo()).toEqual([])
      const d = await t.db.query(
        `delete from fin_insumo_ligacoes where restaurant_id = $1 and emitente_cnpj = '111' and codigo = 'OVO' and unidade_nota = 'CX'`, [a])
      expect(d.affectedRows).toBe(1)
      expect(await semInsumo()).toEqual([['111', 'OVO', 'CX']])
    })

    it('fin_ligacoes lista fornecedor, produto, unidade, insumo ou ignorado e fator; vazio para gerente', async () => {
      const ovo = await novoInsumo('Ovo', 'un')
      await nota('111', 2, [[1, 'OVO', 5400], [2, 'GAS', 9000]])
      await t.as(U.dona)
      await t.db.query(`select fin_ligar_item($1, '111', 'OVO', 'CX', $2, 12)`, [a, ovo])
      await t.db.query(`select fin_ligar_item($1, '111', 'GAS', 'CX', null, null)`, [a])
      await t.db.query(`select fin_ligar_item($1, '999', 'SEMNOTA', 'kg', $2, 1)`, [a, ovo])
      const rows = (await t.db.query<Record<string, unknown>>(`select * from fin_ligacoes($1)`, [a])).rows
      expect(rows.map((r) => ({ ...r, fator: r.fator === null ? null : Number(r.fator) }))).toEqual([
        { emitente_cnpj: '999', emitente_nome: null, codigo: 'SEMNOTA', unidade_nota: 'KG', descricao: null, insumo_id: ovo, insumo_nome: 'Ovo', fator: 1 },
        { emitente_cnpj: '111', emitente_nome: 'Fornecedor 111', codigo: 'GAS', unidade_nota: 'CX', descricao: 'Produto GAS', insumo_id: null, insumo_nome: null, fator: null },
        { emitente_cnpj: '111', emitente_nome: 'Fornecedor 111', codigo: 'OVO', unidade_nota: 'CX', descricao: 'Produto OVO', insumo_id: ovo, insumo_nome: 'Ovo', fator: 12 },
      ])
      await t.as(U.gerente)
      expect((await t.db.query(`select * from fin_ligacoes($1)`, [a])).rows).toEqual([])
      await t.as(U.donaB)
      expect((await t.db.query(`select * from fin_ligacoes($1)`, [a])).rows).toEqual([])
    })

    describe('unidade do insumo não muda se ele já está em uso', () => {
      const usos: [string, (ins: string) => Promise<unknown>][] = [
        ['preço', (ins) => preco(ins, 500)],
        ['linha de receita', async (ins) => linha({ prato: await novoPrato('Bolo') }, { insumo: ins }, 100)],
        ['ligação com nota', (ins) => ligar('111', 'X', ins, 1)],
      ]
      for (const [nome, usar] of usos) {
        it(`com ${nome}: trocar a unidade dá unidade_em_uso; trocar o nome passa`, async () => {
          const ins = await novoInsumo('Açúcar', 'kg')
          await usar(ins)
          await t.as(U.dona)
          await expect(t.db.query(`update fin_insumos set unidade = 'un' where id = $1`, [ins])).rejects.toThrow(/unidade_em_uso/)
          await t.db.query(`update fin_insumos set nome = 'Açúcar refinado', unidade = 'kg' where id = $1`, [ins])
          expect((await t.db.query<{ nome: string; unidade: string }>(`select nome, unidade from fin_insumos where id = $1`, [ins])).rows)
            .toEqual([{ nome: 'Açúcar refinado', unidade: 'kg' }])
        })
      }

      it('sem uso, a unidade pode mudar', async () => {
        const ins = await novoInsumo('Açúcar', 'kg')
        await ligar('111', 'IGN', null, null) // ligação ignorada não conta como uso
        await t.as(U.dona)
        await t.db.query(`update fin_insumos set unidade = 'un' where id = $1`, [ins])
        expect((await t.db.query<{ unidade: string }>(`select unidade from fin_insumos where id = $1`, [ins])).rows[0].unidade).toBe('un')
      })
    })
  })

  describe('fin_salvar_receita', () => {
    const salvar = (rid: string, prato: string | null, prep: string | null, linhas: unknown[]) =>
      t.db.query(`select fin_salvar_receita($1, $2, $3, $4::jsonb)`, [rid, prato, prep, JSON.stringify(linhas)])
    const ordens = async (col: string, id: string) =>
      (await t.db.query<{ q: string }>(`select quantidade::text as q from fin_receita_linhas where ${col} = $1 order by ordem`, [id])).rows.map((r) => r.q)

    it('troca as linhas do prato', async () => {
      await t.as(U.dona)
      await salvar(a, prato, null, [{ insumo_id: insumo, quantidade: 100, fator_correcao: 1.1, ordem: 0 }])
      expect(await ordens('menu_item_id', prato)).toEqual(['100'])
      await salvar(a, prato, null, [{ insumo_id: insumo, quantidade: 200, ordem: 0 }, { insumo_id: insumo, quantidade: 50, ordem: 1 }])
      expect(await ordens('menu_item_id', prato)).toEqual(['200', '50'])
      await salvar(a, prato, null, [])
      expect(await ordens('menu_item_id', prato)).toEqual([])
    })

    it('com ciclo, mantém a receita antiga', async () => {
      await t.as(U.dona)
      const p1 = await preparo(a, 'P1')
      const p2 = await preparo(a, 'P2')
      await salvar(a, null, p2, [{ componente_preparo_id: p1, quantidade: 5, ordem: 0 }])
      await salvar(a, null, p1, [{ insumo_id: insumo, quantidade: 7, ordem: 0 }])
      await expect(salvar(a, null, p1, [{ insumo_id: insumo, quantidade: 9, ordem: 0 }, { componente_preparo_id: p2, quantidade: 1, ordem: 1 }]))
        .rejects.toThrow(/ciclo_preparo/)
      expect(await ordens('preparo_id', p1)).toEqual(['7'])
    })

    it('gerente recebe 42501 e nada muda', async () => {
      await t.as(U.dona)
      await salvar(a, prato, null, [{ insumo_id: insumo, quantidade: 100, ordem: 0 }])
      await t.as(U.gerente)
      await expect(salvar(a, prato, null, [])).rejects.toMatchObject(priv)
      await t.as(U.dona)
      expect(await ordens('menu_item_id', prato)).toEqual(['100'])
    })

    it('o dono precisa ser do restaurante e exatamente um dos dois', async () => {
      await t.as(U.dona)
      const pb = await preparo(b, 'PB').catch(() => null)
      const pa = await preparo(a, 'PA')
      await expect(salvar(a, null, pb ?? '00000000-0000-0000-0000-0000000000ff', [])).rejects.toMatchObject(priv)
      await expect(salvar(a, prato, pa, [])).rejects.toMatchObject({ code: '22023' })
      await expect(salvar(a, null, null, [])).rejects.toMatchObject({ code: '22023' })
      await t.as(U.donaB)
      await expect(salvar(b, prato, null, [])).rejects.toMatchObject(priv)
    })
  })
})
