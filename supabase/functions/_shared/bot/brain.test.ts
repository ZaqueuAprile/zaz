import type Anthropic from '@anthropic-ai/sdk'
import { describe, expect, it } from 'vitest'
import { askBrain } from './brain.ts'
import { FIXED } from './rules.ts'

function fakeClient(reply: { text?: string; stop?: string }) {
  const calls: Record<string, unknown>[] = []
  const client = {
    messages: {
      create: async (params: Record<string, unknown>) => {
        calls.push(params)
        return {
          id: 'msg_1', type: 'message', role: 'assistant', model: params.model,
          stop_reason: reply.stop ?? 'end_turn', stop_sequence: null,
          content: [{ type: 'text', text: reply.text ?? '' }],
          usage: { input_tokens: 120, output_tokens: 40, cache_read_input_tokens: 3000, cache_creation_input_tokens: 0 },
        }
      },
    },
  }
  return { client: client as unknown as Anthropic, calls }
}

const opts = { model: 'claude-haiku-5-5', system: 'SISTEMA', messages: [{ role: 'user' as const, content: 'abre hoje?' }] }

describe('askBrain', () => {
  it('monta a chamada com modelo, esforço baixo, cache e formato JSON', async () => {
    const { client, calls } = fakeClient({ text: '{"reply":"Abrimos às 18h","handoff":false,"reason":"","lang":"pt"}' })
    await askBrain(client, opts)
    const p = calls[0] as any
    expect(p.model).toBe('claude-haiku-5-5')
    expect(p.max_tokens).toBe(4096)
    expect(p.output_config.effort).toBe('low')
    expect(p.system).toEqual([{ type: 'text', text: 'SISTEMA', cache_control: { type: 'ephemeral' } }])
    expect(p.output_config.format.type).toBe('json_schema')
    const schema = p.output_config.format.schema
    expect(schema.required.sort()).toEqual(['handoff', 'lang', 'reason', 'reply'])
    expect(schema.properties.lang.enum).toEqual(['pt', 'es', 'en'])
    expect(p.temperature).toBeUndefined()
    expect(p.thinking).toBeUndefined()
  })

  it('devolve a resposta e o uso de tokens', async () => {
    const { client } = fakeClient({ text: '{"reply":"Abrimos às 18h","handoff":false,"reason":"","lang":"pt"}' })
    expect(await askBrain(client, opts)).toEqual({
      reply: 'Abrimos às 18h', handoff: false, reason: '', lang: 'pt',
      usage: { input: 120, output: 40, cacheRead: 3000 },
    })
  })

  it('rejeita recusa', async () => {
    const { client } = fakeClient({ text: '', stop: 'refusal' })
    await expect(askBrain(client, opts)).rejects.toThrow()
  })

  it('rejeita resposta cortada', async () => {
    const { client } = fakeClient({ text: '{"reply":"Abri', stop: 'max_tokens' })
    await expect(askBrain(client, opts)).rejects.toThrow()
  })

  it('rejeita texto que não é JSON', async () => {
    const { client } = fakeClient({ text: 'Abrimos às 18h' })
    await expect(askBrain(client, opts)).rejects.toThrow()
  })

  it('rejeita resposta vazia', async () => {
    const { client } = fakeClient({ text: '{"reply":"","handoff":false,"reason":"","lang":"pt"}' })
    await expect(askBrain(client, opts)).rejects.toThrow()
  })
})

type Block = Record<string, unknown>
function scripted(responses: { stop: string; content: Block[] }[], onCall?: () => void) {
  const calls: any[] = []
  const reqOpts: any[] = []
  let i = 0
  const client = {
    messages: {
      create: async (params: Record<string, unknown>, options?: Record<string, unknown>) => {
        calls.push(structuredClone(params))
        reqOpts.push(options)
        onCall?.()
        const r = responses[Math.min(i++, responses.length - 1)]
        return {
          id: `msg_${i}`, type: 'message', role: 'assistant', model: params.model, stop_reason: r.stop, stop_sequence: null,
          content: r.content, usage: { input_tokens: 100, output_tokens: 10, cache_read_input_tokens: 50, cache_creation_input_tokens: 0 },
        }
      },
    },
  }
  return { client: client as unknown as Anthropic, calls, reqOpts }
}

const FINAL = '{"reply":"Reserva feita para sexta às 20h!","handoff":false,"reason":"","lang":"pt"}'
const toolUse = (id: string, name: string, input: unknown): Block => ({ type: 'tool_use', id, name, input })
const TOOLS = [{ name: 'criar_reserva', description: 'x', strict: true, input_schema: { type: 'object' as const, properties: {}, required: [], additionalProperties: false } }]

describe('askBrain com ferramentas', () => {
  it('executa a ferramenta, devolve o tool_result e termina com o JSON final', async () => {
    const input = { data_hora: '2026-12-11T20:00', pessoas: 4, nome: 'Ana', observacao: '' }
    const { client, calls } = scripted([
      { stop: 'tool_use', content: [{ type: 'text', text: 'Vou reservar.' }, toolUse('tu_1', 'criar_reserva', input)] },
      { stop: 'end_turn', content: [{ type: 'text', text: FINAL }] },
    ])
    const ran: { name: string; input: unknown }[] = []
    const out = await askBrain(client, {
      ...opts, tools: TOOLS,
      runTool: async (name, inp) => { ran.push({ name, input: inp }); return 'Reserva confirmada: sexta-feira, 11/12/2026 às 20:00.' },
    })
    expect(out).toEqual({
      reply: 'Reserva feita para sexta às 20h!', handoff: false, reason: '', lang: 'pt',
      usage: { input: 200, output: 20, cacheRead: 100 },
    })
    expect(ran).toEqual([{ name: 'criar_reserva', input }])
    expect(calls).toHaveLength(2)
    expect(calls[0].tools).toEqual(TOOLS)
    expect(calls[1].system).toEqual([{ type: 'text', text: 'SISTEMA', cache_control: { type: 'ephemeral' } }])
    expect(calls[1].output_config.format.type).toBe('json_schema')
    const sent = calls[1].messages
    expect(sent[0]).toEqual(opts.messages[0])
    expect(sent[1]).toEqual({ role: 'assistant', content: [{ type: 'text', text: 'Vou reservar.' }, toolUse('tu_1', 'criar_reserva', input)] })
    expect(sent[2]).toEqual({
      role: 'user',
      content: [{ type: 'tool_result', tool_use_id: 'tu_1', content: 'Reserva confirmada: sexta-feira, 11/12/2026 às 20:00.' }],
    })
    expect(opts.messages).toHaveLength(1)
    for (const c of calls) {
      expect(c.temperature).toBeUndefined()
      expect(c.thinking).toBeUndefined()
      expect(c.tool_choice).toBeUndefined()
    }
  })

  it('várias ferramentas na mesma volta voltam numa única mensagem', async () => {
    const { client, calls } = scripted([
      { stop: 'tool_use', content: [toolUse('a', 'minhas_reservas', {}), toolUse('b', 'consultar_disponibilidade', { x: 1 })] },
      { stop: 'end_turn', content: [{ type: 'text', text: FINAL }] },
    ])
    await askBrain(client, { ...opts, tools: TOOLS, runTool: async (name) => `ok ${name}` })
    expect(calls[1].messages[2].content).toEqual([
      { type: 'tool_result', tool_use_id: 'a', content: 'ok minhas_reservas' },
      { type: 'tool_result', tool_use_id: 'b', content: 'ok consultar_disponibilidade' },
    ])
  })

  it('erro inesperado da ferramenta volta como is_error e o laço segue', async () => {
    const { client, calls } = scripted([
      { stop: 'tool_use', content: [toolUse('a', 'criar_reserva', {})] },
      { stop: 'end_turn', content: [{ type: 'text', text: FINAL }] },
    ])
    await askBrain(client, { ...opts, tools: TOOLS, runTool: async () => { throw new Error('banco fora') } })
    expect(calls[1].messages[2].content[0]).toMatchObject({ type: 'tool_result', tool_use_id: 'a', is_error: true })
  })

  it('grupo grande força a passagem mesmo se a IA ignorar a instrução', async () => {
    const { client } = scripted([
      { stop: 'tool_use', content: [toolUse('a', 'criar_reserva', {})] },
      { stop: 'end_turn', content: [{ type: 'text', text: FINAL }] },
    ])
    const out = await askBrain(client, {
      ...opts, tools: TOOLS, runTool: async () => ({ text: 'Grupo acima do limite.', handoff: 'reserva para grupo grande' }),
    })
    expect(out).toMatchObject({ reply: FIXED.bigGroup.pt, handoff: true, reason: 'reserva para grupo grande' })
  })

  it('erro inesperado da ferramenta força a passagem e vai para o log', async () => {
    const { client } = scripted([
      { stop: 'tool_use', content: [toolUse('a', 'criar_reserva', {})] },
      { stop: 'end_turn', content: [{ type: 'text', text: FINAL }] },
    ])
    const logs: { event: string; data: Record<string, unknown> }[] = []
    const out = await askBrain(client, {
      ...opts, tools: TOOLS, runTool: async () => { throw new Error('banco fora') },
      log: (event, data) => logs.push({ event, data }),
    })
    expect(out).toMatchObject({ reply: FIXED.failure.pt, handoff: true, reason: 'falha ao consultar as reservas' })
    expect(logs).toEqual([{ event: 'falha_ferramenta', data: { tool: 'criar_reserva', error: 'Error: banco fora' } }])
  })

  it('sem nada forçado, mantém a decisão da IA', async () => {
    const { client } = scripted([
      { stop: 'tool_use', content: [toolUse('a', 'criar_reserva', {})] },
      { stop: 'end_turn', content: [{ type: 'text', text: FINAL }] },
    ])
    const out = await askBrain(client, { ...opts, tools: TOOLS, runTool: async () => ({ text: 'ok' }) })
    expect(out).toMatchObject({ handoff: false, reason: '' })
  })

  it('texto fixo da passagem forçada segue o idioma do cliente', async () => {
    const { client } = scripted([
      { stop: 'tool_use', content: [toolUse('a', 'criar_reserva', {})] },
      { stop: 'end_turn', content: [{ type: 'text', text: '{"reply":"¡Listo, reservado!","handoff":false,"reason":"","lang":"es"}' }] },
    ])
    const out = await askBrain(client, { ...opts, tools: TOOLS, runTool: async () => ({ text: 'x', handoff: 'reserva para grupo grande' }) })
    expect(out.reply).toBe(FIXED.bigGroup.es)
  })

  it('cada chamada tem timeout de no máximo 20 s e o laço para no prazo total de 90 s', async () => {
    let t = 1_000_000
    const { client, calls, reqOpts } = scripted([{ stop: 'tool_use', content: [toolUse('x', 'minhas_reservas', {})] }], () => { t += 35_000 })
    await expect(askBrain(client, { ...opts, tools: TOOLS, runTool: async () => 'nada', now: () => t })).rejects.toThrow(/prazo/)
    expect(calls).toHaveLength(3)
    expect(reqOpts.map((o) => o.timeout)).toEqual([20_000, 20_000, 20_000])
  })

  it('o timeout encolhe com o tempo que sobra', async () => {
    let t = 0
    const { client, reqOpts } = scripted([
      { stop: 'tool_use', content: [toolUse('x', 'minhas_reservas', {})] },
      { stop: 'end_turn', content: [{ type: 'text', text: FINAL }] },
    ], () => { t += 80_000 })
    await askBrain(client, { ...opts, tools: TOOLS, runTool: async () => 'nada', now: () => t })
    expect(reqOpts.map((o) => o.timeout)).toEqual([20_000, 10_000])
  })

  it('rejeita quando o laço passa de 6 voltas', async () => {
    const { client, calls } = scripted([{ stop: 'tool_use', content: [toolUse('x', 'minhas_reservas', {})] }])
    await expect(askBrain(client, { ...opts, tools: TOOLS, runTool: async () => 'nada' })).rejects.toThrow(/6/)
    expect(calls).toHaveLength(6)
  })

  it('rejeita pedido de ferramenta sem executor', async () => {
    const { client } = scripted([{ stop: 'tool_use', content: [toolUse('x', 'minhas_reservas', {})] }])
    await expect(askBrain(client, opts)).rejects.toThrow()
  })
})

describe('ANTHROPIC_OPTIONS', () => {
  it('limita o tempo da IA para caber na Edge Function', async () => {
    const { ANTHROPIC_OPTIONS } = await import('./brain.ts')
    expect(ANTHROPIC_OPTIONS).toEqual({ timeout: 20_000, maxRetries: 1 })
  })
})
