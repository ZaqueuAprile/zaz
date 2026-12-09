import { describe, expect, it } from 'vitest'
import type { SupabaseClient } from '@supabase/supabase-js'
import { FakeSupabase } from '../../supabase/functions/_shared/fake-supabase.ts'
import { CODE_ALPHABET, cadastrar, randomCode, validateInput } from './cadastro.ts'

const base = { name: 'Aprile Centro', donaName: 'Maria', donaEmail: 'Maria@X.com' }
const asDb = (f: FakeSupabase) => f as unknown as SupabaseClient
/** Fake com um usuário Auth novo por e-mail (o padrão do fake devolve sempre o mesmo id). */
function fakeDb(): FakeSupabase {
  const f = new FakeSupabase()
  f.rpcHandlers.auth_user_id_by_email = () => ({ data: null, error: null })
  const base = f.auth.admin.inviteUserByEmail.bind(f.auth.admin)
  f.auth.admin.inviteUserByEmail = async (email: string, o?: unknown) => {
    const r = await base(email, o)
    return f.authResults.inviteUserByEmail || r.error ? r : { data: { user: { id: `u-${email}` } }, error: null }
  }
  return f
}
const opts = { hubUrl: 'https://u.github.io/zaz/aprile/app/', suporteEmail: 'sup@aprile.com' }

describe('validateInput', () => {
  it('normaliza e aplica padrões', () => {
    const i = validateInput({ ...base, cnpj: '12.345.678/0001-90' })
    expect(i).toMatchObject({ timezone: 'America/Bahia', donaEmail: 'maria@x.com', cnpj: '12345678000190', instance: null })
  })
  it('lista tudo que falta', () => {
    expect(() => validateInput({ cnpj: '123', timezone: 'Lugar/Nenhum', instanceToken: 't' })).toThrow(
      /nome do restaurante.*nome da Dona.*e-mail.*CNPJ.*fuso.*instância/,
    )
  })
})

describe('randomCode', () => {
  it('usa só o alfabeto sem ambiguidade', () => {
    for (let i = 0; i < 50; i++) expect(randomCode()).toMatch(new RegExp(`^[${CODE_ALPHABET}]{6}$`))
  })
})

describe('cadastrar', () => {
  it('cria restaurante, segredo, configuração, Dona e suporte', async () => {
    const f = fakeDb()
    const r = await cadastrar(asDb(f), validateInput({ ...base, instance: 'inst', instanceToken: 'tok' }), opts)
    expect(r.created).toBe(true)
    expect(f.tables.restaurants).toHaveLength(1)
    expect(f.tables.restaurants[0]).toMatchObject({ code: r.code, instance: 'inst' })
    expect(f.tables.restaurant_secrets[0]).toMatchObject({ instance_token: 'tok' })
    expect(f.tables.reservation_settings).toHaveLength(1)
    expect(f.tables.reservation_windows ?? []).toHaveLength(0)
    expect(f.tables.members.map((m) => m.role)).toEqual(['dona', 'suporte'])
    expect(f.authCalls.filter((c) => c.fn === 'inviteUserByEmail').map((c) => c.args[1])).toEqual([
      { redirectTo: opts.hubUrl }, { redirectTo: opts.hubUrl },
    ])
  })

  it('sem convite da Dona: cria o usuário sem mandar e-mail e convida só o suporte', async () => {
    const f = fakeDb()
    const logs: string[] = []
    await cadastrar(asDb(f), validateInput(base), { ...opts, semConviteDona: true, log: (m) => logs.push(m) })
    expect(f.authCalls.filter((c) => c.fn === 'inviteUserByEmail').map((c) => c.args[0])).toEqual(['sup@aprile.com'])
    expect(f.authCalls.filter((c) => c.fn === 'createUser').map((c) => c.args[0])).toEqual([
      { email: 'maria@x.com', email_confirm: true },
    ])
    expect(f.tables.members.map((m) => m.role)).toEqual(['dona', 'suporte'])
    expect(logs.join('\n')).toMatch(/sem convite/i)
  })

  it('sem token não grava segredo e usa instância provisória', async () => {
    const f = fakeDb()
    const r = await cadastrar(asDb(f), validateInput(base), opts)
    expect(f.tables.restaurant_secrets ?? []).toHaveLength(0)
    expect(f.tables.restaurants[0].instance).toBe(`pendente-${r.code.toLowerCase()}`)
  })

  it('rodar de novo não duplica e devolve o mesmo código', async () => {
    const f = fakeDb()
    const input = validateInput({ ...base, cnpj: '12345678000190' })
    const a = await cadastrar(asDb(f), input, opts)
    const b = await cadastrar(asDb(f), input, opts)
    expect(b).toMatchObject({ code: a.code, created: false })
    expect(f.tables.restaurants).toHaveLength(1)
    expect(f.tables.members).toHaveLength(2)
    expect(f.tables.reservation_settings).toHaveLength(1)
    expect(f.authCalls.filter((c) => c.fn === 'inviteUserByEmail')).toHaveLength(2)
  })

  it('sem CNPJ, acha o restaurante pelo nome', async () => {
    const f = fakeDb()
    await cadastrar(asDb(f), validateInput(base), opts)
    const b = await cadastrar(asDb(f), validateInput(base), opts)
    expect(b.created).toBe(false)
    expect(f.tables.restaurants).toHaveLength(1)
  })

  it('vincula usuário existente sem convidar', async () => {
    const f = new FakeSupabase()
    f.rpcHandlers.auth_user_id_by_email = () => ({ data: 'u-existente', error: null })
    await cadastrar(asDb(f), validateInput(base), opts)
    expect(f.authCalls.filter((c) => c.fn === 'inviteUserByEmail')).toHaveLength(0)
    expect(f.tables.members[0].user_id).toBe('u-existente')
  })

  it('se o convite falha com email_exists, busca o usuário', async () => {
    const f = new FakeSupabase()
    let n = 0
    f.rpcHandlers.auth_user_id_by_email = () => ({ data: n++ === 0 ? null : 'u-corrida', error: null })
    f.authResults.inviteUserByEmail = { data: { user: null }, error: { message: 'x', code: 'email_exists' } }
    await cadastrar(asDb(f), validateInput(base), { ...opts, suporteEmail: null })
    expect(f.tables.members[0].user_id).toBe('u-corrida')
  })

  it('sem e-mail de suporte, avisa e não cria o membro', async () => {
    const f = fakeDb()
    const logs: string[] = []
    await cadastrar(asDb(f), validateInput(base), { ...opts, suporteEmail: null, log: (m) => logs.push(m) })
    expect(f.tables.members.map((m) => m.role)).toEqual(['dona'])
    expect(logs.join('\n')).toMatch(/APRILE_SUPORTE_EMAIL/)
  })

  it('tenta outro código quando o sorteado já existe', async () => {
    const f = fakeDb()
    f.tables.restaurants = [{ id: 'x', name: 'Outro', code: 'AAAAAA' }]
    const seq = [0, 0, 0, 0, 0, 0, 0.5, 0.5, 0.5, 0.5, 0.5, 0.5]
    let i = 0
    const r = await cadastrar(asDb(f), validateInput(base), { ...opts, random: () => seq[i++] })
    expect(r.code).not.toBe('AAAAAA')
    expect(f.tables.restaurants).toHaveLength(2)
  })

  it('re-execução com instância e token corrige instance e team_phone provisórios', async () => {
    const f = fakeDb()
    const a = await cadastrar(asDb(f), validateInput(base), opts)
    const logs: string[] = []
    await cadastrar(asDb(f), validateInput({ ...base, instance: 'inst', instanceToken: 'tok', teamPhone: '+55 71 99999-0000' }), { ...opts, log: (m) => logs.push(m) })
    expect(f.tables.restaurants[0]).toMatchObject({ code: a.code, instance: 'inst', team_phone: '5571999990000' })
    expect(f.tables.restaurant_secrets[0]).toMatchObject({ instance_token: 'tok' })
    expect(logs.join('\n')).not.toMatch(/substitu/i)
  })

  it('avisa quando troca uma instância que não era provisória', async () => {
    const f = fakeDb()
    await cadastrar(asDb(f), validateInput({ ...base, instance: 'velha', instanceToken: 't1' }), opts)
    const logs: string[] = []
    await cadastrar(asDb(f), validateInput({ ...base, instance: 'nova', instanceToken: 't2' }), { ...opts, log: (m) => logs.push(m) })
    expect(f.tables.restaurants[0].instance).toBe('nova')
    expect(logs.join('\n')).toMatch(/velha.*substitu.*nova/i)
  })

  it('nome repetido sem CNPJ pede o CNPJ', async () => {
    const f = new FakeSupabase()
    f.tables.restaurants = [{ id: 'a', name: 'Aprile Centro', code: 'AAAAAA' }, { id: 'b', name: 'Aprile Centro', code: 'BBBBBB' }]
    await expect(cadastrar(asDb(f), validateInput(base), opts)).rejects.toThrow(/CNPJ/)
  })

  it('convite que falha por outro motivo aborta com erro claro', async () => {
    const f = fakeDb()
    f.authResults.inviteUserByEmail = { data: { user: null }, error: { message: 'rate limit', code: 'over_email_send_rate_limit' } }
    await expect(cadastrar(asDb(f), validateInput(base), opts)).rejects.toThrow(/inviteUserByEmail: rate limit/)
    expect(f.tables.members ?? []).toHaveLength(0)
  })

  it('convite sem usuário na resposta dá erro, não exceção de null', async () => {
    const f = fakeDb()
    f.authResults.inviteUserByEmail = { data: { user: null }, error: null }
    await expect(cadastrar(asDb(f), validateInput(base), opts)).rejects.toThrow(/inviteUserByEmail/)
  })

  it('falha ao inserir membro aborta', async () => {
    const f = fakeDb()
    const from = f.from.bind(f)
    let n = 0
    f.from = (t: string) => {
      if (t === 'members' && ++n === 3) f.failNext = { table: 'members', error: { message: 'boom' } }
      return from(t)
    }
    await expect(cadastrar(asDb(f), validateInput(base), opts)).rejects.toThrow(/members: boom/)
  })

  it('re-execução depois de falha parcial completa o que faltou', async () => {
    const f = fakeDb()
    f.authResults.inviteUserByEmail = { data: { user: null }, error: { message: 'fora do ar' } }
    await expect(cadastrar(asDb(f), validateInput(base), opts)).rejects.toThrow()
    delete f.authResults.inviteUserByEmail
    const r = await cadastrar(asDb(f), validateInput(base), opts)
    expect(r.created).toBe(false)
    expect(f.tables.restaurants).toHaveLength(1)
    expect(f.tables.reservation_settings).toHaveLength(1)
    expect(f.tables.members.map((m) => m.role)).toEqual(['dona', 'suporte'])
  })

  it('usuário que já é membro com outro papel: mensagem amigável, sem erro', async () => {
    const f = new FakeSupabase()
    f.rpcHandlers.auth_user_id_by_email = () => ({ data: 'u-mesmo', error: null })
    const logs: string[] = []
    await cadastrar(asDb(f), validateInput(base), { ...opts, suporteEmail: 'outro@aprile.com', log: (m) => logs.push(m) })
    expect(f.tables.members).toHaveLength(1)
    expect(logs.join('\n')).toMatch(/já é membro/)
  })
})
