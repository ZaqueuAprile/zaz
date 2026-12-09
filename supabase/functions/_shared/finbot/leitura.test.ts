import type Anthropic from '@anthropic-ai/sdk'
import { describe, expect, it } from 'vitest'
import { criarLeitor, LEITURA_TOOL, pareceSerPagamento, validarLeitura } from './leitura.ts'

describe('pareceSerPagamento', () => {
  it.each(['paguei o gás R$ 120', 'pix 350,00 peixaria', 'boleto vence dia 15 - 1.234,56', 'NF recebida R$ 80', 'transferência de 1.200,00', 'depósito R$ 300'])('verdadeiro: %s', (t) => {
    expect(pareceSerPagamento(t)).toBe(true)
  })
  it.each(['bom dia pessoal', 'pix', 'chegaram 30 kg', 'R$ 50'])('falso: %s', (t) => {
    expect(pareceSerPagamento(t)).toBe(false)
  })
})

describe('validarLeitura', () => {
  const hoje = '2026-12-09'
  it('mantém valor inteiro e arredonda não inteiro', () => {
    expect(validarLeitura({ valor_centavos: 12345 }, hoje).amountCents).toBe(12345)
    expect(validarLeitura({ valor_centavos: 123.6 }, hoje).amountCents).toBe(124)
  })
  it('valor inválido vira null', () => {
    for (const v of [-1, 0, 1e300, 'abc', NaN, Infinity, null, undefined]) {
      expect(validarLeitura({ valor_centavos: v }, hoje).amountCents).toBeNull()
    }
  })
  it('datas: dentro de 400 dias fica, fora ou inválida vira null', () => {
    expect(validarLeitura({ data: '2025-12-01' }, hoje).data).toBe('2025-12-01')
    expect(validarLeitura({ data: '2028-01-15' }, hoje).data).toBeNull()
    expect(validarLeitura({ data: '2025-01-01' }, hoje).data).toBeNull()
    expect(validarLeitura({ data: '2026-02-30' }, hoje).data).toBeNull()
    expect(validarLeitura({ vencimento: '2026-12-15' }, hoje).vencimento).toBe('2026-12-15')
    expect(validarLeitura({ vencimento: 'amanhã' }, hoje).vencimento).toBeNull()
  })
  it('forma fora da lista vira null', () => {
    expect(validarLeitura({ forma: 'cheque' }, hoje).forma).toBeNull()
    expect(validarLeitura({ forma: 'pix' }, hoje).forma).toBe('pix')
  })
  it('descrição cortada em 140', () => {
    expect(validarLeitura({ descricao: 'x'.repeat(300) }, hoje).descricao).toHaveLength(140)
  })
  it('entrada vazia ou lixo não lança', () => {
    expect(validarLeitura({}, hoje)).toEqual({
      financeiro: false, kind: 'saida', amountCents: null, data: null, vencimento: null,
      pago: false, fornecedor: null, descricao: '', forma: null,
    })
    expect(validarLeitura(null, hoje).financeiro).toBe(false)
    expect(validarLeitura('x', hoje).financeiro).toBe(false)
  })
  it('lê todos os campos', () => {
    expect(validarLeitura({
      e_financeiro: true, tipo: 'entrada', valor_centavos: 5000, data: '2026-12-08', vencimento: null,
      pago: true, fornecedor: ' Cliente X ', descricao: 'Pix', forma: 'pix',
    }, hoje)).toEqual({
      financeiro: true, kind: 'entrada', amountCents: 5000, data: '2026-12-08', vencimento: null,
      pago: true, fornecedor: 'Cliente X', descricao: 'Pix', forma: 'pix',
    })
  })
})

function fakeClient(content: unknown[]) {
  const calls: any[] = []
  const client = { messages: { create: async (p: unknown, o: unknown) => { calls.push({ p, o }); return { content } } } }
  return { client: client as unknown as Anthropic, calls }
}
const toolUse = { type: 'tool_use', id: 't1', name: 'registrar_leitura', input: { e_financeiro: true, valor_centavos: 9990 } }

describe('criarLeitor', () => {
  it('força a ferramenta e manda imagem + legenda', async () => {
    const { client, calls } = fakeClient([toolUse])
    const r = await criarLeitor(client, 'modelo-x')({ media: { bytes: new Uint8Array([1, 2, 3]), mimetype: 'image/jpeg' }, texto: 'pago no pix', hoje: '2026-12-09' })
    expect(r.amountCents).toBe(9990)
    const { p, o } = calls[0]
    expect(p.model).toBe('modelo-x')
    expect(p.tool_choice).toEqual({ type: 'tool', name: 'registrar_leitura' })
    expect(p.tools).toEqual([LEITURA_TOOL])
    expect(p.system).toContain('2026-12-09')
    expect(p.messages[0].content[0]).toEqual({ type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: 'AQID' } })
    expect(p.messages[0].content[1]).toEqual({ type: 'text', text: 'pago no pix' })
    expect(o).toEqual({ timeout: 20_000, maxRetries: 1 })
  })
  it('PDF vira bloco document', async () => {
    const { client, calls } = fakeClient([toolUse])
    await criarLeitor(client, 'm')({ media: { bytes: new Uint8Array([1]), mimetype: 'application/pdf' }, texto: '', hoje: '2026-12-09' })
    expect(calls[0].p.messages[0].content).toHaveLength(1)
    expect(calls[0].p.messages[0].content[0].type).toBe('document')
    expect(calls[0].p.messages[0].content[0].source.media_type).toBe('application/pdf')
  })
  it('imagem sem legenda não manda bloco de texto vazio', async () => {
    const { client, calls } = fakeClient([toolUse])
    await criarLeitor(client, 'm')({ media: { bytes: new Uint8Array([1]), mimetype: 'image/png' }, texto: '  ', hoje: '2026-12-09' })
    expect(calls[0].p.messages[0].content).toHaveLength(1)
  })
  it('sem mídia e sem texto lança', async () => {
    const { client, calls } = fakeClient([toolUse])
    await expect(criarLeitor(client, 'm')({ texto: '', hoje: '2026-12-09' })).rejects.toThrow()
    expect(calls).toHaveLength(0)
  })
  it('só texto sem mídia', async () => {
    const { client, calls } = fakeClient([toolUse])
    await criarLeitor(client, 'm')({ texto: 'pix 10,00 gelo', hoje: '2026-12-09' })
    expect(calls[0].p.messages[0].content).toEqual([{ type: 'text', text: 'pix 10,00 gelo' }])
  })
  it('arquivo grande é codificado sem estourar a pilha', async () => {
    const { client, calls } = fakeClient([toolUse])
    const bytes = new Uint8Array(1_000_000).fill(65)
    await criarLeitor(client, 'm')({ media: { bytes, mimetype: 'image/png' }, texto: '', hoje: '2026-12-09' })
    expect(Buffer.from(calls[0].p.messages[0].content[0].source.data, 'base64').equals(Buffer.from(bytes))).toBe(true)
  })
  it('sem tool_use lança', async () => {
    const { client } = fakeClient([{ type: 'text', text: 'oi' }])
    await expect(criarLeitor(client, 'm')({ texto: 'x', hoje: '2026-12-09' })).rejects.toThrow()
  })
})
