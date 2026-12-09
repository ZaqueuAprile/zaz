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

const CHAVE = '35261012345678000195550010000001231000001230'
const CHAVE2 = '35261012345678000195550010000001241000001240'
const priv = { code: '42501' }

describe('notas da SEFAZ (banco)', () => {
  let t: Db
  let a: string
  let b: string
  let carnes: string
  let nfe: string
  let lanc: string

  beforeEach(async () => {
    t = await createTestDb()
    a = (await t.db.query<{ id: string }>(`insert into restaurants (name, instance, team_phone) values ('A', 'ia', '1') returning id`)).rows[0].id
    b = (await t.db.query<{ id: string }>(`insert into restaurants (name, instance, team_phone) values ('B', 'ib', '2') returning id`)).rows[0].id
    await membro(t, a, U.dona, 'dona')
    await membro(t, a, U.gerente, 'gerente')
    await membro(t, a, U.suporte, 'suporte')
    await membro(t, b, U.donaB, 'dona')
    await t.db.query(`update fin_settings set gerente_liberada = true where restaurant_id = $1`, [a])
    carnes = (await t.db.query<{ id: string }>(
      `select id from fin_accounts where restaurant_id = $1 and name = 'Carnes e frango' and level = 'folha'`, [a])).rows[0].id
    await t.asService()
    nfe = (await t.db.query<{ id: string }>(
      `insert into fin_nfe (restaurant_id, chave, numero, serie, emitida_em, emitente_cnpj, emitente_nome, valor_cents, situacao, origem, xml_path)
       values ($1, $2, '123', '1', '2026-10-05', '12345678000195', 'Frigorífico X', 5000, 'lancada', 'sefaz', $3) returning id`,
      [a, CHAVE, `${a}/nfe/${CHAVE}.xml`])).rows[0].id
    await t.db.query(
      `insert into fin_nfe_itens (nfe_id, n, descricao, quantidade, valor_unit_cents, valor_cents) values ($1, 1, 'Carne', 2.5, 2000, 5000)`, [nfe])
    lanc = (await t.db.query<{ id: string }>(
      `insert into fin_entries (restaurant_id, kind, amount_cents, description, competence_on, status, origin, receipt_path)
       values ($1, 'saida', 5000, 'NF 123 — Frigorífico X', '2026-10-05', 'a_conferir', 'sefaz', $2) returning id`,
      [a, `${a}/nfe/${CHAVE}.xml`])).rows[0].id
    await t.db.query(`insert into fin_nfe_lancamentos (nfe_id, entry_id, parcela) values ($1, $2, 1)`, [nfe, lanc])
    await t.db.query(
      `insert into fin_nfe_sync (restaurant_id, ult_nsu, max_nsu, ultima_em, proxima_em, ultimo_status, notas_ultima)
       values ($1, '000000000000010', '000000000000010', '2026-10-06T10:00:00Z', '2026-10-06T11:00:00Z', 'ok', 3)`, [a])
    await t.db.query(
      `insert into fin_nfe_certificados (restaurant_id, pfx_cifrado, senha_cifrada, cnpj, titular, valido_ate)
       values ($1, 'x', 'y', '12345678000195', 'Restaurante A', '2027-05-01')`, [a])
  })

  const contar = async (tabela: string) =>
    Number((await t.db.query<{ n: string }>(`select count(*) as n from ${tabela}`)).rows[0].n)

  describe('leitura', () => {
    it('gerente liberada não vê nota, itens, ligação nem sincronização', async () => {
      await t.as(U.gerente)
      for (const tb of ['fin_nfe', 'fin_nfe_itens', 'fin_nfe_lancamentos', 'fin_nfe_sync']) expect(await contar(tb)).toBe(0)
    })

    it('dona e suporte veem; outro restaurante não', async () => {
      for (const u of [U.dona, U.suporte]) {
        await t.as(u)
        for (const tb of ['fin_nfe', 'fin_nfe_itens', 'fin_nfe_lancamentos', 'fin_nfe_sync']) expect(await contar(tb)).toBe(1)
      }
      await t.as(U.donaB)
      for (const tb of ['fin_nfe', 'fin_nfe_itens', 'fin_nfe_lancamentos', 'fin_nfe_sync']) expect(await contar(tb)).toBe(0)
    })

    it('lançamento sefaz a conferir some para a gerente e aparece depois de aprovado', async () => {
      await t.as(U.gerente)
      expect(await contar('fin_entries')).toBe(0)
      await t.as(U.dona)
      expect(await contar('fin_entries')).toBe(1)
      await t.db.query(`update fin_entries set account_id = $2, status = 'confirmado' where id = $1`, [lanc, carnes])
      await t.as(U.gerente)
      expect(await contar('fin_entries')).toBe(1)
    })

    it('nada do app escreve nas tabelas de nota', async () => {
      await t.as(U.dona)
      await expect(t.db.query(`update fin_nfe set motivo = 'x'`)).rejects.toMatchObject(priv)
      await expect(t.db.query(`delete from fin_nfe_itens`)).rejects.toMatchObject(priv)
      await expect(t.db.query(`update fin_nfe_sync set ultimo_status = 'x'`)).rejects.toMatchObject(priv)
    })
  })

  describe('certificados', () => {
    it('inacessível a dona, suporte e anônimo', async () => {
      for (const u of [U.dona, U.suporte, null]) {
        await t.as(u)
        await expect(t.db.query(`select * from fin_nfe_certificados`)).rejects.toMatchObject(priv)
        await expect(t.db.query(`delete from fin_nfe_certificados`)).rejects.toMatchObject(priv)
      }
    })

    it('service role lê', async () => {
      await t.asService()
      expect(await contar('fin_nfe_certificados')).toBe(1)
    })
  })

  describe('chave', () => {
    it('duplicada no mesmo restaurante falha; em outro passa', async () => {
      await t.asService()
      const ins = (rid: string, chave: string) => t.db.query(
        `insert into fin_nfe (restaurant_id, chave, emitida_em, emitente_cnpj, emitente_nome, valor_cents, situacao, origem)
         values ($1, $2, '2026-10-05', '12345678000195', 'X', 1, 'resumo', 'xml')`, [rid, chave])
      await expect(ins(a, CHAVE)).rejects.toMatchObject({ code: '23505' })
      await ins(b, CHAVE)
      await ins(a, CHAVE2)
    })

    it('chave sem 44 dígitos, situação e origem inválidas falham', async () => {
      await t.asService()
      const ins = (chave: string, situacao: string, origem: string) => t.db.query(
        `insert into fin_nfe (restaurant_id, chave, emitida_em, emitente_cnpj, emitente_nome, valor_cents, situacao, origem)
         values ($1, $2, '2026-10-05', '12345678000195', 'X', 1, $3, $4)`, [b, chave, situacao, origem])
      await expect(ins('123', 'resumo', 'xml')).rejects.toMatchObject({ code: '23514' })
      await expect(ins(CHAVE2, 'qualquer', 'xml')).rejects.toMatchObject({ code: '23514' })
      await expect(ins(CHAVE2, 'resumo', 'bot')).rejects.toMatchObject({ code: '23514' })
    })

    it('apagar o lançamento remove a ligação (cascade)', async () => {
      await t.asService()
      await t.db.query(`delete from fin_entries where id = $1`, [lanc])
      expect(await contar('fin_nfe_lancamentos')).toBe(0)
      expect(await contar('fin_nfe')).toBe(1)
    })
  })

  describe('fin_set_cnpj', () => {
    it('só suporte; grava dígitos e UF', async () => {
      await t.as(U.suporte)
      await t.db.query(`select fin_set_cnpj($1, '12.345.678/0001-95', 'SP')`, [a])
      await t.asService()
      expect((await t.db.query<{ cnpj: string }>(`select cnpj from restaurants where id = $1`, [a])).rows[0].cnpj).toBe('12345678000195')
      expect((await t.db.query<{ uf: string }>(`select uf from fin_settings where restaurant_id = $1`, [a])).rows[0].uf).toBe('SP')
    })

    it('dona e gerente não; suporte de outro restaurante não', async () => {
      for (const u of [U.dona, U.gerente, U.donaB]) {
        await t.as(u)
        await expect(t.db.query(`select fin_set_cnpj($1, '12345678000195', 'BA')`, [a])).rejects.toMatchObject(priv)
      }
    })

    it('recusa CNPJ com 13 dígitos e UF inválida', async () => {
      await t.as(U.suporte)
      await expect(t.db.query(`select fin_set_cnpj($1, '1234567800019', 'BA')`, [a])).rejects.toMatchObject({ code: '22023' })
      await expect(t.db.query(`select fin_set_cnpj($1, '12345678000195', 'XX')`, [a])).rejects.toMatchObject({ code: '22023' })
    })

    it('cria a configuração se faltar e padrão da UF é BA', async () => {
      await t.asService()
      await t.db.query(`delete from fin_settings where restaurant_id = $1`, [b])
      await t.db.query(`insert into members (restaurant_id, user_id, role, name, pin_hash) values ($1, $2, 'suporte', 's', 'h')`, [b, U.suporte])
      await t.as(U.suporte)
      await t.db.query(`select fin_set_cnpj($1, '98765432000198', 'MG')`, [b])
      await t.asService()
      expect((await t.db.query<{ uf: string }>(`select uf from fin_settings where restaurant_id = $1`, [b])).rows[0].uf).toBe('MG')
      expect((await t.db.query<{ uf: string }>(`select uf from fin_settings where restaurant_id = $1`, [a])).rows[0].uf).toBe('BA')
    })
    it('trocar o CNPJ zera a busca; certificado de outra raiz é apagado', async () => {
      await t.db.query(`update restaurants set cnpj = '12345678000195' where id = $1`, [a])
      await t.as(U.suporte)
      await t.db.query(`select fin_set_cnpj($1, '12345678000195', 'BA')`, [a])
      await t.asService()
      // mesmo CNPJ: nada muda
      expect((await t.db.query<{ ult_nsu: string }>(`select ult_nsu from fin_nfe_sync where restaurant_id = $1`, [a])).rows[0].ult_nsu)
        .toBe('000000000000010')
      await t.as(U.suporte)
      // mesma raiz (filial): busca zerada, certificado fica
      await t.db.query(`select fin_set_cnpj($1, '12.345.678/0002-76', 'BA')`, [a])
      await t.asService()
      expect((await t.db.query(`select ult_nsu, max_nsu, proxima_em, ultimo_erro from fin_nfe_sync where restaurant_id = $1`, [a])).rows[0])
        .toEqual({ ult_nsu: '000000000000000', max_nsu: '000000000000000', proxima_em: null, ultimo_erro: null })
      expect(await contar('fin_nfe_certificados')).toBe(1)
      await t.db.query(`update fin_nfe_sync set ult_nsu = '000000000000020' where restaurant_id = $1`, [a])
      await t.as(U.suporte)
      // outra raiz: certificado apagado e busca zerada
      await t.db.query(`select fin_set_cnpj($1, '98765432000198', 'BA')`, [a])
      await t.asService()
      expect(await contar('fin_nfe_certificados')).toBe(0)
      expect((await t.db.query<{ ult_nsu: string }>(`select ult_nsu from fin_nfe_sync where restaurant_id = $1`, [a])).rows[0].ult_nsu)
        .toBe('000000000000000')
    })

    it('UF só muda pelo suporte (ou pelo servidor)', async () => {
      await t.as(U.dona)
      await expect(t.db.query(`update fin_settings set uf = 'SP' where restaurant_id = $1`, [a])).rejects.toMatchObject(priv)
      // a dona continua mexendo no resto da configuração
      await t.db.query(`update fin_settings set gerente_liberada = false where restaurant_id = $1`, [a])
      await t.as(U.suporte)
      await t.db.query(`update fin_settings set uf = 'SP' where restaurant_id = $1`, [a])
      await t.asService()
      await t.db.query(`update fin_settings set uf = 'RJ' where restaurant_id = $1`, [a])
      expect((await t.db.query<{ uf: string }>(`select uf from fin_settings where restaurant_id = $1`, [a])).rows[0].uf).toBe('RJ')
    })
  })

  describe('ciência', () => {
    it('fin_nfe tem ciencia_em, nula ao nascer', async () => {
      await t.asService()
      expect((await t.db.query(`select ciencia_em from fin_nfe where id = $1`, [nfe])).rows[0]).toEqual({ ciencia_em: null })
    })
  })

  describe('fin_nfe_cert_status', () => {
    it('admin recebe os campos públicos', async () => {
      for (const u of [U.dona, U.suporte]) {
        await t.as(u)
        const r = (await t.db.query<Record<string, unknown>>(`select * from fin_nfe_cert_status($1)`, [a])).rows
        expect(r).toHaveLength(1)
        expect(r[0]).toMatchObject({ cnpj: '12345678000195', titular: 'Restaurante A', ultimo_status: 'ok', notas_ultima: 3 })
        expect(Object.keys(r[0]).sort()).toEqual(
          ['cnpj', 'notas_ultima', 'proxima_em', 'titular', 'ultima_em', 'ultimo_erro', 'ultimo_status', 'valido_ate'])
      }
    })

    it('gerente e outro restaurante recebem nada', async () => {
      await t.as(U.gerente)
      expect((await t.db.query(`select * from fin_nfe_cert_status($1)`, [a])).rows).toHaveLength(0)
      await t.as(U.donaB)
      expect((await t.db.query(`select * from fin_nfe_cert_status($1)`, [a])).rows).toHaveLength(0)
    })
  })

  describe('fin_nfe_dismiss_alert', () => {
    it('admin dispensa; gerente não', async () => {
      await t.as(U.gerente)
      await expect(t.db.query(`select fin_nfe_dismiss_alert($1)`, [nfe])).rejects.toMatchObject(priv)
      await t.as(U.dona)
      await t.db.query(`select fin_nfe_dismiss_alert($1)`, [nfe])
      expect((await t.db.query<{ alerta_dispensado: boolean }>(`select alerta_dispensado from fin_nfe`)).rows[0].alerta_dispensado).toBe(true)
    })
  })

  describe('arquivos em nfe/ no storage', () => {
    const pode = async (path: string) => (await t.db.query<{ ler: boolean; gravar: boolean }>(
      `select fin_can_see_receipt($1) as ler, fin_can_write_receipt($1) as gravar`, [path])).rows[0]

    it('segue a regra de bot/', async () => {
      const arq = `${a}/nfe/${CHAVE}.xml`
      const solto = `${a}/nfe/x.xml`
      await t.as(U.gerente)
      expect(await pode(arq)).toEqual({ ler: false, gravar: false })
      expect(await pode(solto)).toEqual({ ler: false, gravar: false })
      for (const u of [U.dona, U.suporte]) {
        await t.as(u)
        expect(await pode(arq)).toEqual({ ler: true, gravar: false })
        expect(await pode(solto)).toEqual({ ler: true, gravar: false })
      }
      await t.as(U.dona)
      await t.db.query(`update fin_entries set account_id = $2, status = 'confirmado' where id = $1`, [lanc, carnes])
      await t.as(U.gerente)
      expect(await pode(arq)).toEqual({ ler: true, gravar: false })
      expect(await pode(solto)).toEqual({ ler: false, gravar: false })
      await t.as(U.donaB)
      expect(await pode(arq)).toEqual({ ler: false, gravar: false })
    })

    it('lançamento manual confirmado apontando para nfe/ não abre o arquivo para a gerente', async () => {
      const arq = `${a}/nfe/${CHAVE2}.xml`
      await t.as(U.dona)
      await t.db.query(
        `insert into fin_entries (restaurant_id, kind, amount_cents, description, competence_on, status, origin, receipt_path, account_id)
         values ($1, 'saida', 100, 'manual', '2026-10-05', 'confirmado', 'manual', $2, $3)`, [a, arq, carnes])
      await t.as(U.gerente)
      expect(await pode(arq)).toEqual({ ler: false, gravar: false })
    })
  })
})
