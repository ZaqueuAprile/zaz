// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

type Op = { t: string; op: string; v?: unknown; f: [string, unknown][]; opts?: unknown }
const h = vi.hoisted(() => ({
  ops: [] as Op[],
  erro: {} as Record<string, { code?: string } | null>,
  settings: null as Record<string, unknown> | null,
  meses: [] as Record<string, unknown>[],
  membros: [] as { id: string }[],
  contas: [] as Record<string, unknown>[],
  socios: [] as Record<string, unknown>[],
  grupos: [] as Record<string, unknown>[],
  papel: 'dona',
  rpc: vi.fn(),
  invoke: vi.fn(),
  restaurante: { cnpj: '11222333000181' } as Record<string, unknown> | null,
  status: null as Record<string, unknown> | null,
  falhaCnpj: false,
  falhaStatus: false,
}))

const CONTAS = [
  { id: 'c-alu', parent_id: null, level: 'conta', name: 'Aluguel e condomínio', dre_group: 'ocupacao', partner_kind: null, affects_cash: true, sort: 1, active: true },
  { id: 'f-alu', parent_id: 'c-alu', level: 'folha', name: 'Aluguel', dre_group: 'ocupacao', partner_kind: null, affects_cash: true, sort: 1, active: true },
  { id: 'c-pro', parent_id: null, level: 'conta', name: 'Pró-labore', dre_group: 'retirada', partner_kind: null, affects_cash: true, sort: 1, active: true },
  { id: 'f-pro', parent_id: 'c-pro', level: 'folha', name: 'Pró-labore', dre_group: 'retirada', partner_kind: 'pro_labore', affects_cash: true, sort: 1, active: true },
]
const FOLHA_ANA = { id: 'f-ana', parent_id: 'c-pro', level: 'folha', name: 'Pró-labore Ana', dre_group: 'retirada', partner_kind: 'pro_labore', affects_cash: true, sort: 2, active: true }
const SOCIOS_BASE = [{ id: 'p1', name: 'Ana', active: true }]
const FIXAS = [{ id: 'r1', description: 'Internet', amount_cents: 12990, due_day: 10, active: true, account_id: 'f-alu' }]

function tabela(t: string) {
  const op: Op = { t, op: 'select', f: [] }
  const b: Record<string, unknown> = {}
  for (const m of ['select', 'order', 'gte', 'lte', 'neq']) b[m] = () => b
  b.eq = (c: string, v: unknown) => { op.f.push([c, v]); return b }
  const dados = () =>
    t === 'fin_accounts' ? h.contas : t === 'fin_partners' ? h.socios : t === 'fin_recurring' ? FIXAS
      : t === 'fin_settings' ? h.settings : t === 'fin_months' ? h.meses : t === 'members_public' ? h.membros : t === 'fin_bot_groups' ? h.grupos : t === 'restaurants' ? h.restaurante : null
  const resolve = () => {
    if (op.op !== 'select') h.ops.push(op)
    const error = op.op === 'select' ? (t === 'restaurants' && h.falhaCnpj ? { message: 'x' } : null) : (h.erro[`${t}.${op.op}`] ?? null)
    return Promise.resolve({ data: op.op === 'select' ? dados() : (op.op === 'insert' && t === 'fin_partners' ? { id: 'novo' } : null), error })
  }
  b.insert = (v: unknown) => { op.op = 'insert'; op.v = v; return b }
  b.update = (v: unknown) => { op.op = 'update'; op.v = v; return b }
  b.upsert = (v: unknown, opts: unknown) => { op.op = 'upsert'; op.v = v; op.opts = opts; return b }
  b.maybeSingle = () => resolve()
  b.single = () => resolve()
  b.then = (res: (v: unknown) => unknown, rej: (e: unknown) => unknown) => resolve().then(res, rej)
  return b
}
vi.mock('../../lib/supabase', () => ({ getSupabase: () => ({ from: (t: string) => tabela(t), rpc: (...a: unknown[]) => h.rpc(...a), functions: { invoke: (...a: unknown[]) => h.invoke(...a) } }) }))
vi.mock('../../lib/session-context', () => ({
  useSession: () => ({ user: { id: 'u1' }, current: { restaurantId: 'r1', role: h.papel } }),
}))

import Configurar from './Configurar'

const AGORA = new Date('2026-09-15T15:00:00Z')
const gravou = (t: string, op: string) => h.ops.filter((o) => o.t === t && o.op === op)

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(AGORA)
  h.ops = []
  h.contas = [...CONTAS, FOLHA_ANA]
  h.socios = [...SOCIOS_BASE]
  h.erro = {}
  h.papel = 'dona'
  h.grupos = []
  h.restaurante = { cnpj: '11222333000181' }
  h.status = null
  h.falhaCnpj = false
  h.falhaStatus = false
  h.invoke.mockReset().mockResolvedValue({ data: null, error: null })
  h.rpc.mockReset().mockImplementation(async (nome: string) =>
    nome === 'fin_nfe_cert_status' ? h.falhaStatus ? { data: null, error: { message: 'x' } } : { data: [{ cnpj: null, titular: null, valido_ate: null, ultima_em: null, proxima_em: null, ultimo_status: null, ultimo_erro: null, notas_ultima: 0, ...h.status }], error: null } : { data: null, error: null })
  h.settings = { restaurant_id: 'r1', gerente_liberada: false, metas: { cmv: [28, 32] }, opening_balance_cents: 0, opening_balance_on: null }
  h.meses = []
  h.membros = [{ id: 'm1' }, { id: 'm2' }, { id: 'm3' }]
})
afterEach(() => { cleanup(); vi.useRealTimers() })

const abrir = async () => {
  render(<Configurar rid="r1" />)
  await screen.findByLabelText('Novo sócio')
}

describe('Configurar', () => {
  it('adicionar sócio cria o sócio e a folha Pró-labore com partner_kind', async () => {
    await abrir()
    fireEvent.change(screen.getByLabelText('Novo sócio'), { target: { value: 'Marina' } })
    fireEvent.click(screen.getByRole('button', { name: 'Adicionar sócio' }))
    await waitFor(() => expect(gravou('fin_accounts', 'insert')).toHaveLength(1))
    expect(gravou('fin_partners', 'insert')[0].v).toEqual({ restaurant_id: 'r1', name: 'Marina' })
    expect(gravou('fin_accounts', 'insert')[0].v).toMatchObject({
      restaurant_id: 'r1', parent_id: 'c-pro', name: 'Pró-labore Marina', level: 'folha', dre_group: 'retirada', partner_kind: 'pro_labore',
    })
  })

  it('folha falhou ao adicionar: avisa que o sócio foi salvo', async () => {
    await abrir()
    h.erro['fin_accounts.insert'] = { code: 'x' }
    fireEvent.change(screen.getByLabelText('Novo sócio'), { target: { value: 'Marina' } })
    fireEvent.click(screen.getByRole('button', { name: 'Adicionar sócio' }))
    expect(await screen.findByText(/O sócio foi salvo, mas a folha Pró-labore Marina não/)).toBeTruthy()
  })

  it('sócio ativo sem folha ao abrir: avisa e a nova tentativa cria só a folha', async () => {
    h.socios = [...SOCIOS_BASE, { id: 'p2', name: 'Marina', active: true }]
    await abrir()
    expect(await screen.findByText('A folha Pró-labore Marina ainda não foi criada.')).toBeTruthy()
    expect(screen.queryByText('A folha Pró-labore Ana ainda não foi criada.')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Tentar criar a folha de Marina de novo' }))
    await waitFor(() => expect(gravou('fin_accounts', 'insert')).toHaveLength(1))
    expect(gravou('fin_partners', 'insert')).toHaveLength(0)
    expect(gravou('fin_accounts', 'insert')[0].v).toMatchObject({ parent_id: 'c-pro', name: 'Pró-labore Marina', partner_kind: 'pro_labore' })
  })

  it('sem a conta Pró-labore não cria o sócio', async () => {
    h.contas = h.contas.filter((c) => c.dre_group !== 'retirada')
    await abrir()
    fireEvent.change(screen.getByLabelText('Novo sócio'), { target: { value: 'Marina' } })
    fireEvent.click(screen.getByRole('button', { name: 'Adicionar sócio' }))
    expect(await screen.findByText(/Não achei a conta Pró-labore/)).toBeTruthy()
    expect(gravou('fin_partners', 'insert')).toHaveLength(0)
  })

  it('renomear e desativar sócio só mexem em nome e active', async () => {
    await abrir()
    fireEvent.change(screen.getByLabelText('Nome do sócio Ana'), { target: { value: 'Ana Lima' } })
    fireEvent.click(screen.getByRole('button', { name: 'Salvar nome de Ana' }))
    await waitFor(() => expect(gravou('fin_partners', 'update')).toHaveLength(1))
    expect(gravou('fin_partners', 'update')[0].v).toEqual({ name: 'Ana Lima' })
    await waitFor(() => expect(gravou('fin_accounts', 'update')).toHaveLength(1))
    expect(gravou('fin_accounts', 'update')[0].v).toEqual({ name: 'Pró-labore Ana Lima' })
    expect(gravou('fin_accounts', 'update')[0].f).toContainEqual(['id', 'f-ana'])
    fireEvent.click(screen.getByRole('button', { name: 'Desativar Ana' }))
    await waitFor(() => expect(gravou('fin_partners', 'update')).toHaveLength(2))
    expect(gravou('fin_partners', 'update')[1].v).toEqual({ active: false })
  })

  it('esconder uma folha grava active false; não há campo para tipo de sócio nem grupo', async () => {
    await abrir()
    fireEvent.click(screen.getByRole('button', { name: 'Esconder folha Aluguel' }))
    await waitFor(() => expect(gravou('fin_accounts', 'update')).toHaveLength(1))
    expect(gravou('fin_accounts', 'update')[0].v).toEqual({ active: false })
    expect(gravou('fin_accounts', 'update')[0].f).toContainEqual(['id', 'f-alu'])
    expect(screen.queryByLabelText(/tipo de sócio|grupo/i)).toBeNull()
  })

  it('nova folha herda grupo e caixa da conta e não define partner_kind', async () => {
    await abrir()
    fireEvent.change(screen.getByLabelText('Nova folha em Aluguel e condomínio'), { target: { value: 'IPTU' } })
    fireEvent.click(screen.getByRole('button', { name: 'Adicionar folha em Aluguel e condomínio' }))
    await waitFor(() => expect(gravou('fin_accounts', 'insert')).toHaveLength(1))
    const v = gravou('fin_accounts', 'insert')[0].v as Record<string, unknown>
    expect(v).toMatchObject({ parent_id: 'c-alu', name: 'IPTU', level: 'folha', dre_group: 'ocupacao', affects_cash: true })
    expect('partner_kind' in v).toBe(false)
  })

  it('salvar metas grava os números em percentual; vazio vira null', async () => {
    await abrir()
    fireEvent.change(screen.getByLabelText('CMV mínimo (%)'), { target: { value: '27' } })
    fireEvent.change(screen.getByLabelText('CMV máximo (%)'), { target: { value: '31' } })
    fireEvent.change(screen.getByLabelText('Impostos mínimo (%)'), { target: { value: '' } })
    fireEvent.change(screen.getByLabelText('Tarifas máximo (%)'), { target: { value: '3,5' } })
    fireEvent.click(screen.getByRole('button', { name: 'Salvar metas' }))
    await waitFor(() => expect(gravou('fin_settings', 'upsert')).toHaveLength(1))
    const op = gravou('fin_settings', 'upsert')[0]
    const metas = (op.v as { metas: Record<string, unknown> }).metas
    expect(metas.cmv).toEqual([27, 31])
    expect(metas.impostos).toEqual([null, 9])
    expect(metas.tarifas).toEqual([null, 3.5])
    expect(metas.lucro).toEqual([10, 15])
  })

  it('meta com mínimo maior que o máximo não grava', async () => {
    await abrir()
    fireEvent.change(screen.getByLabelText('CMV mínimo (%)'), { target: { value: '40' } })
    fireEvent.click(screen.getByRole('button', { name: 'Salvar metas' }))
    expect(await screen.findByText('Em CMV, o mínimo não pode ser maior que o máximo.')).toBeTruthy()
    expect(gravou('fin_settings', 'upsert')).toHaveLength(0)
  })

  it('o interruptor da gerente grava gerente_liberada', async () => {
    await abrir()
    fireEvent.click(screen.getByLabelText('Liberar o financeiro para a gerente'))
    fireEvent.click(screen.getByRole('button', { name: 'Salvar acesso da gerente' }))
    await waitFor(() => expect(gravou('fin_settings', 'upsert')).toHaveLength(1))
    expect(gravou('fin_settings', 'upsert')[0].v).toMatchObject({ restaurant_id: 'r1', gerente_liberada: true })
  })

  it('saldo inicial: centavos inteiros, data obrigatória com valor', async () => {
    await abrir()
    fireEvent.change(screen.getByLabelText('Valor do saldo inicial'), { target: { value: '1.234,56' } })
    fireEvent.click(screen.getByRole('button', { name: 'Salvar saldo inicial' }))
    expect(await screen.findByText('Informe a data do saldo inicial.')).toBeTruthy()
    expect(gravou('fin_settings', 'upsert')).toHaveLength(0)
    fireEvent.change(screen.getByLabelText('Data do saldo inicial'), { target: { value: '2026-09-01' } })
    fireEvent.click(screen.getByRole('button', { name: 'Salvar saldo inicial' }))
    await waitFor(() => expect(gravou('fin_settings', 'upsert')).toHaveLength(1))
    expect(gravou('fin_settings', 'upsert')[0].v).toMatchObject({ opening_balance_cents: 123456, opening_balance_on: '2026-09-01' })
  })

  it('funcionários vem preenchido com os membros ativos quando o mês não tem valor', async () => {
    await abrir()
    await waitFor(() => expect((screen.getByLabelText('Nº de funcionários') as HTMLInputElement).value).toBe('3'))
    fireEvent.change(screen.getByLabelText('Pedidos'), { target: { value: '800' } })
    fireEvent.change(screen.getByLabelText('Ticket médio do salão'), { target: { value: '45,50' } })
    fireEvent.click(screen.getByRole('button', { name: 'Salvar mês' }))
    // Sem gravar restaurant_id/month num update (o app só pode alterar os dados do mês): cria se faltar, depois altera.
    await waitFor(() => expect(gravou('fin_months', 'update')).toHaveLength(1))
    expect(gravou('fin_months', 'upsert')).toHaveLength(1)
    expect(gravou('fin_months', 'upsert')[0].opts).toMatchObject({ onConflict: 'restaurant_id,month', ignoreDuplicates: true })
    expect(gravou('fin_months', 'update')[0].v).toEqual({ staff_count: 3, orders: 800, ticket_salao_cents: 4550, ticket_delivery_cents: null })
    expect(gravou('fin_months', 'update')[0].f).toEqual([['restaurant_id', 'r1'], ['month', '2026-09-01']])
  })

  it('funcionários já salvo no mês não é sobrescrito pela contagem', async () => {
    h.meses = [{ month: '2026-09-01', staff_count: 7, orders: null, ticket_salao_cents: null, ticket_delivery_cents: null }]
    await abrir()
    await waitFor(() => expect((screen.getByLabelText('Nº de funcionários') as HTMLInputElement).value).toBe('7'))
  })

  it('despesa fixa: edita valor e desativa', async () => {
    await abrir()
    fireEvent.change(screen.getByLabelText('Valor de Internet'), { target: { value: '139,90' } })
    fireEvent.click(screen.getByRole('button', { name: 'Salvar Internet' }))
    await waitFor(() => expect(gravou('fin_recurring', 'update')).toHaveLength(1))
    expect(gravou('fin_recurring', 'update')[0].v).toEqual({ description: 'Internet', amount_cents: 13990, due_day: 10 })
    fireEvent.click(screen.getByRole('button', { name: 'Desativar Internet' }))
    await waitFor(() => expect(gravou('fin_recurring', 'update')).toHaveLength(2))
    expect(gravou('fin_recurring', 'update')[1].v).toEqual({ active: false })
  })

  it('erro de salvar aparece na própria seção, pelo mensagemErro', async () => {
    h.erro['fin_settings.upsert'] = { code: 'FIN01' }
    await abrir()
    fireEvent.click(screen.getByRole('button', { name: 'Salvar metas' }))
    const sec = screen.getByRole('region', { name: 'Metas' })
    expect(await within(sec).findByText('Esse mês está fechado. Peça à dona para reabrir.')).toBeTruthy()
  })
})

describe('Grupo do WhatsApp', () => {
  const GRUPOS = [
    { group_jid: 'g1@g.us', name: 'Financeiro Centro', restaurant_id: 'r1', linked_at: '2026-09-03T15:00:00Z' },
    { group_jid: 'g2@g.us', name: 'Grupo novo', restaurant_id: null, linked_at: null },
    { group_jid: 'g3@g.us', name: 'Outra casa', restaurant_id: 'r2', linked_at: '2026-08-01T15:00:00Z' },
  ]
  const abrirSuporte = async () => {
    h.papel = 'suporte'
    h.grupos = GRUPOS
    await abrir()
    return await screen.findByRole('region', { name: 'Grupo do WhatsApp' })
  }

  it('não aparece para a dona', async () => {
    h.grupos = GRUPOS
    await abrir()
    expect(screen.queryByRole('region', { name: 'Grupo do WhatsApp' })).toBeNull()
    expect(screen.queryByText('Financeiro Centro')).toBeNull()
  })

  it('suporte vê ligados a este restaurante e sem restaurante, sem os de outras casas', async () => {
    const sec = await abrirSuporte()
    await within(sec).findByText('Financeiro Centro')
    expect(within(sec).getByText('desde 03/09/2026')).toBeTruthy()
    expect(within(sec).getByText('Grupo novo')).toBeTruthy()
    expect(within(sec).queryByText('Outra casa')).toBeNull()
    expect(within(sec).getByText('Ligados a este restaurante')).toBeTruthy()
    expect(within(sec).getByText('Sem restaurante')).toBeTruthy()
  })

  it('liga com o rid atual e recarrega', async () => {
    const sec = await abrirSuporte()
    h.rpc.mockImplementationOnce(async () => {
      h.grupos = GRUPOS.map((g) => (g.group_jid === 'g2@g.us' ? { ...g, restaurant_id: 'r1', linked_at: '2026-09-15T15:00:00Z' } : g))
      return { data: null, error: null }
    })
    fireEvent.click(await within(sec).findByRole('button', { name: 'Ligar a este restaurante' }))
    expect(h.rpc).toHaveBeenCalledWith('fin_bot_link_group', { p_group_jid: 'g2@g.us', rid: 'r1' })
    expect(await within(sec).findByText('desde 15/09/2026')).toBeTruthy()
    expect(within(sec).queryByText('Sem restaurante')).toBeNull()
  })

  it('desligar pede confirmação', async () => {
    const sec = await abrirSuporte()
    const conf = vi.spyOn(window, 'confirm').mockReturnValueOnce(false).mockReturnValueOnce(true)
    fireEvent.click(await within(sec).findByRole('button', { name: 'Desligar' }))
    expect(h.rpc).not.toHaveBeenCalledWith('fin_bot_unlink_group', expect.anything())
    fireEvent.click(within(sec).getByRole('button', { name: 'Desligar' }))
    await waitFor(() => expect(h.rpc).toHaveBeenCalledWith('fin_bot_unlink_group', { p_group_jid: 'g1@g.us' }))
    expect(conf).toHaveBeenCalledTimes(2)
    conf.mockRestore()
  })

  it('FINB1 mostra a mensagem do grupo de outro restaurante', async () => {
    const sec = await abrirSuporte()
    h.rpc.mockResolvedValueOnce({ data: null, error: { code: 'FINB1', message: 'x' } })
    fireEvent.click(await within(sec).findByRole('button', { name: 'Ligar a este restaurante' }))
    expect((await within(sec).findByRole('alert')).textContent).toBe('Esse grupo já é de outro restaurante.')
  })

  it('grupo sem nome aparece pelo identificador', async () => {
    h.papel = 'suporte'
    h.grupos = [
      { group_jid: 'g4@g.us', name: '', restaurant_id: null, linked_at: null },
      { group_jid: 'g5@g.us', name: '', restaurant_id: 'r1', linked_at: '2026-09-03T15:00:00Z' },
    ]
    await abrir()
    const sec = await screen.findByRole('region', { name: 'Grupo do WhatsApp' })
    expect(await within(sec).findByText('g4@g.us')).toBeTruthy()
    expect(within(sec).getByText('g5@g.us')).toBeTruthy()
  })

  it('sem grupos mostra a orientação', async () => {
    h.papel = 'suporte'
    await abrir()
    const sec = await screen.findByRole('region', { name: 'Grupo do WhatsApp' })
    expect(await within(sec).findByText('Nenhum grupo ainda. Adicione o número da Aprile ao grupo do financeiro e mande uma mensagem.')).toBeTruthy()
  })

  describe('Notas da SEFAZ', () => {
    const secao = async () => within(await screen.findByRole('region', { name: 'Notas da SEFAZ' }))
    const CERT = { cnpj: '11222333000181', titular: 'Casa Teste Ltda', valido_ate: '2027-03-01' }

    it('sem CNPJ: suporte vê o campo e salva CNPJ e UF pela função do banco', async () => {
      h.papel = 'suporte'
      h.restaurante = { cnpj: null }
      await abrir()
      const s = await secao()
      expect(await s.findByText('Cadastre o CNPJ do restaurante em Configurar.')).toBeTruthy()
      fireEvent.change(s.getByLabelText('CNPJ'), { target: { value: '11.222.333/0001-81' } })
      fireEvent.change(s.getByLabelText('UF'), { target: { value: 'SP' } })
      fireEvent.click(s.getByRole('button', { name: 'Salvar CNPJ' }))
      await waitFor(() => expect(h.rpc).toHaveBeenCalledWith('fin_set_cnpj', { rid: 'r1', p_cnpj: '11.222.333/0001-81', p_uf: 'SP' }))
    })

    it('sem CNPJ: a dona só lê e é orientada a pedir à Aprile', async () => {
      h.restaurante = { cnpj: null }
      await abrir()
      const s = await secao()
      expect(await s.findByText('Cadastre o CNPJ do restaurante em Configurar.')).toBeTruthy()
      expect(s.getByText(/Peça à Aprile/)).toBeTruthy()
      expect(s.queryByLabelText('CNPJ')).toBeNull()
      expect(s.queryByLabelText('Certificado (.pfx ou .p12)')).toBeNull()
    })

    it('com CNPJ: a dona vê o CNPJ formatado e a UF sem editar; suporte edita', async () => {
      await abrir()
      let s = await secao()
      expect(await s.findByText('CNPJ 11.222.333/0001-81 · UF BA')).toBeTruthy()
      expect(s.queryByLabelText('CNPJ')).toBeNull()
      cleanup()
      h.papel = 'suporte'
      await abrir()
      s = await secao()
      expect(((await s.findByLabelText('CNPJ')) as HTMLInputElement).value).toBe('11.222.333/0001-81')
    })

    it('enviar certificado chama a função com o arquivo em base64, mostra o titular e limpa a senha', async () => {
      h.invoke.mockResolvedValue({ data: { cnpj: '11222333000181', titular: 'Casa Teste Ltda', validoAte: '2027-03-01' }, error: null })
      await abrir()
      const s = await secao()
      const arq = await s.findByLabelText('Certificado (.pfx ou .p12)')
      fireEvent.change(arq, { target: { files: [new File([new Uint8Array([1, 2, 3])], 'c.pfx')] } })
      fireEvent.change(s.getByLabelText('Senha do certificado'), { target: { value: 'segredo' } })
      h.status = CERT
      fireEvent.click(s.getByRole('button', { name: 'Enviar certificado' }))
      await waitFor(() => expect(h.invoke).toHaveBeenCalledWith('fin-nfe-certificado', { body: { restaurantId: 'r1', acao: 'enviar', pfxBase64: 'AQID', senha: 'segredo' } }))
      expect(await s.findByText('Titular: Casa Teste Ltda')).toBeTruthy()
      expect(s.getByText('CNPJ do certificado: 11.222.333/0001-81')).toBeTruthy()
      expect(s.getByText('Válido até 01/03/2027')).toBeTruthy()
      expect((s.getByLabelText('Senha do certificado') as HTMLInputElement).value).toBe('')
    })

    it('certificado recusado mostra o motivo', async () => {
      h.invoke.mockResolvedValue({ data: null, error: { context: { json: async () => ({ erro: 'Senha incorreta' }) } } })
      await abrir()
      const s = await secao()
      fireEvent.change(await s.findByLabelText('Certificado (.pfx ou .p12)'), { target: { files: [new File(['x'], 'c.pfx')] } })
      fireEvent.change(s.getByLabelText('Senha do certificado'), { target: { value: 'errada' } })
      fireEvent.click(s.getByRole('button', { name: 'Enviar certificado' }))
      expect(await s.findByText('Senha incorreta')).toBeTruthy()
      expect((s.getByLabelText('Senha do certificado') as HTMLInputElement).value).toBe('')
    })

    it('enviar sem arquivo ou sem senha não chama a função', async () => {
      await abrir()
      const s = await secao()
      fireEvent.click(await s.findByRole('button', { name: 'Enviar certificado' }))
      expect(await s.findByText('Escolha o arquivo e digite a senha.')).toBeTruthy()
      expect(h.invoke).not.toHaveBeenCalled()
    })

    it('certificado perto de vencer mostra o aviso; longe do vencimento não', async () => {
      h.status = { ...CERT, valido_ate: '2026-10-01' }
      await abrir()
      let s = await secao()
      expect(await s.findByText('Certificado vence em 01/10/2026')).toBeTruthy()
      cleanup()
      h.status = CERT
      await abrir()
      s = await secao()
      await s.findByText('Titular: Casa Teste Ltda')
      expect(s.queryByText(/Certificado vence em/)).toBeNull()
    })

    it('certificado vencido avisa que a busca parou', async () => {
      h.status = { ...CERT, valido_ate: '2026-09-01' }
      await abrir()
      const s = await secao()
      expect(await s.findByText('Certificado vencido em 01/09/2026. A busca está parada.')).toBeTruthy()
    })

    it('remover pede confirmação', async () => {
      h.status = CERT
      h.invoke.mockResolvedValue({ data: { ok: true }, error: null })
      const conf = vi.spyOn(window, 'confirm').mockReturnValueOnce(false).mockReturnValueOnce(true)
      await abrir()
      const s = await secao()
      const botao = await s.findByRole('button', { name: 'Remover certificado' })
      fireEvent.click(botao)
      expect(h.invoke).not.toHaveBeenCalled()
      h.status = null
      fireEvent.click(botao)
      await waitFor(() => expect(h.invoke).toHaveBeenCalledWith('fin-nfe-certificado', { body: { restaurantId: 'r1', acao: 'remover' } }))
      expect(conf).toHaveBeenCalledTimes(2)
      await waitFor(() => expect(s.queryByText('Titular: Casa Teste Ltda')).toBeNull())
    })

    it('falha ao ler o CNPJ ou o certificado mostra erro, não o estado vazio, e dá para tentar de novo', async () => {
      h.falhaCnpj = true
      await abrir()
      let s = await secao()
      expect((await s.findByRole('alert')).textContent).toBe('Não foi possível carregar.')
      expect(s.queryByText('Cadastre o CNPJ do restaurante em Configurar.')).toBeNull()
      h.falhaCnpj = false
      fireEvent.click(s.getByRole('button', { name: 'Tentar de novo' }))
      expect(await (await secao()).findByText('CNPJ 11.222.333/0001-81 · UF BA')).toBeTruthy()
      cleanup()
      h.falhaStatus = true
      await abrir()
      s = await secao()
      expect((await s.findByRole('alert')).textContent).toBe('Não foi possível carregar.')
      expect(s.queryByLabelText('Certificado (.pfx ou .p12)')).toBeNull()
    })

    it('estado da busca: nunca rodou, rodou, e erro como veio', async () => {
      h.status = CERT
      await abrir()
      let s = await secao()
      expect(await s.findByText('Nenhuma busca ainda')).toBeTruthy()
      cleanup()
      h.status = { ...CERT, ultima_em: '2026-09-15T12:30:00Z', notas_ultima: 3, ultimo_erro: 'SEFAZ fora do ar' }
      await abrir()
      s = await secao()
      expect(await s.findByText('Última busca: 15/09 09:30 — 3 notas novas')).toBeTruthy()
      expect(s.getByText('SEFAZ fora do ar')).toBeTruthy()
    })
  })
})
