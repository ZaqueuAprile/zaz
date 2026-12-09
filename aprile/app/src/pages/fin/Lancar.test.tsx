// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({
  inserts: [] as Array<{ t: string; row: Record<string, unknown> }>,
  updates: [] as Array<{ t: string; row: Record<string, unknown> }>,
  upserts: [] as Array<{ t: string; row: Record<string, unknown> }>,
  entryError: null as null | { code: string },
  recError: null as null | { code: string },
  upload: vi.fn(),
}))

const CONTAS = [
  { id: 'c-hf', parent_id: null, level: 'conta', name: 'Hortifruti', dre_group: 'cmv_comida', partner_kind: null, active: true, sort: 1 },
  { id: 'f-hf', parent_id: 'c-hf', level: 'folha', name: 'Hortifruti', dre_group: 'cmv_comida', partner_kind: null, active: true, sort: 2 },
  { id: 'c-ag', parent_id: null, level: 'conta', name: 'Água', dre_group: 'utilidades', partner_kind: null, active: true, sort: 3 },
  { id: 'f-ag', parent_id: 'c-ag', level: 'folha', name: 'Conta de água', dre_group: 'utilidades', partner_kind: null, active: true, sort: 4 },
  { id: 'c-ret', parent_id: null, level: 'conta', name: 'Pró-labore', dre_group: 'retirada', partner_kind: null, active: true, sort: 5 },
  { id: 'f-ret', parent_id: 'c-ret', level: 'folha', name: 'Retirada geral', dre_group: 'retirada', partner_kind: null, active: true, sort: 7 },
  { id: 'f-pl', parent_id: 'c-ret', level: 'folha', name: 'Pró-labore', dre_group: 'retirada', partner_kind: 'pro_labore', active: true, sort: 6 },
]

function builder(t: string) {
  const b: Record<string, unknown> = {}
  let op = 'select'
  for (const m of ['select', 'eq', 'order', 'limit', 'single']) b[m] = () => b
  b.insert = (row: Record<string, unknown>) => { op = 'insert'; h.inserts.push({ t, row }); return b }
  b.update = (row: Record<string, unknown>) => { op = 'update'; h.updates.push({ t, row }); return b }
  b.upsert = (row: Record<string, unknown>) => { op = 'upsert'; h.upserts.push({ t, row }); return b }
  b.then = (res: (v: unknown) => unknown, rej: (e: unknown) => unknown) => {
    let r: unknown = { data: [], error: null }
    if (op === 'select') {
      if (t === 'fin_accounts') r = { data: CONTAS, error: null }
      else if (t === 'fin_partners') r = { data: [{ id: 'p1', name: 'Ana', active: true }], error: null }
      else if (t === 'fin_aliases') r = { data: [{ text_norm: 'compras rondelli', account_id: 'f-hf' }], error: null }
    } else if (t === 'fin_entries' && op === 'update') r = { data: { id: 'e9' }, error: h.entryError }
    else if (t === 'fin_recurring') r = { data: null, error: h.recError }
    else if (t === 'fin_entries') r = { data: h.entryError ? null : { id: 'e1' }, error: h.entryError }
    return Promise.resolve(r).then(res, rej)
  }
  return b
}
const sbFalso = {
  from: (t: string) => builder(t),
  storage: { from: () => ({ upload: (...a: unknown[]) => h.upload(...a) }) },
}
vi.mock('../../lib/supabase', () => ({ getSupabase: () => sbFalso }))

import Lancar from './Lancar'

beforeEach(() => {
  h.inserts = []
  h.updates = []
  h.upserts = []
  h.entryError = null
  h.recError = null
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date('2026-12-09T15:00:00Z'))
  h.upload.mockResolvedValue({ error: null })
})
afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

const hoje = () => '2026-12-09'
const abrir = async (onSalvo?: () => void, admin = true) => {
  render(<Lancar rid="r1" timezone="America/Bahia" onSalvo={onSalvo} admin={admin} />)
  await screen.findByRole('option', { name: /Conta de água/ })
}
const set = (label: RegExp | string, v: string) => fireEvent.change(screen.getByLabelText(label), { target: { value: v } })
const salvar = () => fireEvent.click(screen.getByRole('button', { name: 'Lançar' }))

describe('Lancar', () => {
  it('salva saída paga com a conta sugerida pelo apelido', async () => {
    const onSalvo = vi.fn()
    await abrir(onSalvo)
    set('Valor', '1.234,56')
    set(/Descrição/, 'Compras Rondelli')
    await waitFor(() => expect(screen.getByText('sugerida')).toBeTruthy())
    salvar()
    expect(await screen.findByText('Lançado.')).toBeTruthy()
    const e = h.inserts.find((i) => i.t === 'fin_entries')!.row
    expect(e).toMatchObject({ restaurant_id: 'r1', kind: 'saida', amount_cents: 123456, account_id: 'f-hf' })
    expect(e.competence_on).toBe(hoje())
    expect(e.due_on).toBe(hoje())
    expect(e.paid_on).toBe(hoje())
    expect(h.upserts).toHaveLength(0)
    expect(onSalvo).toHaveBeenCalled()
    expect((screen.getByLabelText('Valor') as HTMLInputElement).value).toBe('')
  })

  it('valida valor e conta', async () => {
    await abrir()
    salvar()
    expect(await screen.findByText('Informe um valor.')).toBeTruthy()
    set('Valor', '10')
    salvar()
    expect(await screen.findByText('Escolha a conta.')).toBeTruthy()
    expect(h.inserts).toHaveLength(0)
  })

  it('a pagar exige vencimento e grava paid_on nulo', async () => {
    await abrir()
    set('Valor', '50')
    set('Conta', 'f-ag')
    fireEvent.click(screen.getByLabelText('A pagar'))
    salvar()
    expect(await screen.findByText('Informe o vencimento.')).toBeTruthy()
    expect(h.inserts).toHaveLength(0)
    set('Vencimento', '2026-12-20')
    salvar()
    await screen.findByText('Lançado.')
    expect(h.inserts[0].row).toMatchObject({ paid_on: null, due_on: '2026-12-20', competence_on: hoje() })
  })

  it('folha de sócio pede o sócio', async () => {
    await abrir()
    expect(screen.queryByLabelText('Sócio')).toBeNull()
    set('Valor', '3000')
    set('Conta', 'f-pl')
    salvar()
    expect(await screen.findByText('Escolha o sócio.')).toBeTruthy()
    set('Sócio', 'p1')
    salvar()
    await screen.findByText('Lançado.')
    expect(h.inserts[0].row).toMatchObject({ account_id: 'f-pl', partner_id: 'p1' })
  })

  it('trocar a conta sugerida grava o apelido', async () => {
    await abrir()
    set('Valor', '10')
    set(/Descrição/, 'Compras Rondelli')
    await waitFor(() => expect(screen.getByText('sugerida')).toBeTruthy())
    set('Conta', 'f-ag')
    expect(screen.queryByText('sugerida')).toBeNull()
    salvar()
    await screen.findByText('Lançado.')
    expect(h.upserts[0]).toEqual({ t: 'fin_aliases', row: { restaurant_id: 'r1', text_norm: 'compras rondelli', account_id: 'f-ag' } })
  })

  it('repetir todo mês grava a recorrência', async () => {
    await abrir()
    set('Valor', '800')
    set(/Descrição/, 'Aluguel')
    set('Conta', 'f-ag')
    set('Data', '2026-12-31')
    fireEvent.click(screen.getByLabelText('Repetir todo mês'))
    salvar()
    await screen.findByText('Lançado.')
    const r = h.inserts.find((i) => i.t === 'fin_recurring')!.row
    expect(r).toMatchObject({ restaurant_id: 'r1', account_id: 'f-ag', amount_cents: 80000, due_day: 28, description: 'Aluguel', starts_on: '2027-01-01' })
  })

  it('só saída repete', async () => {
    await abrir()
    expect(screen.getByLabelText('Repetir todo mês')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Entrada' }))
    expect(screen.queryByLabelText('Repetir todo mês')).toBeNull()
  })

  it('mês fechado mostra a mensagem', async () => {
    h.entryError = { code: 'FIN01' }
    await abrir()
    set('Valor', '10')
    set('Conta', 'f-ag')
    salvar()
    expect(await screen.findByText('Esse mês está fechado. Peça à dona para reabrir.')).toBeTruthy()
    expect(screen.queryByText('Lançado.')).toBeNull()
  })

  it('comprovante: envia antes e grava o caminho; falha no envio não salva', async () => {
    await abrir()
    set('Valor', '10')
    set('Conta', 'f-ag')
    const arq = new File(['x'], 'nota.pdf', { type: 'application/pdf' })
    fireEvent.change(screen.getByLabelText(/Comprovante/), { target: { files: [arq] } })
    salvar()
    await screen.findByText('Lançado.')
    expect(String(h.inserts[0].row.receipt_path)).toMatch(/^r1\/\d{4}\/\d{2}\/.+nota\.pdf$/)

    h.inserts = []
    h.upload.mockResolvedValue({ error: { message: 'x' } })
    set('Valor', '10')
    set('Conta', 'f-ag')
    fireEvent.change(screen.getByLabelText(/Comprovante/), { target: { files: [arq] } })
    salvar()
    expect((await screen.findByRole('alert')).textContent).toBe('Não foi possível salvar. Tente de novo.')
    expect(h.inserts).toHaveLength(0)
  })

  it('conta-mãe de retirada pede o sócio mesmo sem partner_kind na folha', async () => {
    await abrir()
    set('Conta', 'f-ret')
    expect(screen.getByLabelText('Sócio')).toBeTruthy()
  })

  it('salva uma entrada', async () => {
    await abrir()
    fireEvent.click(screen.getByRole('button', { name: 'Entrada' }))
    set('Valor', '100')
    set('Conta', 'f-ag')
    salvar()
    await screen.findByText('Lançado.')
    expect(h.inserts[0].row).toMatchObject({ kind: 'entrada', amount_cents: 10000 })
  })

  it('recorrência de folha de sócio leva partner_id', async () => {
    await abrir()
    set('Valor', '3000')
    set('Conta', 'f-pl')
    set('Sócio', 'p1')
    fireEvent.click(screen.getByLabelText('Repetir todo mês'))
    salvar()
    await screen.findByText('Lançado.')
    expect(h.inserts.find((i) => i.t === 'fin_recurring')!.row).toMatchObject({ partner_id: 'p1' })
  })

  it('recorrência a pagar usa o dia do vencimento', async () => {
    await abrir()
    set('Valor', '90')
    set('Conta', 'f-ag')
    fireEvent.click(screen.getByLabelText('A pagar'))
    set('Vencimento', '2026-12-15')
    fireEvent.click(screen.getByLabelText('Repetir todo mês'))
    salvar()
    await screen.findByText('Lançado.')
    expect(h.inserts.find((i) => i.t === 'fin_recurring')!.row).toMatchObject({ due_day: 15 })
  })

  it('falha só na recorrência: limpa o formulário e avisa, sem duplicar', async () => {
    h.recError = { code: 'X' }
    await abrir()
    set('Valor', '800')
    set(/Descrição/, 'Aluguel')
    set('Conta', 'f-ag')
    fireEvent.click(screen.getByLabelText('Repetir todo mês'))
    salvar()
    expect(await screen.findByText('Lançado, mas a repetição mensal não foi salva. Tente criá-la em Configurar.')).toBeTruthy()
    expect(h.inserts.filter((i) => i.t === 'fin_entries')).toHaveLength(1)
    expect((screen.getByLabelText('Valor') as HTMLInputElement).value).toBe('')
    expect(h.upserts).toHaveLength(1)
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('o aviso Lançado. some ao mexer num campo', async () => {
    await abrir()
    set('Valor', '10')
    set('Conta', 'f-ag')
    salvar()
    await screen.findByText('Lançado.')
    set('Valor', '5')
    expect(screen.queryByText('Lançado.')).toBeNull()
  })

  it('no modo edição preenche os campos e atualiza em vez de inserir', async () => {
    const onSalvo = vi.fn()
    const editar = {
      id: 'e9', restaurant_id: 'r1', kind: 'saida' as const, amount_cents: 12345, description: 'Gás', supplier: null, account_id: 'f-ag',
      partner_id: null, competence_on: '2026-12-03', due_on: '2026-12-03', paid_on: '2026-12-04', payment_method: 'boleto',
      status: 'a_conferir' as const, receipt_path: 'r1/a.pdf', created_at: '2026-12-03T10:00:00Z',
    }
    render(<Lancar rid="r1" timezone="America/Bahia" editar={editar} onSalvo={onSalvo} />)
    await screen.findByRole('option', { name: /Conta de água/ })
    expect((screen.getByLabelText('Valor') as HTMLInputElement).value).toBe('123,45')
    expect((screen.getByLabelText('Conta') as HTMLSelectElement).value).toBe('f-ag')
    expect((screen.getByLabelText('Forma') as HTMLSelectElement).value).toBe('boleto')
    set('Valor', '200,00')
    fireEvent.click(screen.getByRole('button', { name: 'Salvar' }))
    await waitFor(() => expect(onSalvo).toHaveBeenCalled())
    expect(h.inserts).toHaveLength(0)
    const u = h.updates.find((x) => x.t === 'fin_entries')!.row
    expect(u).toMatchObject({ amount_cents: 20000, account_id: 'f-ag', paid_on: '2026-12-04', competence_on: '2026-12-03', receipt_path: 'r1/a.pdf' })
    expect(u).not.toHaveProperty('status')
    expect(u).not.toHaveProperty('id')
  })

  it('salva com o comprovante já no bucket quando não se envia arquivo', async () => {
    render(<Lancar rid="r1" timezone="America/Bahia" comprovante="r1/2026/12/bot.jpg" />)
    await screen.findByRole('option', { name: /Conta de água/ })
    set('Valor', '10,00')
    fireEvent.change(screen.getByLabelText('Conta'), { target: { value: 'f-ag' } })
    fireEvent.click(screen.getByRole('button', { name: 'Lançar' }))
    await waitFor(() => expect(h.inserts).toHaveLength(1))
    expect(h.inserts[0].row).toMatchObject({ receipt_path: 'r1/2026/12/bot.jpg' })
    expect(h.upload).not.toHaveBeenCalled()
  })

  it('editar lançamento sem conta abre sem folha escolhida', async () => {
    const editar = {
      id: 'e9', restaurant_id: 'r1', kind: 'saida' as const, amount_cents: 1000, description: 'Nota', supplier: null, account_id: null,
      partner_id: null, competence_on: '2026-12-03', due_on: null, paid_on: null, payment_method: 'pix',
      status: 'a_conferir' as const, receipt_path: null, created_at: '2026-12-03T10:00:00Z',
    }
    render(<Lancar rid="r1" timezone="America/Bahia" editar={editar} />)
    await screen.findByRole('option', { name: /Conta de água/ })
    expect((screen.getByLabelText('Conta') as HTMLSelectElement).value).toBe('')
  })

  it('digitar na busca de conta não marca o formulário como alterado', async () => {
    const onAlterado = vi.fn()
    render(<Lancar rid="r1" timezone="America/Bahia" onAlterado={onAlterado} />)
    await screen.findByRole('option', { name: /Conta de água/ })
    set('Buscar conta', 'agua')
    expect(onAlterado).not.toHaveBeenCalledWith(true)
    set('Valor', '10')
    expect(onAlterado).toHaveBeenCalledWith(true)
  })

  it('gerente (não admin) não vê Repetir todo mês', async () => {
    await abrir(undefined, false)
    expect(screen.queryByLabelText('Repetir todo mês')).toBeNull()
  })

  it('edição de lançamento pago no mesmo dia: mudar a data muda também o dia do pagamento', async () => {
    const base = {
      id: 'e9', restaurant_id: 'r1', kind: 'saida' as const, amount_cents: 12345, description: 'Gás', supplier: null, account_id: 'f-ag',
      partner_id: null, competence_on: '2026-12-03', due_on: '2026-12-03', paid_on: '2026-12-03', payment_method: 'boleto',
      status: 'confirmado' as const, receipt_path: null, created_at: '2026-12-03T10:00:00Z',
    }
    const onSalvo = vi.fn()
    render(<Lancar rid="r1" timezone="America/Bahia" editar={base} onSalvo={onSalvo} />)
    await screen.findByRole('option', { name: /Conta de água/ })
    set('Data', '2026-12-05')
    fireEvent.click(screen.getByRole('button', { name: 'Salvar' }))
    await waitFor(() => expect(onSalvo).toHaveBeenCalled())
    expect(h.updates.find((x) => x.t === 'fin_entries')!.row).toMatchObject({ competence_on: '2026-12-05', paid_on: '2026-12-05' })
  })
})
