// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({
  cnpj: '11222333000181' as string | null,
  notas: [] as Array<Record<string, unknown>>,
  alertas: [] as Array<Record<string, unknown>>,
  itens: [] as Array<Record<string, unknown>>,
  links: [] as Array<Record<string, unknown>>,
  entradas: [] as Array<Record<string, unknown>>,
  filtros: [] as Array<[string, unknown, unknown?]>,
  ors: [] as string[],
  selects: [] as Array<[string, string]>,
  cnpjErro: false,
  updates: [] as Array<[string, unknown, Array<[string, unknown]>]>,
  updateErro: null as null | { code?: string; message: string },
  rpc: vi.fn(),
  invoke: vi.fn(),
}))

function builder(t: string) {
  const b: Record<string, unknown> = {}
  let situacao = ''
  let unico = false
  for (const m of ['order', 'in']) b[m] = () => b
  b.select = (cols: string) => { h.selects.push([t, cols]); return b }
  let atualizacao: [string, unknown, Array<[string, unknown]>] | null = null
  b.update = (v: unknown) => { atualizacao = [t, v, []]; h.updates.push(atualizacao); return b }
  b.eq = (c: string, v: unknown) => {
    if (atualizacao) { atualizacao[2].push([c, v]); return b }
    if (c === 'situacao') situacao = String(v); if (c === 'id') unico = true; return b
  }
  b.or = (v: string) => { h.ors.push(v); return b }
  b.gte = (c: string, v: unknown) => { h.filtros.push(['gte', c, v]); return b }
  b.lte = (c: string, v: unknown) => { h.filtros.push(['lte', c, v]); return b }
  const resolve = () => {
    if (atualizacao) {
      if (!h.updateErro) for (const e of h.entradas) if (e.id === atualizacao[2].find(([c]) => c === 'id')?.[1]) e.status = 'a_conferir'
      return Promise.resolve({ data: null, error: h.updateErro })
    }
    let data: unknown = []
    if (t === 'restaurants') return Promise.resolve(h.cnpjErro ? { data: null, error: { message: 'x' } } : { data: { cnpj: h.cnpj }, error: null })
    else if (t === 'fin_nfe') data = situacao === 'cancelada' ? h.alertas : unico ? (h.notas[0] ?? null) : h.notas
    else if (t === 'fin_nfe_itens') data = h.itens
    else if (t === 'fin_nfe_lancamentos') data = h.links
    else if (t === 'fin_entries') data = h.entradas
    return Promise.resolve({ data, error: null })
  }
  b.maybeSingle = () => resolve()
  b.then = (res: (v: unknown) => unknown, rej: (e: unknown) => unknown) => resolve().then(res, rej)
  return b
}
vi.mock('../../lib/supabase', () => ({
  getSupabase: () => ({
    from: (t: string) => builder(t),
    rpc: (...a: unknown[]) => h.rpc(...a),
    functions: { invoke: (...a: unknown[]) => h.invoke(...a) },
  }),
}))

import Notas from './Notas'

const NOTA = {
  id: 'n1', restaurant_id: 'r1', chave: '1'.repeat(44), numero: '1234', emitida_em: '2026-12-05', emitente_nome: 'Peixaria Mar',
  valor_cents: 150000, situacao: 'lancada', motivo: null, origem: 'xml', alerta_dispensado: false,
  fin_nfe_lancamentos: [1, 2, 3].map(() => ({ fin_entries: { status: 'confirmado' } })),
}
const lig = (...st: string[]) => st.map((status) => ({ fin_entries: { status } }))
const AGUARDANDO = { ...NOTA, id: 'n2', numero: '55', emitente_nome: 'Gás Sul', valor_cents: 9000, situacao: 'resumo', emitida_em: '2026-12-03', fin_nfe_lancamentos: [] }
const RECUSADA = { ...NOTA, id: 'n3', numero: '77', emitente_nome: 'Outro', situacao: 'recusada', motivo: 'Nota de outro CNPJ', emitida_em: '2026-12-02' }
const CANCELADA = { ...NOTA, id: 'n4', numero: '88', emitente_nome: 'Frios Ltda', situacao: 'cancelada', emitida_em: '2026-12-01' }

const abrir = (extra: Partial<Parameters<typeof Notas>[0]> = {}) =>
  render(<Notas rid="r1" timezone="America/Bahia" agora={() => new Date('2026-12-09T15:00:00Z')} {...extra} />)

beforeEach(() => {
  h.cnpj = '11222333000181'
  h.notas = [NOTA, AGUARDANDO, RECUSADA]
  h.alertas = []
  h.itens = []
  h.links = []
  h.entradas = []
  h.filtros = []
  h.ors = []
  h.selects = []
  h.cnpjErro = false
  h.updates = []
  h.updateErro = null
  window.location.hash = ''
  h.rpc.mockReset().mockResolvedValue({ data: null, error: null })
  h.invoke.mockReset()
})
afterEach(cleanup)

describe('Notas', () => {
  it('sem CNPJ cadastrado mostra o aviso e nada mais', async () => {
    h.cnpj = null
    abrir()
    expect(await screen.findByText('Cadastre o CNPJ do restaurante em Configurar.')).toBeTruthy()
    expect(screen.queryByText('Enviar XML')).toBeNull()
  })

  it('lista as notas do mês com data, fornecedor, número, valor, situação e motivo', async () => {
    abrir()
    const linha = await screen.findByRole('button', { name: /Peixaria Mar/ })
    expect(linha.textContent).toContain('05/12')
    expect(linha.textContent).toContain('NF 1234')
    expect(linha.textContent).toContain('R$ 1.500,00')
    expect(linha.textContent).toContain('Lançada')
    expect(screen.getByRole('button', { name: /Gás Sul/ }).textContent).toContain('Aguardando XML')
    const rec = screen.getByRole('button', { name: /Outro/ })
    expect(rec.textContent).toContain('Recusada')
    expect(rec.textContent).toContain('Nota de outro CNPJ')
    expect(h.ors[0]).toContain('and(emitida_em.gte.2026-12-01,emitida_em.lte.2026-12-31)')
    // Sem data de emissão, vale a data em que a nota chegou ao Hub.
    expect(h.ors[0]).toContain('and(emitida_em.is.null,created_at.gte.2026-12-01,created_at.lt.2027-01-01)')
  })

  it('lista mostra as parcelas de cada nota', async () => {
    h.notas = [NOTA, AGUARDANDO, { ...RECUSADA, fin_nfe_lancamentos: lig('a_conferir') }]
    abrir()
    expect((await screen.findByRole('button', { name: /Peixaria Mar/ })).textContent).toContain('3 parcelas')
    expect(screen.getByRole('button', { name: /Outro/ }).textContent).toContain('1 parcela')
    expect(screen.getByRole('button', { name: /Gás Sul/ }).textContent).not.toMatch(/parcela/)
    expect(h.selects.find(([t]) => t === 'fin_nfe')?.[1]).toContain('fin_nfe_lancamentos(fin_entries!fin_nfe_lancamentos_entry_id_fkey(status))')
  })

  it('lista mostra o status dos lançamentos sem abrir a nota', async () => {
    h.notas = [
      { ...NOTA, fin_nfe_lancamentos: lig('descartado') },
      { ...AGUARDANDO, situacao: 'lancada', fin_nfe_lancamentos: lig('a_conferir') },
      { ...RECUSADA, situacao: 'lancada', fin_nfe_lancamentos: lig('confirmado', 'confirmado', 'a_conferir') },
    ]
    abrir()
    const status = (nome: RegExp) => screen.getByRole('button', { name: nome }).querySelector('.status-lanc') as HTMLElement
    await screen.findByRole('button', { name: /Peixaria Mar/ })
    expect(status(/Peixaria Mar/).textContent).toBe('Descartado')
    expect(status(/Peixaria Mar/).className).toContain('descartado')
    expect(status(/Gás Sul/).textContent).toBe('A conferir')
    expect(status(/Outro/).textContent).toBe('2 confirmados · 1 a conferir')
    expect(status(/Outro/).className).toContain('a_conferir')
  })

  it('nota sem lançamento não mostra status de lançamento', async () => {
    abrir()
    await screen.findByRole('button', { name: /Gás Sul/ })
    expect(screen.getByRole('button', { name: /Gás Sul/ }).querySelector('.status-lanc')).toBeNull()
  })

  it('mês sem notas mostra mensagem vazia', async () => {
    h.notas = []
    abrir()
    expect(await screen.findByText('Nenhuma nota neste mês.')).toBeTruthy()
  })

  it('trocar o mês busca o novo período', async () => {
    abrir()
    await screen.findByRole('button', { name: /Peixaria Mar/ })
    fireEvent.change(screen.getByLabelText('Mês'), { target: { value: '2026-02' } })
    await waitFor(() => expect(h.ors.some((o) => o.includes('emitida_em.lte.2026-02-28'))).toBe(true))
  })

  it('envia os XMLs e mostra o texto de cada arquivo', async () => {
    h.invoke.mockResolvedValue({ data: { resultados: [{ nome: 'a.xml', texto: 'Lançada (2 parcelas)' }, { nome: 'b.xml', texto: 'Já estava no Hub' }] }, error: null })
    abrir()
    await screen.findByRole('button', { name: /Peixaria Mar/ })
    const input = screen.getByLabelText('Enviar XML') as HTMLInputElement
    expect(input.multiple).toBe(true)
    expect(input.accept).toBe('.xml')
    fireEvent.change(input, { target: { files: [new File(['<a/>'], 'a.xml'), new File(['<b/>'], 'b.xml')] } })
    expect(await screen.findByText('a.xml: Lançada (2 parcelas)')).toBeTruthy()
    expect(screen.getByText('b.xml: Já estava no Hub')).toBeTruthy()
    expect(h.invoke).toHaveBeenCalledWith('fin-nfe-xml', { body: { restaurantId: 'r1', arquivos: [{ nome: 'a.xml', xml: '<a/>' }, { nome: 'b.xml', xml: '<b/>' }] } })
  })

  it('falha no envio mostra erro', async () => {
    h.invoke.mockResolvedValue({ data: null, error: { message: 'x' } })
    abrir()
    await screen.findByRole('button', { name: /Peixaria Mar/ })
    fireEvent.change(screen.getByLabelText('Enviar XML'), { target: { files: [new File(['<a/>'], 'a.xml')] } })
    expect((await screen.findByRole('alert')).textContent).toBe('Não foi possível enviar. Tente de novo.')
  })

  it('abre o detalhe com itens e lançamentos ligados', async () => {
    h.itens = [{ id: 'i1', n: 1, codigo: 'P-77', descricao: 'Robalo', unidade: 'KG', quantidade: '12.5', valor_unit_cents: 8000, valor_cents: 100000 }]
    h.links = [{ parcela: 1, entry_id: 'e1' }, { parcela: 2, entry_id: 'e2' }]
    h.entradas = [
      { id: 'e1', description: 'NF 1234 — Peixaria Mar (1/2)', amount_cents: 75000, due_on: '2026-12-20', status: 'a_conferir' },
      { id: 'e2', description: 'NF 1234 — Peixaria Mar (2/2)', amount_cents: 75000, due_on: '2027-01-20', status: 'confirmado' },
    ]
    abrir()
    fireEvent.click(await screen.findByRole('button', { name: /Peixaria Mar/ }))
    const itens = await screen.findByRole('region', { name: 'Itens' })
    expect(itens.textContent).toContain('Robalo')
    const linha = within(itens).getByText('Robalo').closest('tr') as HTMLElement
    expect([...linha.querySelectorAll('td')].map((td) => td.textContent)).toEqual(['Robalocód. P-77', '12,5', 'KG', 'R$ 80,00', 'R$ 1.000,00'])
    expect(itens.textContent).toContain('R$ 1.000,00')
    const lanc = screen.getByRole('region', { name: 'Lançamentos' })
    expect(lanc.textContent).toContain('NF 1234 — Peixaria Mar (1/2)')
    expect(lanc.textContent).toContain('R$ 750,00')
    expect(lanc.textContent).toContain('A conferir')
    expect(lanc.textContent).toContain('Confirmado')
    fireEvent.click(screen.getByRole('button', { name: 'Voltar' }))
    expect(await screen.findByRole('button', { name: /Gás Sul/ })).toBeTruthy()
  })

  it('lançamento descartado por engano volta para conferir', async () => {
    h.links = [{ parcela: 1, entry_id: 'e1' }]
    h.entradas = [{ id: 'e1', description: 'NF 1234 — Peixaria Mar', amount_cents: 150000, due_on: null, status: 'descartado' }]
    abrir({ notaInicial: 'n1' })
    const lanc = await screen.findByRole('region', { name: 'Lançamentos' })
    expect(lanc.textContent).toContain('Descartado')
    fireEvent.click(within(lanc).getByRole('button', { name: 'Voltar para conferir' }))
    await waitFor(() => expect(lanc.textContent).toContain('A conferir'))
    expect(h.updates).toEqual([['fin_entries', { status: 'a_conferir' }, [['id', 'e1'], ['status', 'descartado']]]])
    expect(within(lanc).queryByRole('button', { name: 'Voltar para conferir' })).toBeNull()
  })

  it('ao sair do detalhe, a lista recarrega e mostra o status novo', async () => {
    h.notas = [{ ...NOTA, fin_nfe_lancamentos: lig('descartado') }]
    h.links = [{ parcela: 1, entry_id: 'e1' }]
    h.entradas = [{ id: 'e1', description: 'NF 1234', amount_cents: 150000, due_on: null, status: 'descartado' }]
    const onMudou = vi.fn()
    abrir({ onMudou })
    fireEvent.click(await screen.findByRole('button', { name: /Peixaria Mar/ }))
    const lanc = await screen.findByRole('region', { name: 'Lançamentos' })
    fireEvent.click(within(lanc).getByRole('button', { name: 'Voltar para conferir' }))
    await waitFor(() => expect(lanc.textContent).toContain('A conferir'))
    expect(onMudou).toHaveBeenCalledTimes(1)
    h.notas = [{ ...NOTA, fin_nfe_lancamentos: lig('a_conferir') }]
    fireEvent.click(screen.getByRole('button', { name: 'Voltar' }))
    await waitFor(() => expect(screen.getByRole('button', { name: /Peixaria Mar/ }).querySelector('.status-lanc')?.textContent).toBe('A conferir'))
  })

  it('não oferece voltar para conferir em lançamento não descartado nem em nota cancelada', async () => {
    h.links = [{ parcela: 1, entry_id: 'e1' }]
    h.entradas = [{ id: 'e1', description: 'NF 1234', amount_cents: 150000, due_on: null, status: 'confirmado' }]
    abrir({ notaInicial: 'n1' })
    const lanc = await screen.findByRole('region', { name: 'Lançamentos' })
    expect(within(lanc).queryByRole('button', { name: 'Voltar para conferir' })).toBeNull()
    cleanup()
    h.notas = [{ ...NOTA, situacao: 'cancelada' }]
    h.entradas = [{ id: 'e1', description: 'NF 1234', amount_cents: 150000, due_on: null, status: 'descartado' }]
    abrir({ notaInicial: 'n1' })
    const lanc2 = await screen.findByRole('region', { name: 'Lançamentos' })
    expect(lanc2.textContent).toContain('Descartado')
    expect(within(lanc2).queryByRole('button', { name: 'Voltar para conferir' })).toBeNull()
  })

  it('mês fechado: avisa e mantém descartado', async () => {
    h.links = [{ parcela: 1, entry_id: 'e1' }]
    h.entradas = [{ id: 'e1', description: 'NF 1234', amount_cents: 150000, due_on: null, status: 'descartado' }]
    h.updateErro = { code: 'FIN01', message: 'fechado' }
    abrir({ notaInicial: 'n1' })
    const lanc = await screen.findByRole('region', { name: 'Lançamentos' })
    fireEvent.click(within(lanc).getByRole('button', { name: 'Voltar para conferir' }))
    expect((await within(lanc).findByRole('alert')).textContent).toBe('Esse mês está fechado. Peça à dona para reabrir.')
    expect(lanc.textContent).toContain('Descartado')
  })

  it('abre direto no detalhe quando recebe a nota da rota', async () => {
    abrir({ notaInicial: 'n1' })
    expect(await screen.findByRole('region', { name: 'Itens' })).toBeTruthy()
  })

  it('alerta de cancelada depois de aprovada: Dispensar chama o banco e some', async () => {
    h.alertas = [CANCELADA]
    abrir()
    const alerta = await screen.findByText(/Nota cancelada depois de aprovada/)
    expect(alerta.textContent).toContain('NF 88')
    expect(alerta.textContent).toContain('Frios Ltda')
    h.alertas = []
    fireEvent.click(screen.getByRole('button', { name: 'Dispensar' }))
    await waitFor(() => expect(h.rpc).toHaveBeenCalledWith('fin_nfe_dismiss_alert', { p_id: 'n4' }))
    await waitFor(() => expect(screen.queryByText(/Nota cancelada depois de aprovada/)).toBeNull())
  })

  it('erro ao dispensar mostra aviso e mantém o alerta', async () => {
    h.alertas = [CANCELADA]
    h.rpc.mockResolvedValue({ data: null, error: { message: 'x' } })
    abrir()
    await screen.findByText(/Nota cancelada depois de aprovada/)
    fireEvent.click(screen.getByRole('button', { name: 'Dispensar' }))
    expect(await screen.findByText('Não foi possível dispensar. Tente de novo.')).toBeTruthy()
    expect(within(document.body).getByText(/Nota cancelada depois de aprovada/)).toBeTruthy()
  })

  it('falha ao carregar o CNPJ não vira "cadastre o CNPJ"', async () => {
    h.cnpjErro = true
    abrir()
    expect((await screen.findByRole('alert')).textContent).toBe('Não foi possível carregar.')
    expect(screen.queryByText('Cadastre o CNPJ do restaurante em Configurar.')).toBeNull()
    h.cnpjErro = false
    fireEvent.click(screen.getByRole('button', { name: 'Tentar de novo' }))
    expect(await screen.findByRole('button', { name: /Peixaria Mar/ })).toBeTruthy()
  })

  it('Voltar leva o endereço de volta para a aba, para o Ver nota funcionar de novo', async () => {
    window.location.hash = '#/financeiro/notas/n1'
    abrir({ notaInicial: 'n1' })
    fireEvent.click(await screen.findByRole('button', { name: 'Voltar' }))
    expect(window.location.hash).toBe('#/financeiro/notas')
  })
})
