import { describe, expect, it } from 'vitest'
import { FakeSupabase } from '../fake-supabase.ts'
import { createSupabaseNfeStore } from './supabase-store.ts'
import type { NovaNota, NovoLancamentoNfe } from './store.ts'

const R = 'rest-1'
const CHAVE = '35261012345678000195550010000001231000001234'

function montar() {
  const db = new FakeSupabase()
  const store = createSupabaseNfeStore(db as never)
  return { db, store }
}

const nota: NovaNota = {
  restaurantId: R, chave: CHAVE, numero: '123', serie: '1', emitidaEm: '2026-12-01', emitenteCnpj: '12345678000195',
  emitenteNome: 'Gelo Norte', valorCents: 12345, situacao: 'resumo', motivo: null, origem: 'xml', xmlPath: null,
  alertaDispensado: false, canceladaEm: null,
}

const lanc: NovoLancamentoNfe = {
  restaurantId: R, kind: 'saida', amountCents: 5000, description: 'NF 123 — Gelo', supplier: 'Gelo Norte', accountId: 'a1',
  competenceOn: '2026-12-01', dueOn: '2026-12-10', paidOn: null, paymentMethod: null, receiptPath: 'p', status: 'a_conferir', origin: 'sefaz',
}

describe('createSupabaseNfeStore', () => {
  it('precosDosInsumos chama a rpc fin_insumos_da_nota; erro vira exceção', async () => {
    const { db, store } = montar()
    db.rpcHandlers.fin_insumos_da_nota = () => ({ data: 2, error: null })
    await store.precosDosInsumos('nfe-1')
    expect(db.rpcCalls).toEqual([{ fn: 'fin_insumos_da_nota', args: { p_nfe_id: 'nfe-1' } }])
    db.rpcHandlers.fin_insumos_da_nota = () => ({ data: null, error: { message: 'boom' } })
    await expect(store.precosDosInsumos('nfe-1')).rejects.toThrow('fin_insumos_da_nota')
  })

  it('restaurante devolve o cnpj ou null', async () => {
    const { db, store } = montar()
    db.tables.restaurants = [{ id: R, cnpj: '12345678000195' }]
    expect(await store.restaurante(R)).toEqual({ cnpj: '12345678000195' })
    expect(await store.restaurante('outro')).toBeNull()
  })

  it('restaurante devolve só os dígitos do cnpj', async () => {
    const { db, store } = montar()
    db.tables.restaurants = [{ id: R, cnpj: '12.345.678/0001-95' }]
    expect(await store.restaurante(R)).toEqual({ cnpj: '12345678000195' })
  })

  it('inserirNota grava em snake_case, notaPorChave lê de volta; 23505 vira null', async () => {
    const { db, store } = montar()
    const r = await store.inserirNota(nota)
    expect(r?.id).toBeTruthy()
    expect(db.tables.fin_nfe[0]).toMatchObject({
      restaurant_id: R, chave: CHAVE, numero: '123', emitida_em: '2026-12-01', emitente_cnpj: '12345678000195',
      valor_cents: 12345, situacao: 'resumo', origem: 'xml', alerta_dispensado: false, cancelada_em: null,
    })
    expect(await store.notaPorChave(R, CHAVE)).toEqual({ ...nota, id: r!.id })
    expect(await store.notaPorChave(R, 'x')).toBeNull()
    db.failNext = { table: 'fin_nfe', error: { message: 'duplicate', code: '23505' } }
    expect(await store.inserirNota(nota)).toBeNull()
    db.failNext = { table: 'fin_nfe', error: { message: 'boom', code: '42501' } }
    await expect(store.inserirNota(nota)).rejects.toThrow('boom')
  })

  it('reivindicar é um único update condicional e liberar limpa a reserva', async () => {
    const { db, store } = montar()
    const { id } = (await store.inserirNota(nota))!
    const t0 = new Date('2026-12-10T10:00:00.000Z')
    db.log.length = 0
    expect(await store.reivindicar(id, t0)).toBe(true)
    expect(db.log).toHaveLength(1)
    expect(db.log[0].filters).toContain('or(processando_ate.is.null,processando_ate.lt.2026-12-10T10:00:00.000Z)')
    expect(db.tables.fin_nfe[0].processando_ate).toBe('2026-12-10T10:02:00.000Z')
    expect(await store.reivindicar(id, new Date('2026-12-10T10:01:00.000Z'))).toBe(false)
    expect(await store.reivindicar(id, new Date('2026-12-10T10:03:00.000Z'))).toBe(true)
    await store.liberar(id)
    expect(db.tables.fin_nfe[0].processando_ate).toBeNull()
    expect(await store.reivindicar(id, new Date('2026-12-10T10:03:30.000Z'))).toBe(true)
  })

  it('atualizarNota mapeia campos; situacao lancada só vale sobre resumo/recusada', async () => {
    const { db, store } = montar()
    const { id } = (await store.inserirNota(nota))!
    await store.atualizarNota(id, { numero: '9', xmlPath: 'x/y.xml', motivo: 'm' })
    expect(db.tables.fin_nfe[0]).toMatchObject({ numero: '9', xml_path: 'x/y.xml', motivo: 'm' })
    await store.atualizarNota(id, { situacao: 'lancada', motivo: null })
    expect(db.tables.fin_nfe[0]).toMatchObject({ situacao: 'lancada', motivo: null })
    // cancelada concorrente não é sobrescrita
    db.tables.fin_nfe[0].situacao = 'cancelada'
    await store.atualizarNota(id, { situacao: 'lancada' })
    expect(db.tables.fin_nfe[0].situacao).toBe('cancelada')
    // outras atualizações são incondicionais
    await store.atualizarNota(id, { situacao: 'resumo' })
    expect(db.tables.fin_nfe[0].situacao).toBe('resumo')
    await store.atualizarNota(id, {})
  })

  it('gravarItens substitui os itens da nota', async () => {
    const { db, store } = montar()
    const { id } = (await store.inserirNota(nota))!
    const item = { n: 1, codigo: 'c', descricao: 'Gelo', ncm: '1', cfop: '5102', unidade: 'KG', quantidade: '2.0000', valorUnitCents: 100, valorCents: 200 }
    await store.gravarItens(id, [item, { ...item, n: 2 }])
    await store.gravarItens(id, [item])
    expect(db.tables.fin_nfe_itens).toHaveLength(1)
    expect(db.tables.fin_nfe_itens[0]).toMatchObject({
      nfe_id: id, n: 1, codigo: 'c', descricao: 'Gelo', ncm: '1', cfop: '5102', unidade: 'KG', quantidade: '2.0000', valor_unit_cents: 100, valor_cents: 200,
    })
  })

  it('ligarLancamento e parcelasLigadas', async () => {
    const { db, store } = montar()
    await store.ligarLancamento('n1', 'e1', 1, null)
    await store.ligarLancamento('n1', 'e2', 2, 'e0')
    await store.ligarLancamento('n2', 'e3', 1, null)
    expect(db.tables.fin_nfe_lancamentos[1]).toMatchObject({ nfe_id: 'n1', entry_id: 'e2', parcela: 2, duplicate_of: 'e0' })
    expect(await store.parcelasLigadas('n1')).toEqual([{ parcela: 1, entryId: 'e1' }, { parcela: 2, entryId: 'e2' }])
  })

  it('salvarXml sobe para fin-comprovantes como application/xml com upsert', async () => {
    const { db, store } = montar()
    await store.salvarXml(`${R}/nfe/${CHAVE}.xml`, '<a>é</a>')
    expect(db.uploads[0]).toMatchObject({ bucket: 'fin-comprovantes', path: `${R}/nfe/${CHAVE}.xml`, options: { upsert: true, contentType: 'application/xml' } })
    expect(new TextDecoder().decode(db.uploads[0].bytes)).toBe('<a>é</a>')
    db.uploadError = { message: 'falhou' }
    await expect(store.salvarXml('p', '<a/>')).rejects.toThrow('falhou')
  })

  it('classificacao reaproveita a leitura do bot', async () => {
    const { db, store } = montar()
    db.tables.fin_accounts = [{ id: 'a1', restaurant_id: R, parent_id: null, level: 'folha', dre_group: 'cmv', partner_kind: null, active: true }]
    db.tables.fin_aliases = [{ restaurant_id: R, text_norm: 'gelo', account_id: 'a1' }]
    const c = await store.classificacao(R)
    expect(c.contas).toEqual([{ id: 'a1', dreGroup: 'cmv', partner: false, active: true, level: 'folha' }])
    expect(c.aliases.get('gelo')).toBe('a1')
    expect(c.historico).toEqual([])
  })

  it('findDuplicate usa tipo, valor, status e janela de 3 dias, sem os ignorados', async () => {
    const { db, store } = montar()
    const base = { restaurant_id: R, kind: 'saida', amount_cents: 5000, status: 'a_conferir', paid_on: null }
    db.tables.fin_entries = [
      { id: 'e1', ...base, competence_on: '2026-12-02', created_at: '1' },
      { id: 'e2', ...base, competence_on: '2026-12-03', created_at: '2' },
      { id: 'e3', ...base, competence_on: '2026-12-03', status: 'descartado', created_at: '3' },
      { id: 'e4', ...base, competence_on: '2026-12-20', created_at: '4' },
      { id: 'e5', ...base, competence_on: '2026-11-01', paid_on: '2026-12-04', created_at: '0' },
    ]
    const p = { restaurantId: R, kind: 'saida' as const, amountCents: 5000, data: '2026-12-01', ignorar: [] as string[] }
    expect(await store.findDuplicate(p)).toBe('e2')
    expect(await store.findDuplicate({ ...p, ignorar: ['e2'] })).toBe('e1')
    expect(await store.findDuplicate({ ...p, ignorar: ['e2', 'e1'] })).toBe('e5')
    expect(await store.findDuplicate({ ...p, ignorar: ['e2', 'e1', 'e5'] })).toBeNull()
    expect(await store.findDuplicate({ ...p, amountCents: 1 })).toBeNull()
  })

  it('insertEntry grava origem sefaz; FIN01 vira mes_fechado; outros erros só o código', async () => {
    const { db, store } = montar()
    const r = await store.insertEntry(lanc)
    expect('id' in r && r.id).toBeTruthy()
    expect(db.tables.fin_entries[0]).toMatchObject({
      restaurant_id: R, kind: 'saida', amount_cents: 5000, account_id: 'a1', competence_on: '2026-12-01', due_on: '2026-12-10',
      paid_on: null, receipt_path: 'p', status: 'a_conferir', origin: 'sefaz',
    })
    db.failNext = { table: 'fin_entries', error: { message: 'mes_fechado', code: 'FIN01' } }
    expect(await store.insertEntry(lanc)).toEqual({ erro: 'mes_fechado' })
    db.failNext = { table: 'fin_entries', error: { message: 'dado secreto', code: '23514' } }
    expect(await store.insertEntry(lanc)).toEqual({ erro: 'outro', detalhe: '23514' })
    db.failNext = { table: 'fin_entries', error: { message: 'dado secreto' } }
    expect(await store.insertEntry(lanc)).toEqual({ erro: 'outro', detalhe: 'desconhecido' })
  })

  it('statusDosLancamentos e descartarAConferir', async () => {
    const { db, store } = montar()
    db.tables.fin_entries = [
      { id: 'e1', status: 'a_conferir' }, { id: 'e2', status: 'confirmado' }, { id: 'e3', status: 'a_conferir' }, { id: 'e9', status: 'a_conferir' },
    ]
    db.tables.fin_nfe_lancamentos = [
      { nfe_id: 'n1', entry_id: 'e1', parcela: 1 }, { nfe_id: 'n1', entry_id: 'e2', parcela: 2 }, { nfe_id: 'n1', entry_id: 'e3', parcela: 3 },
    ]
    expect((await store.statusDosLancamentos('n1')).sort()).toEqual(['a_conferir', 'a_conferir', 'confirmado'])
    expect(await store.statusDosLancamentos('vazia')).toEqual([])
    expect(await store.descartarAConferir('n1')).toEqual({ mesFechado: false })
    expect(db.tables.fin_entries.map((e) => e.status)).toEqual(['descartado', 'confirmado', 'descartado', 'a_conferir'])
  })

  it('descartarAConferir: FIN01 marca mesFechado e deixa o lançamento, seguindo com os demais', async () => {
    const { db, store } = montar()
    db.tables.fin_entries = [{ id: 'e1', status: 'a_conferir' }, { id: 'e2', status: 'a_conferir' }]
    db.tables.fin_nfe_lancamentos = [{ nfe_id: 'n1', entry_id: 'e1', parcela: 1 }, { nfe_id: 'n1', entry_id: 'e2', parcela: 2 }]
    db.failNext = { table: 'fin_entries', error: { message: 'mes_fechado', code: 'FIN01' } }
    const r = await store.descartarAConferir('n1') // o erro cai no update do primeiro lançamento
    expect(r.mesFechado).toBe(true)
    expect(db.tables.fin_entries.map((e) => e.status)).toEqual(['a_conferir', 'descartado'])
  })
})
