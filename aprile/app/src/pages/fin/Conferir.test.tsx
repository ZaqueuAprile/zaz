// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({
  fila: [] as Array<Record<string, unknown>>,
  originais: [] as Array<Record<string, unknown>>,
  mensagens: [] as Array<Record<string, unknown>>,
  updates: [] as Array<{ t: string; row: Record<string, unknown> }>,
  inserts: [] as Array<{ t: string; row: Record<string, unknown> }>,
  originaisErro: false,
  links: [] as Array<Record<string, unknown>>,
  alertas: [] as Array<Record<string, unknown>>,
  itensNota: [] as Array<Record<string, unknown>>,
  itensErro: false,
  rpc: vi.fn(),
  signed: vi.fn(),
}))

const CONTAS = [
  { id: 'f-ag', parent_id: null, level: 'folha', name: 'Conta de água', dre_group: 'utilidades', partner_kind: null, active: true, sort: 1 },
]

function builder(t: string) {
  const b: Record<string, unknown> = {}
  let op = 'select'
  let porId = false
  for (const m of ['select', 'eq', 'gte', 'order', 'limit', 'single']) b[m] = () => b
  b.in = () => { porId = true; return b }
  b.update = (row: Record<string, unknown>) => { op = 'update'; h.updates.push({ t, row }); return b }
  b.insert = (row: Record<string, unknown>) => { op = 'insert'; h.inserts.push({ t, row }); return b }
  b.then = (res: (v: unknown) => unknown, rej: (e: unknown) => unknown) => {
    let r: unknown = { data: [], error: null }
    if (op === 'insert') r = { data: { id: 'novo' }, error: null }
    else if (op === 'update') r = { data: null, error: null }
    else if (t === 'fin_accounts') r = { data: CONTAS, error: null }
    else if (t === 'fin_entries') r = porId && h.originaisErro ? { data: null, error: { message: 'x' } } : { data: porId ? h.originais : h.fila, error: null }
    else if (t === 'fin_bot_messages') r = { data: h.mensagens, error: null }
    else if (t === 'fin_nfe_lancamentos') r = { data: h.links, error: null }
    else if (t === 'fin_nfe') r = { data: h.alertas, error: null }
    else if (t === 'fin_nfe_itens') r = h.itensErro ? { data: null, error: { message: 'x' } } : { data: h.itensNota, error: null }
    return Promise.resolve(r).then(res, rej)
  }
  return b
}
const sbFalso = {
  from: (t: string) => builder(t),
  rpc: (...a: unknown[]) => h.rpc(...a),
  storage: { from: () => ({ createSignedUrl: (...a: unknown[]) => h.signed(...a), upload: vi.fn() }) },
}
vi.mock('../../lib/supabase', () => ({ getSupabase: () => sbFalso }))

import Conferir from './Conferir'

const ENTRADA = {
  id: 'e1', restaurant_id: 'r1', kind: 'saida', amount_cents: 4590, description: 'Conta de água', supplier: null, account_id: 'f-ag',
  partner_id: null, competence_on: '2026-12-08', due_on: '2026-12-08', paid_on: '2026-12-08', payment_method: 'pix', status: 'a_conferir',
  receipt_path: 'r1/2026/12/a-nota.jpg', created_at: '2026-12-08T12:00:00Z',
}
const SEM_CONTA = { ...ENTRADA, id: 'e2', account_id: null, description: 'Sem conta', receipt_path: null, created_at: '2026-12-08T13:00:00Z' }
const MSG = {
  id: 'm1', external_id: 'x1', sender_name: 'Ana', sender_phone: '5511', kind: 'imagem', text: '', media_path: 'r1/m1.jpg', status: 'lancada',
  error: null, entry_id: 'e1', duplicate_of: null, created_at: '2026-12-08T12:00:00Z',
}
const ERRO = { ...MSG, id: 'm2', external_id: 'x2', status: 'erro', error: 'Não consegui ler a foto.', entry_id: null, media_path: 'r1/m2.jpg', created_at: '2026-12-08T14:00:00Z' }
const TRAVADA = { ...MSG, id: 'm3', external_id: 'x3', status: 'recebida', entry_id: null, media_path: null, text: 'pix 20', created_at: '2026-12-09T14:00:00Z' }
const RECENTE = { ...TRAVADA, id: 'm4', external_id: 'x4', text: 'agora mesmo', created_at: '2026-12-09T14:55:00Z' }

const abrir = (onMudou = vi.fn()) => {
  render(<Conferir rid="r1" timezone="America/Bahia" userId="u1" onMudou={onMudou} agora={() => new Date('2026-12-09T15:00:00Z')} />)
  return onMudou
}

beforeEach(() => {
  h.fila = [ENTRADA]
  h.originais = []
  h.originaisErro = false
  h.links = []
  h.alertas = []
  h.itensNota = []
  h.itensErro = false
  h.mensagens = [MSG]
  h.updates = []
  h.inserts = []
  h.rpc.mockResolvedValue({ data: null, error: null })
  h.signed.mockImplementation(async (p: string) => ({ data: { signedUrl: `https://x/${p}` }, error: null }))
})
afterEach(() => {
  cleanup()
  vi.clearAllMocks()
})

describe('Conferir', () => {
  it('lista o lançamento com miniatura, remetente e horário no fuso do restaurante', async () => {
    abrir()
    const img = (await screen.findByAltText('Comprovante')) as HTMLImageElement
    expect(img.src).toBe('https://x/r1/2026/12/a-nota.jpg')
    expect(screen.getByText('Enviado por Ana em 08/12 09:00')).toBeTruthy()
  })

  it('PDF vira link Abrir PDF', async () => {
    h.fila = [{ ...ENTRADA, receipt_path: 'r1/nota.pdf' }]
    abrir()
    const a = (await screen.findByRole('link', { name: 'Abrir PDF' })) as HTMLAnchorElement
    expect(a.href).toBe('https://x/r1/nota.pdf')
  })

  it('sem usuário não mostra Aprovar (Descartar continua)', async () => {
    render(<Conferir rid="r1" timezone="America/Bahia" onMudou={vi.fn()} agora={() => new Date('2026-12-09T15:00:00Z')} />)
    await screen.findByAltText('Comprovante')
    expect(screen.queryByRole('button', { name: 'Aprovar' })).toBeNull()
    expect(screen.getByRole('button', { name: 'Descartar' })).toBeTruthy()
  })

  it('Aprovar chama a aprovação e avisa a tela', async () => {
    const onMudou = abrir()
    await screen.findByAltText('Comprovante')
    fireEvent.click(screen.getByRole('button', { name: 'Aprovar' }))
    await waitFor(() => expect(onMudou).toHaveBeenCalled())
    expect(h.updates.find((u) => u.t === 'fin_entries')!.row).toMatchObject({ status: 'confirmado', reviewed_by: 'u1' })
  })

  it('sem conta o Aprovar fica desabilitado com Escolha a conta', async () => {
    h.fila = [SEM_CONTA]
    h.mensagens = []
    abrir()
    await screen.findByText('Escolha a conta', { selector: 'span' })
    expect((screen.getByRole('button', { name: 'Aprovar' }) as HTMLButtonElement).disabled).toBe(true)
  })

  it('Descartar marca como descartado', async () => {
    const onMudou = abrir()
    await screen.findByAltText('Comprovante')
    fireEvent.click(screen.getByRole('button', { name: 'Descartar' }))
    await waitFor(() => expect(onMudou).toHaveBeenCalled())
    expect(h.updates.find((u) => u.t === 'fin_entries')!.row).toEqual({ status: 'descartado' })
  })

  it('mostra o aviso de possível duplicado', async () => {
    h.mensagens = [{ ...MSG, duplicate_of: 'e0' }]
    h.originais = [{ ...ENTRADA, id: 'e0', description: 'Sabesp', amount_cents: 4590, competence_on: '2026-12-05', status: 'confirmado' }]
    abrir()
    expect(await screen.findByText('Parece repetido de Sabesp (R$ 45,90, 05/12)')).toBeTruthy()
  })

  it('avisa quando não consegue checar repetidos', async () => {
    h.mensagens = [{ ...MSG, duplicate_of: 'e0' }]
    h.originaisErro = true
    abrir()
    expect(await screen.findByText('Não foi possível checar repetidos.')).toBeTruthy()
  })

  it('com alterações não salvas o Aprovar fica desabilitado até salvar', async () => {
    abrir()
    await screen.findByAltText('Comprovante')
    const aprovar = screen.getByRole('button', { name: 'Aprovar' }) as HTMLButtonElement
    expect(aprovar.disabled).toBe(false)
    await screen.findByRole('option', { name: /Conta de água/ })
    fireEvent.change(screen.getByLabelText('Valor'), { target: { value: '99,00' } })
    expect(aprovar.disabled).toBe(true)
    expect(screen.getByText('Salve antes de aprovar')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Salvar' }))
    await waitFor(() => expect(screen.queryByText('Salve antes de aprovar')).toBeNull())
    expect((screen.getByRole('button', { name: 'Aprovar' }) as HTMLButtonElement).disabled).toBe(false)
  })

  it('salvar um item não limpa a alteração pendente do outro', async () => {
    h.fila = [ENTRADA, { ...ENTRADA, id: 'e3', description: 'Outro', receipt_path: null }]
    h.mensagens = []
    abrir()
    await screen.findAllByRole('option', { name: /Conta de água/ })
    const valores = screen.getAllByLabelText('Valor')
    fireEvent.change(valores[1], { target: { value: '77,00' } })
    fireEvent.click(screen.getAllByRole('button', { name: 'Salvar' })[0])
    await waitFor(() => expect(h.updates.length).toBeGreaterThan(0))
    await new Promise((r) => setTimeout(r, 30))
    const aprovar = screen.getAllByRole('button', { name: 'Aprovar' }) as HTMLButtonElement[]
    expect(aprovar[0].disabled).toBe(false)
    expect(aprovar[1].disabled).toBe(true)
  })

  it('lista Não lançados: erro e recebida antiga, sem a recebida recente', async () => {
    h.fila = []
    h.mensagens = [ERRO, TRAVADA, RECENTE]
    abrir()
    expect(await screen.findByText('Nada para conferir.')).toBeTruthy()
    expect(screen.getByText('Não lançados')).toBeTruthy()
    expect(screen.getByText('Não consegui ler a foto.')).toBeTruthy()
    expect(screen.getByText('Não terminou de processar.')).toBeTruthy()
    expect(screen.queryByText('agora mesmo')).toBeNull()
  })

  it('Dispensar chama a função do banco', async () => {
    h.fila = []
    h.mensagens = [ERRO]
    abrir()
    fireEvent.click(await screen.findByRole('button', { name: 'Dispensar' }))
    await waitFor(() => expect(h.rpc).toHaveBeenCalledWith('fin_bot_dismiss', { p_id: 'm2' }))
  })

  it('Lançar à mão abre o formulário com o comprovante anexado', async () => {
    h.fila = []
    h.mensagens = [ERRO]
    abrir()
    fireEvent.click(await screen.findByRole('button', { name: 'Lançar à mão' }))
    await screen.findByRole('option', { name: /Conta de água/ })
    fireEvent.change(screen.getByLabelText('Valor'), { target: { value: '10,00' } })
    fireEvent.change(screen.getByLabelText('Conta'), { target: { value: 'f-ag' } })
    const form = screen.getByLabelText('Valor').closest('form') as HTMLElement
    fireEvent.click(within(form).getByRole('button', { name: 'Lançar' }))
    await waitFor(() => expect(h.inserts).toHaveLength(1))
    expect(h.inserts[0].row).toMatchObject({ receipt_path: 'r1/m2.jpg', amount_cents: 1000 })
  })

  it('lançamento da SEFAZ mostra Nota n de fornecedor e Ver nota, sem miniatura', async () => {
    h.fila = [{ ...ENTRADA, origin: 'sefaz', receipt_path: 'r1/nfe/chave.xml', description: 'NF 1234 — Peixaria Mar' }]
    h.mensagens = []
    h.links = [{ entry_id: 'e1', nfe_id: 'n9', fin_nfe: { numero: '1234', emitente_nome: 'Peixaria Mar' } }]
    abrir()
    expect(await screen.findByText('Nota 1234 de Peixaria Mar')).toBeTruthy()
    const a = screen.getByRole('link', { name: 'Ver nota' }) as HTMLAnchorElement
    expect(a.getAttribute('href')).toBe('#/financeiro/notas/n9')
    expect(screen.queryByAltText('Comprovante')).toBeNull()
    expect(h.signed).not.toHaveBeenCalled()
  })

  it('lançamento da SEFAZ mostra os itens da nota para aprovar', async () => {
    h.fila = [{ ...ENTRADA, origin: 'sefaz', receipt_path: 'r1/nfe/chave.xml', description: 'NF 1234 — Peixaria Mar' }]
    h.mensagens = []
    h.links = [{ entry_id: 'e1', nfe_id: 'n9', fin_nfe: { numero: '1234', emitente_nome: 'Peixaria Mar', valor_cents: 103500 } }]
    h.itensNota = [
      { id: 'i1', nfe_id: 'n9', n: 1, codigo: 'P-77', descricao: 'Robalo', unidade: 'KG', quantidade: '12.5', valor_unit_cents: 8000, valor_cents: 100000 },
      { id: 'i2', nfe_id: 'n9', n: 2, codigo: null, descricao: 'Gelo', unidade: 'SC', quantidade: '2', valor_unit_cents: 1000, valor_cents: 2000 },
    ]
    abrir()
    const itens = await screen.findByRole('region', { name: 'Itens da nota' })
    const linhas = [...itens.querySelectorAll('tbody tr')].map((tr) => [...tr.querySelectorAll('td')].map((td) => td.textContent))
    expect(linhas).toEqual([
      ['Robalocód. P-77', '12,5', 'KG', 'R$ 80,00', 'R$ 1.000,00'],
      ['Gelo', '2', 'SC', 'R$ 10,00', 'R$ 20,00'],
    ])
    expect(itens.textContent).toContain('2 itens')
    expect(itens.textContent).toContain('R$ 1.020,00')
    expect(itens.textContent).toContain('Total da nota (com frete, impostos e descontos)')
    expect(itens.textContent).toContain('R$ 1.035,00')
    expect(screen.getByText(/total R\$ 1\.035,00/)).toBeTruthy()
  })

  it('falha ao carregar os itens não derruba a fila', async () => {
    h.fila = [{ ...ENTRADA, origin: 'sefaz', receipt_path: 'r1/nfe/chave.xml', description: 'NF 1234 — Peixaria Mar' }]
    h.mensagens = []
    h.links = [{ entry_id: 'e1', nfe_id: 'n9', fin_nfe: { numero: '1234', emitente_nome: 'Peixaria Mar' } }]
    h.itensErro = true
    abrir()
    expect(await screen.findByText('Não foi possível carregar os itens da nota.')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Aprovar' })).toBeTruthy()
  })

  it('lançamento da SEFAZ parecido com outro mostra "Parece repetido de …"', async () => {
    h.fila = [{ ...ENTRADA, origin: 'sefaz', receipt_path: 'r1/nfe/chave.xml', description: 'NF 1234 — Peixaria Mar' }]
    h.mensagens = []
    h.links = [{ entry_id: 'e1', nfe_id: 'n9', duplicate_of: 'e0', fin_nfe: { numero: '1234', emitente_nome: 'Peixaria Mar' } }]
    h.originais = [{ ...ENTRADA, id: 'e0', description: 'Sabesp', amount_cents: 4590, competence_on: '2026-12-05', status: 'confirmado' }]
    abrir()
    expect(await screen.findByText('Nota 1234 de Peixaria Mar')).toBeTruthy()
    expect(await screen.findByText('Parece repetido de Sabesp (R$ 45,90, 05/12)')).toBeTruthy()
  })

  it('alerta de nota cancelada no topo, com Dispensar', async () => {
    h.alertas = [{ id: 'n4', numero: '88', emitente_nome: 'Frios Ltda', situacao: 'cancelada', alerta_dispensado: false }]
    abrir()
    expect(await screen.findByText('Nota cancelada depois de aprovada: NF 88 de Frios Ltda')).toBeTruthy()
    h.alertas = []
    fireEvent.click(screen.getAllByRole('button', { name: 'Dispensar' })[0])
    await waitFor(() => expect(h.rpc).toHaveBeenCalledWith('fin_nfe_dismiss_alert', { p_id: 'n4' }))
    await waitFor(() => expect(screen.queryByText(/Nota cancelada depois de aprovada/)).toBeNull())
  })
})
