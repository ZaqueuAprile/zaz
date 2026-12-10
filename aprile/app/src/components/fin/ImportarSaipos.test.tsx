// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Leitura, LeituraItens, LeituraPagamentos, LeituraPeriodo } from '../../fin/saipos/ler'

const h = vi.hoisted(() => ({
  ler: vi.fn(),
  rpc: vi.fn(),
  previa: {} as Record<string, unknown>,
  falha: {} as Record<string, unknown>,
  pratos: [] as Array<Record<string, unknown>>,
  pratosErro: null as Record<string, unknown> | null,
}))

vi.mock('../../fin/saipos/ler', async (orig) => ({ ...(await orig<typeof import('../../fin/saipos/ler')>()), lerArquivo: h.ler }))

function tabela(t: string) {
  const b: Record<string, unknown> = {}
  for (const m of ['select', 'eq', 'order']) b[m] = () => b
  b.then = (res: (v: unknown) => unknown, rej: (e: unknown) => unknown) =>
    Promise.resolve(t === 'menu_items' && h.pratosErro
      ? { data: null, error: h.pratosErro }
      : { data: t === 'menu_items' ? h.pratos : null, error: null }).then(res, rej)
  return b
}
vi.mock('../../lib/supabase', () => ({ getSupabase: () => ({ from: tabela, rpc: (...a: unknown[]) => h.rpc(...a) }) }))

import { ErroSaipos } from '../../fin/saipos/ler'
import ImportarSaipos from './ImportarSaipos'

const PAG: LeituraPagamentos = {
  tipo: 'pagamentos', arquivo: 'pag.xlsx', inicio: '2026-12-02', fim: '2026-12-07', linhasLidas: 3,
  vendas: [
    { dia: '2026-12-02', forma: 'credito', cents: 1046751 },
    { dia: '2026-12-03', forma: 'pix', cents: 56630 },
    { dia: '2026-12-03', forma: 'externa', cents: 1000 },
  ],
  formasDesconhecidas: [],
}
const PER: LeituraPeriodo = {
  tipo: 'periodo', arquivo: 'per.xlsx', inicio: '2026-12-02', fim: '2026-12-07', linhasLidas: 33,
  dias: [
    { dia: '2026-12-02', channel: 'salao', total_cents: 1000000, taxa_cents: 90000, pedidos: 20 },
    { dia: '2026-12-03', channel: 'delivery', total_cents: 104381, taxa_cents: 18983, pedidos: 8 },
  ],
  pedidos: 28, cancelados: 5, origensDesconhecidas: [],
}
const ITENS: LeituraItens = {
  tipo: 'itens', arquivo: 'itens.xlsx', inicio: '2026-12-01', fim: '2026-12-31', linhasLidas: 2,
  itens: [{ nome: 'Pizza', quantidade: 2, cents: 8000 }, { nome: 'Coca cola zero', quantidade: 3, cents: 1500 }],
  quantidadesArredondadas: [],
}

const PREVIA_VAZIA = { digitadas: [], meses_fechados: [], servico_outros: [], taxa_paga: [], conflitos_itens: [], pratos: [] }

beforeEach(() => {
  h.ler.mockReset()
  h.rpc.mockReset()
  h.previa = { ...PREVIA_VAZIA }
  h.falha = {}
  h.pratosErro = null
  h.pratos = [{ id: 'm1', name: 'Pizza', active: true }, { id: 'm2', name: 'Refrigerante', active: true }]
  h.rpc.mockImplementation(async (nome: string) => {
    if (h.falha[nome]) return { data: null, error: h.falha[nome] }
    if (nome === 'fin_saipos_previa') return { data: h.previa, error: null }
    if (nome === 'fin_saipos_periodo') return { data: { import_id: 'i1', dias: 2, taxa: [] }, error: null }
    if (nome === 'fin_saipos_pagamentos') return { data: { import_id: 'i2', dias: 2, linhas: 3 }, error: null }
    if (nome === 'fin_saipos_itens') return { data: { import_id: 'i3', pratos: 2, criados: 1 }, error: null }
    return { data: null, error: null }
  })
})
afterEach(cleanup)

async function escolher(leituras: (Leitura | Error)[], props: { onImportado?: () => void } = {}) {
  for (const l of leituras) h.ler.mockImplementationOnce(async () => { if (l instanceof Error) throw l; return l })
  render(<ImportarSaipos rid="r1" nomeRestaurante="BOSSA CUCINA SBM" onImportado={props.onImportado ?? (() => {})} />)
  const arquivos = leituras.map((l, i) => new File(['x'], l instanceof ErroSaipos ? l.arquivo : (l as Leitura).arquivo ?? `f${i}.xlsx`))
  fireEvent.change(screen.getByLabelText('Importar do Saipos'), { target: { files: arquivos } })
}

const gravar = () => screen.getByRole('button', { name: 'Gravar' }) as HTMLButtonElement

describe('ImportarSaipos', () => {
  it('prévia mostra restaurante, totais e taxa', async () => {
    await escolher([PAG, PER])
    expect(await screen.findByText(/grava em:/)).toBeTruthy()
    expect(screen.getByText('BOSSA CUCINA SBM')).toBeTruthy()
    const pag = screen.getByLabelText('Vendas por forma de pagamento')
    expect(pag.textContent).toContain('Crédito R$ 10.467,51')
    expect(pag.textContent).toContain('Pix R$ 566,30')
    expect(pag.textContent).toContain('Vendas externas R$ 10,00')
    expect(pag.textContent).toContain('Total R$ 11.043,81')
    const per = screen.getByLabelText('Vendas por período')
    expect(per.textContent).toContain('28 pedidos (5 cancelados fora)')
    expect(per.textContent).toContain('Salão R$ 10.000,00')
    expect(per.textContent).toContain('Delivery R$ 1.043,81')
    expect(per.textContent).toContain('Taxa de serviço (Serviço 10%, a pagar): dez/2026 R$ 1.089,83')
    expect(h.rpc).toHaveBeenCalledWith('fin_saipos_previa', expect.objectContaining({ rid: 'r1' }))
    expect(gravar().disabled).toBe(false)
  })

  it('digitadas exigem a caixa', async () => {
    h.previa = { ...PREVIA_VAZIA, digitadas: ['2026-12-03', '2026-12-04'] }
    await escolher([PAG])
    await screen.findByText(/03\/12\/2026 e 04\/12\/2026 têm vendas digitadas/)
    expect(gravar().disabled).toBe(true)
    fireEvent.click(screen.getByLabelText('Substituir as vendas digitadas destes dias'))
    expect(gravar().disabled).toBe(false)
    fireEvent.click(gravar())
    await waitFor(() => expect(h.rpc).toHaveBeenCalledWith('fin_saipos_pagamentos', expect.objectContaining({ substituir_digitadas: true })))
  })

  it('mês fechado bloqueia gravar e mostra a mensagem', async () => {
    h.previa = { ...PREVIA_VAZIA, meses_fechados: ['2026-12-01'] }
    await escolher([PAG, PER])
    expect(await screen.findByText('Há mês fechado no período: dez/2026. Reabra o mês para importar.')).toBeTruthy()
    expect(gravar().disabled).toBe(true)
  })

  it('conflito de itens bloqueia gravar e mostra a mensagem', async () => {
    h.previa = { ...PREVIA_VAZIA, conflitos_itens: [{ inicio: '2026-12-01', fim: '2026-12-15' }],
      pratos: [{ nome: 'Pizza', prato_id: 'm1', prato_nome: 'Pizza' }, { nome: 'Coca cola zero', prato_id: null, prato_nome: null }] }
    await escolher([ITENS])
    expect(await screen.findByText('Já há quantidades de pratos em 01/12/2026 a 15/12/2026 que cruzam este arquivo.')).toBeTruthy()
    expect(gravar().disabled).toBe(true)
  })

  it('prato novo: criar por padrão, ou escolher prato existente', async () => {
    h.previa = { ...PREVIA_VAZIA, pratos: [{ nome: 'Pizza', prato_id: 'm1', prato_nome: 'Pizza' }, { nome: 'Coca cola zero', prato_id: null, prato_nome: null }] }
    await escolher([ITENS])
    const sel = await screen.findByLabelText('Coca cola zero') as HTMLSelectElement
    expect(screen.getByLabelText('Itens vendidos').textContent).toContain('2 pratos, 1 novo')
    expect(sel.value).toBe('criar')
    await waitFor(() => expect(screen.getByRole('option', { name: 'É o prato Refrigerante' })).toBeTruthy())
    fireEvent.click(gravar())
    await waitFor(() => expect(h.rpc).toHaveBeenCalledWith('fin_saipos_itens', expect.anything()))
    let p = (h.rpc.mock.calls.find((c) => c[0] === 'fin_saipos_itens')![1] as { p: { itens: unknown[] } }).p
    expect(p.itens).toEqual([
      { nome: 'Pizza', quantidade: 2, cents: 8000, prato_id: 'm1' },
      { nome: 'Coca cola zero', quantidade: 3, cents: 1500, criar: true },
    ])

    cleanup()
    h.rpc.mockClear()
    await escolher([ITENS])
    fireEvent.change(await screen.findByLabelText('Coca cola zero'), { target: { value: 'm2' } })
    fireEvent.click(gravar())
    await waitFor(() => expect(h.rpc).toHaveBeenCalledWith('fin_saipos_itens', expect.anything()))
    p = (h.rpc.mock.calls.find((c) => c[0] === 'fin_saipos_itens')![1] as { p: { itens: unknown[] } }).p
    expect(p.itens[1]).toEqual({ nome: 'Coca cola zero', quantidade: 3, cents: 1500, prato_id: 'm2' })
  })

  it('grava na ordem período, pagamentos, itens e chama onImportado', async () => {
    h.previa = { ...PREVIA_VAZIA, pratos: [{ nome: 'Pizza', prato_id: 'm1', prato_nome: 'Pizza' }, { nome: 'Coca cola zero', prato_id: 'm2', prato_nome: 'Refrigerante' }] }
    const onImportado = vi.fn()
    await escolher([ITENS, PAG, PER], { onImportado })
    await screen.findByText(/grava em:/)
    fireEvent.click(gravar())
    expect(await screen.findByText('Importado: 2 dias de vendas, 2 pratos')).toBeTruthy()
    const ordem = h.rpc.mock.calls.map((c) => c[0]).filter((n) => n !== 'fin_saipos_previa')
    expect(ordem).toEqual(['fin_saipos_periodo', 'fin_saipos_pagamentos', 'fin_saipos_itens'])
    expect(onImportado).toHaveBeenCalledTimes(1)
    expect(screen.queryByRole('button', { name: 'Gravar' })).toBeNull()
  })

  it('falha no segundo arquivo informa qual não entrou', async () => {
    h.falha.fin_saipos_pagamentos = { code: 'P0001', message: 'vendas_digitadas', details: '{"dias":["2026-12-03"]}' }
    const onImportado = vi.fn()
    await escolher([PAG, PER, ITENS], { onImportado })
    await screen.findByText(/grava em:/)
    fireEvent.click(gravar())
    expect(await screen.findByText(
      'Não entrou: pag.xlsx — Há vendas digitadas em 03/12/2026. Marque "Substituir as vendas digitadas destes dias".')).toBeTruthy()
    expect(screen.getByText('Gravado: per.xlsx')).toBeTruthy()
    expect(h.rpc.mock.calls.some((c) => c[0] === 'fin_saipos_itens')).toBe(false)
    expect(onImportado).toHaveBeenCalledTimes(1)
  })

  it('vendas_digitadas ao gravar mostra a caixa; nova tentativa não regrava o que já entrou', async () => {
    h.falha.fin_saipos_pagamentos = { code: 'P0001', message: 'vendas_digitadas', details: '{"dias":["2026-12-03"]}' }
    await escolher([PAG, PER])
    await screen.findByText(/grava em:/)
    expect(screen.queryByLabelText('Substituir as vendas digitadas destes dias')).toBeNull()
    fireEvent.click(gravar())
    await screen.findByText(/Não entrou: pag\.xlsx/)
    expect(screen.getByText(/03\/12\/2026 tem vendas digitadas/)).toBeTruthy()
    expect(gravar().disabled).toBe(true)
    fireEvent.click(screen.getByLabelText('Substituir as vendas digitadas destes dias'))
    delete h.falha.fin_saipos_pagamentos
    fireEvent.click(gravar())
    expect(await screen.findByText('Importado: 2 dias de vendas')).toBeTruthy()
    const ordem = h.rpc.mock.calls.map((c) => c[0]).filter((n) => n !== 'fin_saipos_previa')
    expect(ordem).toEqual(['fin_saipos_periodo', 'fin_saipos_pagamentos', 'fin_saipos_pagamentos'])
    expect(h.rpc).toHaveBeenLastCalledWith('fin_saipos_pagamentos', expect.objectContaining({ substituir_digitadas: true }))
  })

  it('nova tentativa depois de falha parcial pula os arquivos já gravados', async () => {
    h.previa = { ...PREVIA_VAZIA, pratos: [{ nome: 'Pizza', prato_id: 'm1', prato_nome: 'Pizza' }, { nome: 'Coca cola zero', prato_id: 'm2', prato_nome: 'Refrigerante' }] }
    h.falha.fin_saipos_itens = { message: 'Failed to fetch' }
    const onImportado = vi.fn()
    await escolher([PAG, PER, ITENS], { onImportado })
    await screen.findByText(/grava em:/)
    fireEvent.click(gravar())
    await screen.findByText(/Não entrou: itens\.xlsx/)
    expect(screen.getByText('Gravado: per.xlsx')).toBeTruthy()
    expect(screen.getByText('Gravado: pag.xlsx')).toBeTruthy()
    delete h.falha.fin_saipos_itens
    fireEvent.click(gravar())
    expect(await screen.findByText('Importado: 2 pratos')).toBeTruthy()
    const ordem = h.rpc.mock.calls.map((c) => c[0]).filter((n) => n !== 'fin_saipos_previa')
    expect(ordem).toEqual(['fin_saipos_periodo', 'fin_saipos_pagamentos', 'fin_saipos_itens', 'fin_saipos_itens'])
    expect(onImportado).toHaveBeenCalledTimes(2)
  })

  it('falha da prévia que não é permissão nem formato pede para tentar de novo', async () => {
    h.falha.fin_saipos_previa = { message: 'Failed to fetch' }
    await escolher([PAG])
    expect(await screen.findByText('Não foi possível montar a prévia. Tente de novo.')).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Gravar' })).toBeNull()
  })

  it('falha da prévia por permissão ou formato mantém a mensagem própria', async () => {
    h.falha.fin_saipos_previa = { code: '42501', message: 'sem acesso' }
    await escolher([PAG])
    expect(await screen.findByText('Sem permissão para importar.')).toBeTruthy()
    cleanup()
    h.falha.fin_saipos_previa = { code: 'P0001', message: 'formato_invalido', details: '{}' }
    await escolher([PAG])
    expect(await screen.findByText('Arquivo com dados inválidos.')).toBeTruthy()
  })

  it('cardápio que não carrega avisa que só dá para criar pratos novos', async () => {
    h.pratosErro = { message: 'Failed to fetch' }
    h.previa = { ...PREVIA_VAZIA, pratos: [{ nome: 'Pizza', prato_id: 'm1', prato_nome: 'Pizza' }, { nome: 'Coca cola zero', prato_id: null, prato_nome: null }] }
    await escolher([ITENS])
    expect((await screen.findByLabelText('Avisos')).textContent).toContain('Não foi possível carregar os pratos; só dá para criar pratos novos agora.')
    expect(gravar().disabled).toBe(false)
  })

  it('formas desconhecidas e origens desconhecidas viram avisos', async () => {
    h.previa = { ...PREVIA_VAZIA, servico_outros: [{ mes: '2026-12-01', cents: 5000 }], taxa_paga: [{ mes: '2026-12-01', cents: 70000 }] }
    await escolher([
      { ...PAG, formasDesconhecidas: ['Voucher'] },
      { ...PER, origensDesconhecidas: ['Balcão'] },
      { ...ITENS, quantidadesArredondadas: ['Pizza'] },
    ])
    const avisos = await screen.findByLabelText('Avisos')
    expect(avisos.textContent).toContain("Forma 'Voucher' gravada como Vendas externas")
    expect(avisos.textContent).toContain("Origem 'Balcão' contada como Salão")
    expect(avisos.textContent).toContain('Quantidade arredondada: Pizza')
    expect(avisos.textContent).toContain('Já há R$ 50,00 em Serviço 10% em dez/2026; pode duplicar a dedução')
    expect(avisos.textContent).toContain('A taxa de dez/2026 já foi marcada como paga (R$ 700,00); o valor será recalculado')
  })

  it('sem arquivo de período avisa que taxa e pedidos não mudam', async () => {
    await escolher([PAG])
    expect((await screen.findByLabelText('Avisos')).textContent).toContain('Sem arquivo de período: taxa e pedidos não mudam')
  })

  it('arquivo não reconhecido mostra o erro e não monta a prévia', async () => {
    await escolher([PAG, new ErroSaipos('formato_desconhecido', 'dre.xlsx')])
    expect(await screen.findByText(/Arquivo não reconhecido: dre\.xlsx\./)).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Gravar' })).toBeNull()
    expect(h.rpc).not.toHaveBeenCalled()
  })

  it('dois arquivos do mesmo tipo são recusados', async () => {
    await escolher([PAG, { ...PAG, arquivo: 'pag2.xlsx' }])
    expect(await screen.findByText('Escolha um arquivo de cada tipo: pag.xlsx e pag2.xlsx são de Vendas por forma de pagamento.')).toBeTruthy()
    expect(h.rpc).not.toHaveBeenCalled()
  })
})
