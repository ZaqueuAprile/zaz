// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({ rpc: vi.fn() }))
vi.mock('../lib/supabase', () => ({ getSupabase: () => ({ rpc: (...a: unknown[]) => h.rpc(...a) }) }))

import { diasDigitadas, importarItens, importarPagamentos, importarPeriodo, mensagemSaipos, previaSaipos } from './apiSaipos'
import { ErroSaipos, type LeituraItens, type LeituraPagamentos, type LeituraPeriodo } from './saipos/ler'

const PAG: LeituraPagamentos = {
  tipo: 'pagamentos', arquivo: 'pag.xlsx', inicio: '2026-12-02', fim: '2026-12-07', linhasLidas: 3,
  vendas: [{ dia: '2026-12-02', forma: 'pix', cents: 1000 }], formasDesconhecidas: [],
}
const PER: LeituraPeriodo = {
  tipo: 'periodo', arquivo: 'per.xlsx', inicio: '2026-12-02', fim: '2026-12-06', linhasLidas: 4,
  dias: [{ dia: '2026-12-02', channel: 'salao', total_cents: 1000, taxa_cents: 90, pedidos: 3 }],
  pedidos: 3, cancelados: 1, origensDesconhecidas: [],
}
const ITENS: LeituraItens = {
  tipo: 'itens', arquivo: 'itens.xlsx', inicio: '2026-12-01', fim: '2026-12-31', linhasLidas: 2,
  itens: [{ nome: 'Pizza', quantidade: 2, cents: 8000 }, { nome: 'Coca cola zero', quantidade: 3, cents: 1500 }],
  quantidadesArredondadas: [],
}

beforeEach(() => { h.rpc.mockReset(); h.rpc.mockResolvedValue({ data: {}, error: null }) })

describe('apiSaipos', () => {
  it('previaSaipos monta o payload com os períodos e os nomes dos pratos', async () => {
    await previaSaipos('r1', [PAG, PER, ITENS])
    expect(h.rpc).toHaveBeenCalledWith('fin_saipos_previa', {
      rid: 'r1',
      p: {
        pagamentos: { inicio: '2026-12-02', fim: '2026-12-07' },
        periodo: { inicio: '2026-12-02', fim: '2026-12-06' },
        itens: { inicio: '2026-12-01', fim: '2026-12-31', nomes: ['Pizza', 'Coca cola zero'] },
      },
    })
  })

  it('previaSaipos só manda as partes presentes', async () => {
    await previaSaipos('r1', [PAG])
    expect(h.rpc).toHaveBeenCalledWith('fin_saipos_previa', { rid: 'r1', p: { pagamentos: { inicio: '2026-12-02', fim: '2026-12-07' } } })
  })

  it('importarPeriodo manda dias em snake_case', async () => {
    await importarPeriodo('r1', PER)
    expect(h.rpc).toHaveBeenCalledWith('fin_saipos_periodo', {
      rid: 'r1',
      p: { arquivo: 'per.xlsx', inicio: '2026-12-02', fim: '2026-12-06', linhas_lidas: 4, dias: PER.dias },
    })
  })

  it('importarPagamentos manda as vendas e a caixa', async () => {
    await importarPagamentos('r1', PAG, true)
    expect(h.rpc).toHaveBeenCalledWith('fin_saipos_pagamentos', {
      rid: 'r1',
      p: { arquivo: 'pag.xlsx', inicio: '2026-12-02', fim: '2026-12-07', linhas_lidas: 3, vendas: PAG.vendas },
      substituir_digitadas: true,
    })
  })

  it('importarItens manda prato_id ou criar conforme a escolha', async () => {
    await importarItens('r1', ITENS, { Pizza: { pratoId: 'm1' }, 'Coca cola zero': { criar: true } })
    expect(h.rpc).toHaveBeenCalledWith('fin_saipos_itens', {
      rid: 'r1',
      p: {
        arquivo: 'itens.xlsx', inicio: '2026-12-01', fim: '2026-12-31', linhas_lidas: 2,
        itens: [
          { nome: 'Pizza', quantidade: 2, cents: 8000, prato_id: 'm1' },
          { nome: 'Coca cola zero', quantidade: 3, cents: 1500, criar: true },
        ],
      },
    })
  })

  it('mensagemSaipos traduz os códigos das funções', () => {
    expect(mensagemSaipos({ code: 'P0001', message: 'mes_fechado', details: '{"meses":["2026-11-01","2026-12-01"]}' }))
      .toBe('Há mês fechado no período: nov/2026 e dez/2026. Reabra o mês para importar.')
    expect(mensagemSaipos({ code: 'P0001', message: 'vendas_digitadas', details: '{"dias":["2026-12-03","2026-12-04"]}' }))
      .toBe('Há vendas digitadas em 03/12/2026 e 04/12/2026. Marque "Substituir as vendas digitadas destes dias".')
    expect(mensagemSaipos({ code: 'P0001', message: 'periodo_em_conflito', details: '{"periodos":[{"inicio":"2026-12-01","fim":"2026-12-15"}]}' }))
      .toBe('Já há quantidades de pratos em 01/12/2026 a 15/12/2026 que cruzam este arquivo.')
    expect(mensagemSaipos({ code: 'P0001', message: 'conta_servico_ausente', details: '{}' }))
      .toBe('Falta a folha "Serviço 10%" no plano de contas.')
    expect(mensagemSaipos({ code: 'P0001', message: 'formato_invalido', details: '{"motivo":"dia"}' })).toBe('Arquivo com dados inválidos.')
    expect(mensagemSaipos({ code: '42501', message: 'sem acesso' })).toBe('Sem permissão para importar.')
    expect(mensagemSaipos({ message: 'Failed to fetch' })).toBe('Não foi possível gravar. Verifique a conexão e tente de novo.')
  })

  it('mês fechado sem meses (FIN01 do fin_month_guard) tem mensagem sem lista', () => {
    const msg = 'Há mês fechado no período. Reabra o mês para importar.'
    expect(mensagemSaipos({ code: 'FIN01', message: 'mes_fechado' })).toBe(msg)
    expect(mensagemSaipos({ code: 'FIN01', message: 'outra coisa' })).toBe(msg)
    expect(mensagemSaipos({ code: 'P0001', message: 'mes_fechado', details: '{}' })).toBe(msg)
    expect(mensagemSaipos({ code: 'P0001', message: 'mes_fechado', details: '{"meses":[]}' })).toBe(msg)
  })

  it('diasDigitadas lê os dias do erro vendas_digitadas', () => {
    expect(diasDigitadas({ code: 'P0001', message: 'vendas_digitadas', details: '{"dias":["2026-12-03"]}' })).toEqual(['2026-12-03'])
    expect(diasDigitadas({ code: 'P0001', message: 'mes_fechado', details: '{"dias":["2026-12-03"]}' })).toEqual([])
    expect(diasDigitadas(null)).toEqual([])
  })

  it('mensagemSaipos traduz os erros de leitura', () => {
    expect(mensagemSaipos(new ErroSaipos('formato_desconhecido', 'dre.xlsx'))).toBe(
      'Arquivo não reconhecido: dre.xlsx. Exporte do Saipos "Vendas por forma de pagamento", "Vendas por período" ou "Itens vendidos".')
    expect(mensagemSaipos(new ErroSaipos('arquivo_vazio', 'a.xlsx'))).toBe('Arquivo sem dados: a.xlsx.')
    expect(mensagemSaipos(new ErroSaipos('valor_negativo', 'a.xlsx'))).toBe('Valor negativo em a.xlsx (estorno?). Corrija no Saipos e exporte de novo.')
  })
})
