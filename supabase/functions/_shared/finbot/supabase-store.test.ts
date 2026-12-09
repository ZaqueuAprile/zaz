import { describe, expect, it } from 'vitest'
import { FakeSupabase } from '../fake-supabase.ts'
import { createSupabaseFinBotStore } from './supabase-store.ts'
import type { NovaMensagem, NovoLancamento } from './store.ts'

const R = 'rest-1'

function montar() {
  const db = new FakeSupabase()
  const store = createSupabaseFinBotStore(db as never)
  return { db, store }
}

const msg: NovaMensagem = {
  externalId: 'ext-1', groupJid: 'g1@g.us', restaurantId: R, senderPhone: '5573', senderName: 'Ana', kind: 'imagem', text: '',
}

const lanc: NovoLancamento = {
  restaurantId: R, kind: 'saida', amountCents: 12345, description: 'Gelo', supplier: 'Gelo Norte', accountId: 'a1',
  competenceOn: '2026-12-01', dueOn: null, paidOn: '2026-12-02', paymentMethod: 'pix', receiptPath: 'p', status: 'a_conferir', origin: 'bot',
}

describe('createSupabaseFinBotStore', () => {
  it('insertMessage grava e devolve o id; 23505 vira null', async () => {
    const { db, store } = montar()
    const id = await store.insertMessage(msg)
    expect(id).toBeTruthy()
    expect(db.tables.fin_bot_messages[0]).toMatchObject({ external_id: 'ext-1', group_jid: 'g1@g.us', restaurant_id: R, kind: 'imagem' })
    db.failNext = { table: 'fin_bot_messages', error: { message: 'duplicate key', code: '23505' } }
    expect(await store.insertMessage(msg)).toBeNull()
  })

  it('insertMessage propaga outros erros', async () => {
    const { db, store } = montar()
    db.failNext = { table: 'fin_bot_messages', error: { message: 'boom', code: '42501' } }
    await expect(store.insertMessage(msg)).rejects.toThrow('boom')
  })

  it('insertEntry devolve mes_fechado para FIN01 (código ou mensagem)', async () => {
    const { db, store } = montar()
    db.failNext = { table: 'fin_entries', error: { message: 'mes_fechado', code: 'FIN01' } }
    expect(await store.insertEntry(lanc)).toEqual({ erro: 'mes_fechado' })
    db.failNext = { table: 'fin_entries', error: { message: 'FIN01: mes_fechado' } }
    expect(await store.insertEntry(lanc)).toEqual({ erro: 'mes_fechado' })
    db.failNext = { table: 'fin_entries', error: { message: 'outra coisa', code: '23514' } }
    expect(await store.insertEntry(lanc)).toEqual({ erro: 'outro', detalhe: '23514' })
  })

  it('insertEntry grava em snake_case e devolve o id', async () => {
    const { db, store } = montar()
    const r = await store.insertEntry(lanc)
    expect('id' in r && r.id).toBeTruthy()
    expect(db.tables.fin_entries[0]).toMatchObject({
      restaurant_id: R, kind: 'saida', amount_cents: 12345, account_id: 'a1', competence_on: '2026-12-01', paid_on: '2026-12-02',
      payment_method: 'pix', receipt_path: 'p', status: 'a_conferir', origin: 'bot',
    })
  })

  it('updateMessage mapeia para snake_case e carimba processed_at só em status terminal', async () => {
    const { db, store } = montar()
    const id = (await store.insertMessage(msg))!
    await store.updateMessage(id, { mediaPath: 'x/y.jpg' })
    expect(db.tables.fin_bot_messages[0]).toMatchObject({ media_path: 'x/y.jpg' })
    expect(db.tables.fin_bot_messages[0].processed_at).toBeUndefined()
    await store.updateMessage(id, { status: 'recebida' })
    expect(db.tables.fin_bot_messages[0].processed_at).toBeUndefined()
    await store.updateMessage(id, { status: 'lancada', entryId: 'e1', duplicateOf: 'e0', error: null })
    expect(db.tables.fin_bot_messages[0]).toMatchObject({ status: 'lancada', entry_id: 'e1', duplicate_of: 'e0', error: null })
    expect(typeof db.tables.fin_bot_messages[0].processed_at).toBe('string')
  })

  it('uploadReceipt usa o bucket fin-comprovantes com upsert e contentType', async () => {
    const { db, store } = montar()
    await store.uploadReceipt('r/bot/e.jpg', new Uint8Array([1]), 'image/jpeg')
    expect(db.uploads[0]).toMatchObject({ bucket: 'fin-comprovantes', path: 'r/bot/e.jpg', options: { upsert: true, contentType: 'image/jpeg' } })
    db.uploadError = { message: 'falhou' }
    await expect(store.uploadReceipt('p', new Uint8Array(), 'image/png')).rejects.toThrow('falhou')
  })

  it('group, registerGroup e restaurant', async () => {
    const { db, store } = montar()
    expect(await store.group('g1')).toBeNull()
    await store.registerGroup('g1', 'Grupo')
    expect(db.tables.fin_bot_groups[0]).toMatchObject({ group_jid: 'g1', name: 'Grupo' })
    db.tables.fin_bot_groups[0].restaurant_id = R
    db.tables.fin_bot_groups[0].active = true
    db.tables.fin_bot_groups[0].linked_at = '2026-12-01T10:00:00+00:00'
    expect(await store.group('g1')).toEqual({ restaurantId: R, active: true, name: 'Grupo', linkedAt: new Date('2026-12-01T10:00:00Z') })
    db.failNext = { table: 'fin_bot_groups', error: { message: 'dup', code: '23505' } }
    await store.registerGroup('g1', 'Outro')
    expect(db.tables.fin_bot_groups[0]).toMatchObject({ name: 'Grupo', restaurant_id: R })
    db.tables.restaurants = [{ id: R, timezone: 'America/Bahia' }]
    expect(await store.restaurant(R)).toEqual({ timezone: 'America/Bahia' })
    expect(await store.restaurant('x')).toBeNull()
  })

  it('registerGroup dá nome ao grupo já existente sem nome, sem mexer no restaurante', async () => {
    const { db, store } = montar()
    db.tables.fin_bot_groups = [{ group_jid: 'g1', name: '', restaurant_id: R, active: true, linked_at: null }]
    db.failNext = { table: 'fin_bot_groups', error: { message: 'dup', code: '23505' } }
    await store.registerGroup('g1', 'Grupo')
    expect(db.tables.fin_bot_groups[0]).toEqual({ group_jid: 'g1', name: 'Grupo', restaurant_id: R, active: true, linked_at: null })
    const upd = db.log.find((l) => l.table === 'fin_bot_groups' && l.op === 'update')
    expect(upd?.payload).toEqual({ name: 'Grupo' })
    expect(upd?.filters).toEqual(expect.arrayContaining(['group_jid=eq.g1', 'name=eq.']))
    expect(await store.group('g1')).toMatchObject({ name: 'Grupo', linkedAt: null })
  })

  it('classificacao marca partner pela conta-pai (partner_kind ou retirada) e mantém inativas', async () => {
    const { db, store } = montar()
    db.tables.fin_accounts = [
      { id: 'c1', restaurant_id: R, parent_id: null, level: 'conta', dre_group: 'retirada', partner_kind: null, active: true },
      { id: 'f1', restaurant_id: R, parent_id: 'c1', level: 'folha', dre_group: 'retirada', partner_kind: null, active: true },
      { id: 'c2', restaurant_id: R, parent_id: null, level: 'conta', dre_group: 'pessoal', partner_kind: 'pro_labore', active: true },
      { id: 'f2', restaurant_id: R, parent_id: 'c2', level: 'folha', dre_group: 'pessoal', partner_kind: null, active: true },
      { id: 'c3', restaurant_id: R, parent_id: null, level: 'conta', dre_group: 'cmv_comida', partner_kind: null, active: true },
      { id: 'f3', restaurant_id: R, parent_id: 'c3', level: 'folha', dre_group: 'cmv_comida', partner_kind: null, active: false },
      { id: 'f4', restaurant_id: R, parent_id: 'c3', level: 'folha', dre_group: 'cmv_comida', partner_kind: null, active: true },
      { id: 'zz', restaurant_id: 'outro', parent_id: null, level: 'conta', dre_group: 'cmv_comida', partner_kind: null, active: true },
    ]
    db.tables.fin_aliases = [
      { restaurant_id: R, text_norm: 'gelo norte', account_id: 'f4' },
      { restaurant_id: 'outro', text_norm: 'x', account_id: 'zz' },
    ]
    db.tables.fin_entries = [
      { restaurant_id: R, status: 'confirmado', account_id: 'f4', supplier: 'Açougue São José', description: 'carne', created_at: '1' },
      { restaurant_id: R, status: 'confirmado', account_id: 'f4', supplier: null, description: 'Gás', created_at: '2' },
      { restaurant_id: R, status: 'a_conferir', account_id: 'f4', supplier: 'Pendente', description: 'x', created_at: '3' },
    ]
    const c = await store.classificacao(R)
    const por = Object.fromEntries(c.contas.map((x) => [x.id, x]))
    expect(por.f1.partner).toBe(true)
    expect(por.f2.partner).toBe(true)
    expect(por.f3).toMatchObject({ partner: false, active: false, level: 'folha', dreGroup: 'cmv_comida' })
    expect(por.f4.partner).toBe(false)
    expect(por.zz).toBeUndefined()
    expect(c.aliases.get('gelo norte')).toBe('f4')
    expect(c.aliases.size).toBe(1)
    // Mesmo texto do histórico do app (Lancar.tsx): descrição e fornecedor.
    expect(c.historico).toEqual([
      { textoNorm: 'carne acougue sao jose', accountId: 'f4' },
      { textoNorm: 'gas', accountId: 'f4' },
    ])
  })

  it('findDuplicate filtra restaurante, tipo, valor, não descartado e ±3 dias (competência ou pagamento)', async () => {
    const { db, store } = montar()
    db.tables.fin_entries = [
      { id: 'e-longe', restaurant_id: R, kind: 'saida', amount_cents: 500, status: 'confirmado', competence_on: '2026-12-20', paid_on: null },
      { id: 'e-pago', restaurant_id: R, kind: 'saida', amount_cents: 500, status: 'a_conferir', competence_on: '2026-11-01', paid_on: '2026-12-12' },
      { id: 'e-desc', restaurant_id: R, kind: 'saida', amount_cents: 500, status: 'descartado', competence_on: '2026-12-10', paid_on: null },
    ]
    const p = { restaurantId: R, kind: 'saida' as const, amountCents: 500, data: '2026-12-10' }
    expect(await store.findDuplicate(p)).toBe('e-pago')
    const filtros = db.log.filter((l) => l.table === 'fin_entries').flatMap((l) => l.filters)
    expect(filtros).toEqual(expect.arrayContaining([
      `restaurant_id=eq.${R}`, 'kind=eq.saida', 'amount_cents=eq.500', 'status=neq.descartado',
      'competence_on=gte.2026-12-07', 'competence_on=lte.2026-12-13', 'paid_on=gte.2026-12-07', 'paid_on=lte.2026-12-13',
    ]))
    expect(await store.findDuplicate({ ...p, data: '2026-12-16' })).toBeNull()
    expect(await store.findDuplicate({ ...p, kind: 'entrada' })).toBeNull()
  })
})
