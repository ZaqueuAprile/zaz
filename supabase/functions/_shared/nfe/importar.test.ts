import { readFileSync } from 'node:fs'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { ContaBot } from '../finbot/conta.ts'
import { importarDocumento, textoResultado } from './importar.ts'
import { ErroDocumento, FakeNfeStore } from './store.ts'

const fx = (nome: string) => readFileSync(new URL(`./fixtures/${nome}`, import.meta.url), 'utf8')
const RID = 'rest-1'
const CNPJ = '12345678000199'
const CHAVE_DUP = '35261211222333000181550010000012341000012345'
const CHAVE_PIX = '35261211222333000181550010000012351000012352'

let store: FakeNfeStore
let log: ReturnType<typeof vi.fn<(e: string, d: Record<string, unknown>) => void>>

const importar = (xml: string, origem: 'xml' | 'sefaz' = 'xml') => importarDocumento({ restaurantId: RID, xml, origem, store, log })
const nota = (chave: string) => store.notas.find((n) => n.chave === chave)
/** com-duplicatas.xml com a 2ª duplicata zerada (desconto que zerou a parcela). */
const dupZerada = () => fx('com-duplicatas.xml').replace('<vDup>115.00</vDup>', '<vDup>0.00</vDup>')

beforeEach(() => {
  store = new FakeNfeStore()
  store.restaurantes.set(RID, { cnpj: CNPJ })
  log = vi.fn<(e: string, d: Record<string, unknown>) => void>()
})

describe('importarDocumento', () => {
  it('lança uma parcela por duplicata, com conta sugerida e receipt_path', async () => {
    const conta: ContaBot = { id: 'c-insumos', dreGroup: 'cmv', partner: false, active: true, level: 'folha' }
    store.contas = [conta]
    store.aliases.set('distribuidora teste', 'c-insumos')

    const r = await importar(fx('com-duplicatas.xml'))

    expect(r.status).toBe('lancada')
    if (r.status !== 'lancada') return
    expect(r.parcelas).toBe(3)
    expect(store.lancamentos).toHaveLength(3)
    expect(store.lancamentos.map((l) => l.amountCents)).toEqual([12000, 11500, 11000])
    for (const l of store.lancamentos) {
      expect(l).toMatchObject({
        status: 'a_conferir', origin: 'sefaz', kind: 'saida', accountId: 'c-insumos', supplier: 'Distribuidora Teste',
        receiptPath: `${RID}/nfe/${CHAVE_DUP}.xml`, competenceOn: '2026-11-20',
      })
    }
    expect(store.lancamentos[0].description).toBe('NF 1234 — Distribuidora Teste (1/3)')
    expect(store.ligacoes.map((l) => l.parcela)).toEqual([1, 2, 3])
    expect(nota(CHAVE_DUP)).toMatchObject({ id: r.nfeId, situacao: 'lancada', motivo: null, xmlPath: `${RID}/nfe/${CHAVE_DUP}.xml`, origem: 'xml' })
    expect(store.itens.get(r.nfeId)).toHaveLength(2)
    expect(store.xmls.get(`${RID}/nfe/${CHAVE_DUP}.xml`)).toBe(fx('com-duplicatas.xml'))
    expect(textoResultado(r)).toBe('Lançada (3 parcelas)')
  })

  it('fornecedor novo: recomenda a conta pelo NCM dos itens (farinha → Estoque seco)', async () => {
    store.contas = [
      { id: 'c-seco', nome: 'Estoque seco', dreGroup: 'cmv_comida', partner: false, active: true, level: 'folha' },
      { id: 'c-hf', nome: 'Hortifruti cozinha', dreGroup: 'cmv_comida', partner: false, active: true, level: 'folha' },
    ]
    const r = await importar(fx('pix-avista.xml'))
    expect(r.status).toBe('lancada')
    expect(store.lancamentos.map((l) => l.accountId)).toEqual(['c-seco'])
  })

  it('fornecedor conhecido (apelido) vence a recomendação pelo NCM', async () => {
    store.contas = [
      { id: 'c-seco', nome: 'Estoque seco', dreGroup: 'cmv_comida', partner: false, active: true, level: 'folha' },
      { id: 'c-insumos', nome: 'Insumos', dreGroup: 'cmv_comida', partner: false, active: true, level: 'folha' },
    ]
    store.aliases.set('distribuidora teste ltda', 'c-insumos')
    await importar(fx('pix-avista.xml'))
    expect(store.lancamentos.map((l) => l.accountId)).toEqual(['c-insumos'])
  })

  it('importar chama precosDosInsumos com o id da nota', async () => {
    const r = await importar(fx('com-duplicatas.xml'))
    expect(r.status).toBe('lancada')
    if (r.status !== 'lancada') return
    expect(store.precosChamados).toEqual([r.nfeId])
  })

  it('falha em precosDosInsumos não impede os lançamentos e só loga ids', async () => {
    store.precosDosInsumos = async () => {
      throw new Error('Distribuidora caiu')
    }
    const r = await importar(fx('com-duplicatas.xml'))
    expect(r).toMatchObject({ status: 'lancada', parcelas: 3 })
    expect(store.lancamentos).toHaveLength(3)
    expect(nota(CHAVE_DUP)?.situacao).toBe('lancada')
    expect(log).toHaveBeenCalledWith('nfe_precos_falhou', { restaurantId: RID, chave: CHAVE_DUP, nfeId: r.status === 'lancada' ? r.nfeId : '' })
    expect(JSON.stringify(log.mock.calls)).not.toContain('Distribuidora')
  })

  it('resumo, nota sem itens e nota que já existia não chamam precosDosInsumos', async () => {
    await importar(fx('resumo.xml'))
    await importar(fx('pix-avista.xml').replace(/<det\b[\s\S]*?<\/det>/g, ''))
    expect(store.precosChamados).toEqual([])
    await importar(fx('com-duplicatas.xml'))
    expect(store.precosChamados).toHaveLength(1)
    await importar(fx('com-duplicatas.xml'))
    expect(store.precosChamados).toHaveLength(1)
  })

  it('não grava conteúdo da nota no log', async () => {
    await importar(fx('com-duplicatas.xml'))
    const texto = JSON.stringify(log.mock.calls)
    expect(texto).not.toContain('Distribuidora')
    expect(texto).not.toContain('Farinha')
  })

  it('mesma chave de novo: já existia, nada novo', async () => {
    await importar(fx('com-duplicatas.xml'))
    const r = await importar(fx('com-duplicatas.xml'))
    expect(r).toEqual({ status: 'ja_existia' })
    expect(store.lancamentos).toHaveLength(3)
    expect(store.notas).toHaveLength(1)
    expect(textoResultado(r)).toBe('Já estava no Hub')
  })

  it('XML depois da mesma nota vinda da sefaz: já existia', async () => {
    await importar(fx('pix-avista.xml'), 'sefaz')
    expect(await importar(fx('pix-avista.xml'), 'xml')).toEqual({ status: 'ja_existia' })
    expect(store.lancamentos).toHaveLength(1)
    expect(nota(CHAVE_PIX)?.origem).toBe('sefaz')
  })

  it('resumo e depois a nota completa: completa e lança', async () => {
    const res = await importar(fx('resumo.xml'), 'sefaz')
    expect(res.status).toBe('resumo')
    expect(store.lancamentos).toHaveLength(0)
    expect(store.notas[0]).toMatchObject({ situacao: 'resumo', xmlPath: null })
    expect(await importar(fx('resumo.xml'), 'sefaz')).toEqual({ status: 'ja_existia' })

    // a nota completa da chave do resumo: reaproveita a linha
    const chave = store.notas[0].chave
    const completa = fx('pix-avista.xml').replaceAll(CHAVE_PIX, chave)
    const r = await importar(completa, 'sefaz')
    expect(r.status).toBe('lancada')
    expect(store.notas).toHaveLength(1)
    expect(store.notas[0]).toMatchObject({ situacao: 'lancada', numero: '1235', xmlPath: `${RID}/nfe/${chave}.xml` })
    expect(store.lancamentos).toHaveLength(1)
  })

  it('cancelamento antes da nota: guarda cancelada e o XML depois não lança', async () => {
    expect(await importar(fx('cancelamento.xml'))).toEqual({ status: 'cancelamento' })
    expect(nota(CHAVE_DUP)).toMatchObject({ situacao: 'cancelada', canceladaEm: '2026-11-26' })
    expect(await importar(fx('com-duplicatas.xml'))).toEqual({ status: 'ja_existia' })
    expect(store.lancamentos).toHaveLength(0)
    expect(store.xmls.size).toBe(0)
  })

  it('cancelamento depois de lançar: parcelas a conferir viram descartado', async () => {
    await importar(fx('com-duplicatas.xml'))
    expect(await importar(fx('cancelamento.xml'))).toEqual({ status: 'cancelamento' })
    expect(store.lancamentos.map((l) => l.status)).toEqual(['descartado', 'descartado', 'descartado'])
    expect(nota(CHAVE_DUP)).toMatchObject({ situacao: 'cancelada', canceladaEm: '2026-11-26' })
    expect(textoResultado({ status: 'cancelamento' })).toBe('Cancelamento registrado')
  })

  it('cancelamento com parcela confirmada: ela continua, nota cancelada com alerta', async () => {
    await importar(fx('com-duplicatas.xml'))
    store.lancamentos[0].status = 'confirmado'
    await importar(fx('cancelamento.xml'))
    expect(store.lancamentos.map((l) => l.status)).toEqual(['confirmado', 'descartado', 'descartado'])
    expect(nota(CHAVE_DUP)).toMatchObject({ situacao: 'cancelada', alertaDispensado: false })
  })

  it('cancelamento: mês fechado deixa as parcelas e anota o motivo', async () => {
    await importar(fx('com-duplicatas.xml'))
    store.fecharMes(RID, '2026-11')
    await importar(fx('cancelamento.xml'))
    expect(store.lancamentos.every((l) => l.status === 'a_conferir')).toBe(true)
    expect(nota(CHAVE_DUP)).toMatchObject({ situacao: 'cancelada', motivo: 'Mês fechado.' })
  })

  it('outro CNPJ: recusada, nota gravada, sem lançamento nem XML', async () => {
    store.restaurantes.set(RID, { cnpj: '99888777000166' })
    const r = await importar(fx('com-duplicatas.xml'))
    expect(r).toEqual({ status: 'recusada_cnpj' })
    expect(nota(CHAVE_DUP)).toMatchObject({ situacao: 'recusada', motivo: 'Nota de outro CNPJ', xmlPath: null })
    expect(store.lancamentos).toHaveLength(0)
    expect(store.xmls.size).toBe(0)
    expect(await importar(fx('com-duplicatas.xml'))).toEqual({ status: 'recusada_cnpj' })
    expect(store.notas).toHaveLength(1)
    expect(textoResultado(r)).toBe('Recusada: nota de outro CNPJ')
  })

  it('restaurante sem CNPJ: recusada; com CNPJ cadastrado, reenviar lança na mesma linha', async () => {
    store.restaurantes.set(RID, { cnpj: null })
    expect(await importar(fx('pix-avista.xml'))).toEqual({ status: 'recusada_cnpj' })
    expect(nota(CHAVE_PIX)?.situacao).toBe('recusada')
    store.restaurantes.set(RID, { cnpj: CNPJ })
    const r = await importar(fx('pix-avista.xml'))
    expect(r.status).toBe('lancada')
    expect(store.notas).toHaveLength(1)
    expect(nota(CHAVE_PIX)).toMatchObject({ situacao: 'lancada', motivo: null, xmlPath: `${RID}/nfe/${CHAVE_PIX}.xml` })
    expect(store.lancamentos).toHaveLength(1)
  })

  it('destinatário CPF: recusada', async () => {
    const r = await importar(fx('nfe-sem-proc.xml'))
    expect(r).toEqual({ status: 'recusada_cnpj' })
  })

  it('duplicado: lança mesmo assim e grava duplicate_of', async () => {
    store.lancamentos.push({
      id: 'antigo', restaurantId: RID, kind: 'saida', amountCents: 30000, description: 'boleto', supplier: 'x', accountId: null,
      competenceOn: '2026-11-19', dueOn: '2026-11-19', paidOn: null, paymentMethod: null, receiptPath: 'x', status: 'a_conferir', origin: 'sefaz',
    })
    const r = await importar(fx('pix-avista.xml'))
    expect(r.status).toBe('lancada')
    expect(store.ligacoes[0].duplicateOf).toBe('antigo')
  })

  it('parcelas de valor igual da mesma nota não se marcam como duplicadas entre si', async () => {
    const xml = fx('com-duplicatas.xml').replace(/<vDup>[^<]*<\/vDup>/g, '<vDup>100.00</vDup>')
    await importar(xml)
    expect(store.ligacoes.map((l) => l.duplicateOf)).toEqual([null, null, null])
  })

  it('mês fechado: nota lançada com motivo e sem lançamentos', async () => {
    store.fecharMes(RID, '2026-11')
    const r = await importar(fx('pix-avista.xml'))
    expect(r).toEqual({ status: 'mes_fechado' })
    expect(textoResultado(r)).toBe('Mês fechado')
    expect(nota(CHAVE_PIX)).toMatchObject({ situacao: 'lancada', motivo: 'Mês fechado.' })
    expect(store.lancamentos).toHaveLength(0)
  })

  it('não-NF-e: texto e NFC-e', async () => {
    expect(await importar(fx('nao-xml.txt'))).toEqual({ status: 'nao_nfe' })
    expect(await importar(fx('nfce.xml'))).toEqual({ status: 'nao_nfe' })
    expect(store.notas).toHaveLength(0)
    expect(textoResultado({ status: 'nao_nfe' })).toBe('Não é uma NF-e')
  })

  it('textos de uma parcela só', () => {
    expect(textoResultado({ status: 'lancada', parcelas: 1, nfeId: 'x' })).toBe('Lançada')
  })

  it('duas importações ao mesmo tempo da mesma chave: um só conjunto de lançamentos', async () => {
    let liberar!: () => void
    const portao = new Promise<void>((r) => { liberar = r })
    let entrou!: () => void
    const noInsert = new Promise<void>((r) => { entrou = r })
    const original = store.insertEntry.bind(store)
    store.insertEntry = async (e) => {
      entrou()
      await portao
      return original(e)
    }
    const primeira = importar(fx('com-duplicatas.xml'))
    await noInsert
    const segunda = await importar(fx('com-duplicatas.xml'))
    expect(segunda).toEqual({ status: 'ja_existia' })
    liberar()
    const r = await primeira
    expect(r).toMatchObject({ status: 'lancada', parcelas: 3 })
    expect(store.lancamentos).toHaveLength(3)
    expect(store.ligacoes).toHaveLength(3)
    // reserva solta: depois de lançada, continua ja_existia (e a reserva não trava nada)
    expect(await importar(fx('com-duplicatas.xml'))).toEqual({ status: 'ja_existia' })
  })

  it('chave nova inserida por outra importação no meio: não lança erro', async () => {
    const original = store.inserirNota.bind(store)
    store.inserirNota = async (n) => {
      await original(n) // a outra importação chega primeiro
      return original(n) // e a nossa bate na chave repetida
    }
    const r = await importar(fx('pix-avista.xml'))
    expect(r.status).toBe('lancada')
    expect(store.notas).toHaveLength(1)
    expect(store.lancamentos).toHaveLength(1)
  })

  it('queda no meio das parcelas: a nota fica em resumo e reenviar completa só o que faltou', async () => {
    const original = store.insertEntry.bind(store)
    let n = 0
    store.insertEntry = async (e) => (++n === 2 ? { erro: 'outro', detalhe: 'codigo_x' } : original(e))
    await expect(importar(fx('com-duplicatas.xml'))).rejects.toThrow()
    expect(nota(CHAVE_DUP)?.situacao).toBe('resumo')
    expect(store.lancamentos).toHaveLength(1)
    expect(JSON.stringify(log.mock.calls)).not.toContain('codigo_x')

    store.insertEntry = original
    const r = await importar(fx('com-duplicatas.xml'))
    expect(r).toMatchObject({ status: 'lancada', parcelas: 2 })
    expect(store.lancamentos.map((l) => l.amountCents)).toEqual([12000, 11500, 11000])
    expect(store.ligacoes.map((l) => l.parcela)).toEqual([1, 2, 3])
    expect(nota(CHAVE_DUP)?.situacao).toBe('lancada')
  })

  it('retomada ignora, no duplicado, os lançamentos já ligados da própria nota', async () => {
    const xml = fx('com-duplicatas.xml').replace(/<vDup>[^<]*<\/vDup>/g, '<vDup>100.00</vDup>')
    const original = store.insertEntry.bind(store)
    let n = 0
    store.insertEntry = async (e) => (++n === 2 ? { erro: 'outro' } : original(e))
    await expect(importar(xml)).rejects.toThrow()
    store.insertEntry = original
    await importar(xml)
    expect(store.ligacoes.map((l) => l.duplicateOf)).toEqual([null, null, null])
  })

  it('cancelamento de nota ainda em resumo: vira cancelada e o XML depois não lança', async () => {
    await importar(fx('resumo.xml'), 'sefaz')
    const chave = store.notas[0].chave
    const cancel = fx('cancelamento.xml').replaceAll(CHAVE_DUP, chave)
    expect(await importar(cancel)).toEqual({ status: 'cancelamento' })
    expect(store.notas[0]).toMatchObject({ situacao: 'cancelada', alertaDispensado: true })
    expect(await importar(fx('pix-avista.xml').replaceAll(CHAVE_PIX, chave))).toEqual({ status: 'ja_existia' })
    expect(store.lancamentos).toHaveLength(0)
  })

  it('duplicata de valor zero não vira lançamento: as outras entram e o motivo fica na nota', async () => {
    const r = await importar(dupZerada())
    expect(r).toMatchObject({ status: 'lancada', parcelas: 2 })
    expect(store.lancamentos.map((l) => l.amountCents)).toEqual([12000, 11000])
    expect(store.ligacoes.map((l) => l.parcela)).toEqual([1, 3])
    expect(nota(CHAVE_DUP)).toMatchObject({ situacao: 'lancada', motivo: 'Parcela sem valor não lançada.' })
  })

  it('nota inteira de valor zero (bonificação): lançada sem lançamento, com o motivo', async () => {
    const xml = fx('pix-avista.xml').replace(/<vNF>[^<]+<\/vNF>/, '<vNF>0.00</vNF>')
    const r = await importar(xml)
    expect(r).toMatchObject({ status: 'lancada', parcelas: 0 })
    expect(store.lancamentos).toHaveLength(0)
    expect(nota(CHAVE_PIX)).toMatchObject({ situacao: 'lancada', motivo: 'Parcela sem valor não lançada.' })
  })

  it('insert recusado pelo banco por dado inválido vira ErroDocumento; queda de conexão não', async () => {
    store.insertEntry = async () => ({ erro: 'outro', detalhe: '23514' })
    await expect(importar(fx('pix-avista.xml'))).rejects.toBeInstanceOf(ErroDocumento)
    store = new FakeNfeStore()
    store.restaurantes.set(RID, { cnpj: CNPJ })
    store.insertEntry = async () => ({ erro: 'outro', detalhe: '' })
    const e = await importar(fx('pix-avista.xml')).catch((x) => x)
    expect(e).toBeInstanceOf(Error)
    expect(e).not.toBeInstanceOf(ErroDocumento)
  })

  it('cancelamento que chega durante a importação: lançamentos novos são descartados', async () => {
    const orig = store.insertEntry.bind(store)
    let cancelou = false
    store.insertEntry = async (e) => {
      const r = await orig(e)
      if (!cancelou) {
        cancelou = true
        // outra importação registra o cancelamento enquanto esta ainda lança as parcelas
        const n = nota(CHAVE_DUP)!
        Object.assign(n, { situacao: 'cancelada', canceladaEm: '2026-11-21', alertaDispensado: true })
      }
      return r
    }
    await importar(fx('com-duplicatas.xml'))
    expect(store.lancamentos.map((l) => l.status)).toEqual(['descartado', 'descartado', 'descartado'])
    expect(nota(CHAVE_DUP)?.situacao).toBe('cancelada')
  })
})
