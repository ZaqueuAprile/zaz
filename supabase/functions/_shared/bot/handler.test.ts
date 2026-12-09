import { beforeEach, describe, expect, it } from 'vitest'
import exemplo from '../../../../bot/restaurantes/exemplo.json'
import fixture from './fixtures/uazapi-message.json'
import type Anthropic from '@anthropic-ai/sdk'
import { askBrain, type BrainReply } from './brain.ts'
import { handleWebhook, type Deps } from './handler.ts'
import { validateKnowledge } from './knowledge.ts'
import { FIXED } from './rules.ts'
import { FakeStore } from './store.ts'
import { RESERVATION_TOOLS, toolOutcome, type ReservationPort } from './tools.ts'
import type { Restaurant } from './types.ts'

const r: Restaurant = {
  id: 'r1', name: 'Restaurante Exemplo', instance: 'rest-centro', instanceToken: 'tok-centro', teamPhone: '5573911112222',
  defaultLang: 'pt', handoffHours: 12, active: true, timezone: 'America/Bahia',
}
const CLIENT = '5573999990000'

let n = 0
function body(over: Record<string, unknown> = {}, base: Record<string, any> = fixture.text) {
  n++
  return { ...base, message: { ...base.message, messageid: `id-${n}`, ...over } }
}

let store: FakeStore
let sent: { to: string; text: string }[]
let brainCalls: number
let brainImpl: () => Promise<BrainReply>
let now: Date
let marked: string[][]
let markReadImpl: () => Promise<void>

const ok = (reply: string, handoff = false, reason = ''): BrainReply =>
  ({ reply, handoff, reason, lang: 'pt', usage: { input: 10, output: 5, cacheRead: 0 } })

function deps(): Deps {
  return {
    store,
    uazapi: () => ({
      sendText: async (to, text) => { sent.push({ to, text }) },
      sendTyping: async () => {},
      markRead: async (ids) => { marked.push(ids); await markReadImpl() },
      instanceStatus: async () => 'connected',
      connect: async () => ({ status: 'connected' }),
      downloadMedia: async () => { throw new Error('não usado') },
      react: async () => {},
    }),
    brain: async () => { brainCalls++; return brainImpl() },
    now: () => now,
    sleep: async () => {},
    log: () => {},
  }
}

beforeEach(() => {
  store = new FakeStore()
  store.seed({ ...r }, validateKnowledge(exemplo))
  sent = []
  marked = []
  markReadImpl = async () => {}
  brainCalls = 0
  brainImpl = async () => ok('Abrimos às 18h, até as 23h.')
  now = new Date('2026-11-20T21:00:00Z')
})

describe('handleWebhook', () => {
  it('marca a mensagem como lida e segue se isso falhar', async () => {
    const b = body()
    await handleWebhook(deps(), b)
    expect(marked).toEqual([[b.message.messageid]])
    markReadImpl = async () => { throw new Error('uazapi fora') }
    const res = await handleWebhook(deps(), body())
    expect(res.outcome).toBe('replied')
    expect(sent).toHaveLength(2)
  })

  it('registra a passagem pedida pelo cliente', async () => {
    const res = await handleWebhook(deps(), body({ text: 'quero falar com um atendente' }))
    expect(res.outcome).toBe('handoff')
    expect(store.handoffs).toEqual([
      { restaurantId: 'r1', convId: 'c1', reason: 'cliente pediu para falar com uma pessoa', lastText: 'quero falar com um atendente' },
    ])
  })

  it('registra a passagem pedida pela IA, uma vez só', async () => {
    brainImpl = async () => ok('Vou chamar a equipe.', true, 'reclamação')
    await handleWebhook(deps(), body())
    expect(store.handoffs.map((h) => h.reason)).toEqual(['reclamação'])
  })

  it('falha ao registrar a passagem não impede o alerta nem a resposta', async () => {
    store.saveHandoff = async () => { throw new Error('banco fora') }
    const res = await handleWebhook(deps(), body({ text: 'quero falar com um atendente' }))
    expect(res.outcome).toBe('handoff')
    expect(sent.some((s) => s.to === r.teamPhone)).toBe(true)
  })

  it('responde o cliente e guarda a resposta', async () => {
    const res = await handleWebhook(deps(), body())
    expect(res).toEqual({ status: 200, outcome: 'replied' })
    expect(sent).toEqual([{ to: CLIENT, text: 'Abrimos às 18h, até as 23h.' }])
    expect(store.messages.map((m) => m.direction)).toEqual(['client', 'bot'])
  })

  it('não responde duas vezes a mesma mensagem', async () => {
    const b = body()
    await handleWebhook(deps(), b)
    const res = await handleWebhook(deps(), b)
    expect(res.outcome).toBe('duplicate')
    expect(sent).toHaveLength(1)
  })

  it('ignora o eco da própria mensagem do bot sem pausar', async () => {
    const res = await handleWebhook(deps(), body({ fromMe: true, wasSentByApi: true }))
    expect(res.outcome).toBe('ignored')
    expect(store.conversations.every((c) => c.pausedUntil === null)).toBe(true)
    expect(await handleWebhook(deps(), body())).toMatchObject({ outcome: 'replied' })
  })

  it('para de responder quando a equipe responde pelo celular', async () => {
    expect((await handleWebhook(deps(), body({ fromMe: true, wasSentByApi: false }))).outcome).toBe('team')
    expect((await handleWebhook(deps(), body())).outcome).toBe('paused')
    expect(sent).toHaveLength(0)
    expect(store.messages.map((m) => m.direction)).toEqual(['team', 'client'])
  })

  it('volta a responder quando a pausa vence', async () => {
    await handleWebhook(deps(), body({ fromMe: true, wasSentByApi: false }))
    now = new Date(now.getTime() + 13 * 3_600_000)
    expect((await handleWebhook(deps(), body())).outcome).toBe('replied')
  })

  it('pede texto quando chega áudio, sem chamar a IA', async () => {
    const res = await handleWebhook(deps(), body({}, fixture.audio))
    expect(res.outcome).toBe('media')
    expect(sent).toEqual([{ to: CLIENT, text: FIXED.media.pt }])
    expect(brainCalls).toBe(0)
  })

  it('passa para a equipe quando o cliente pede atendente', async () => {
    const res = await handleWebhook(deps(), body({ text: 'quero falar com um atendente' }))
    expect(res.outcome).toBe('handoff')
    expect(brainCalls).toBe(0)
    expect(sent.find((s) => s.to === CLIENT)).toBeTruthy()
    expect(sent.find((s) => s.to === r.teamPhone)?.text).toContain('[Aprile] Conversa com 5573999990000')
    expect(store.conversations[0].pausedUntil).toEqual(new Date(now.getTime() + 12 * 3_600_000))
  })

  it('passa para a equipe quando a IA pede', async () => {
    brainImpl = async () => ok('Vou confirmar com a equipe.', true, 'prato fora do cardápio')
    const res = await handleWebhook(deps(), body({ text: 'tem lagosta?' }))
    expect(res.outcome).toBe('handoff')
    expect(sent).toHaveLength(2)
    expect(sent).toEqual(expect.arrayContaining([
      { to: CLIENT, text: 'Vou confirmar com a equipe.' },
      { to: r.teamPhone, text: expect.stringContaining('prato fora do cardápio') },
    ]))
    expect(store.conversations[0].pausedUntil).not.toBeNull()
  })

  it('avisa o cliente e a equipe quando a IA falha', async () => {
    brainImpl = async () => { throw new Error('timeout') }
    const res = await handleWebhook(deps(), body())
    expect(res).toEqual({ status: 200, outcome: 'failure' })
    expect(sent).toHaveLength(2)
    expect(sent).toEqual(expect.arrayContaining([
      { to: CLIENT, text: FIXED.failure.pt },
      { to: r.teamPhone, text: expect.stringContaining('[Aprile]') },
    ]))
    expect(store.conversations[0].pausedUntil).not.toBeNull()
  })

  it('ignora grupo e instância desconhecida', async () => {
    expect((await handleWebhook(deps(), body({ isGroup: true, chatid: '1203630@g.us' }))).outcome).toBe('ignored')
    expect((await handleWebhook(deps(), { ...body(), instanceName: 'outra' })).outcome).toBe('unknown_instance')
    expect(sent).toHaveLength(0)
  })

  it('ignora restaurante desativado', async () => {
    store.restaurants[0].restaurant.active = false
    expect((await handleWebhook(deps(), body())).outcome).toBe('unknown_instance')
    expect(sent).toHaveLength(0)
  })

  it('nunca lança, mesmo com corpo estranho', async () => {
    expect(await handleWebhook(deps(), 'lixo')).toEqual({ status: 200, outcome: 'ignored' })
  })
})

describe('correções da revisão', () => {
  it('se o envio ao cliente falhar, pausa e avisa a equipe', async () => {
    const d = deps()
    d.uazapi = () => ({
      sendText: async (to, text) => { if (to === CLIENT) throw new Error('uazapi 500'); sent.push({ to, text }) },
      sendTyping: async () => {},
      markRead: async () => {},
      instanceStatus: async () => 'connected',
      connect: async () => ({ status: 'connected' }),
      downloadMedia: async () => { throw new Error('não usado') },
      react: async () => {},
    })
    const res = await handleWebhook(d, body())
    expect(res).toEqual({ status: 200, outcome: 'failure' })
    expect(store.conversations[0].pausedUntil).not.toBeNull()
    expect(sent).toEqual([{ to: r.teamPhone, text: expect.stringContaining('[Aprile]') }])
  })

  it('a IA vê a própria resposta anterior e a mensagem nova uma vez só', async () => {
    let seen: { role: string; content: unknown }[] = []
    const d = deps()
    d.brain = async (_s, messages) => { seen = messages as typeof seen; return ok('resposta') }
    await handleWebhook(d, body({ text: 'primeira', messageTimestamp: now.getTime() }))
    await handleWebhook(d, body({ text: 'segunda', messageTimestamp: now.getTime() - 60_000 }))
    const all = seen.map((m) => String(m.content)).join('\n')
    expect(all.match(/segunda/g)).toHaveLength(1)
    expect(all).toContain('primeira')
    expect(seen.some((m) => m.role === 'assistant' && m.content === 'resposta')).toBe(true)
  })

  it('reação ou outro tipo sem texto não recebe resposta', async () => {
    const res = await handleWebhook(deps(), body({ messageType: 'ReactionMessage', text: '' }))
    expect(res.outcome).toBe('ignored')
    expect(sent).toHaveLength(0)
  })

  it('ignora mensagens do telefone da equipe', async () => {
    const res = await handleWebhook(deps(), body({ chatid: `${r.teamPhone}@s.whatsapp.net`, text: 'ok' }))
    expect(res.outcome).toBe('ignored')
    expect(sent).toHaveLength(0)
    expect(brainCalls).toBe(0)
  })

  it('eco do bot sem a marca da API não pausa a conversa', async () => {
    await handleWebhook(deps(), body())
    const res = await handleWebhook(deps(), body({ fromMe: true, wasSentByApi: false, text: 'Abrimos às 18h, até as 23h.' }))
    expect(res.outcome).toBe('ignored')
    expect(store.conversations[0].pausedUntil).toBeNull()
  })

  it('manda a hora local para a IA', async () => {
    let last = ''
    const d = deps()
    d.brain = async (_s, messages) => { last = String(messages.at(-1)!.content); return ok('sim') }
    await handleWebhook(d, body())
    expect(last).toContain('[agora: sexta-feira, 20/11/2026 18:00]')
  })
})

describe('reservas pelo WhatsApp', () => {
  type Resp = { stop: string; content: Record<string, unknown>[] }
  function model(responses: Resp[]) {
    const seen: any[] = []
    let i = 0
    const client = {
      messages: {
        create: async (params: Record<string, unknown>) => {
          seen.push(structuredClone(params))
          const r = responses[Math.min(i++, responses.length - 1)]
          return {
            id: `m${i}`, type: 'message', role: 'assistant', model: 'claude-haiku-5-5', stop_reason: r.stop, stop_sequence: null,
            content: r.content, usage: { input_tokens: 1, output_tokens: 1, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 },
          }
        },
      },
    }
    return { client: client as unknown as Anthropic, seen }
  }
  const port = (over: Partial<ReservationPort> = {}): ReservationPort => ({
    check: async () => ({ ok: true }), book: async () => 'res-1', mine: async () => [], change: async () => {},
    cancel: async () => {}, alternatives: async () => [], ...over,
  })
  function withModel(client: Anthropic, p: ReservationPort, ctxs: unknown[] = [], logs: string[] = []): Deps {
    const d = deps()
    d.log = (event) => { logs.push(event) }
    d.brain = (system, messages, ctx) => {
      ctxs.push(ctx)
      return askBrain(client, {
        model: 'claude-haiku-5-5', system, messages, tools: RESERVATION_TOOLS,
        runTool: (name, input) => toolOutcome(p, ctx, name, input), log: d.log,
      })
    }
    return d
  }
  const ignoring = (tool: Record<string, unknown>) => model([
    { stop: 'tool_use', content: [{ type: 'tool_use', id: 'tu_1', ...tool }] },
    { stop: 'end_turn', content: [{ type: 'text', text: '{"reply":"Tudo certo!","handoff":false,"reason":"","lang":"pt"}' }] },
  ])

  it('grupo de 9 passa para a equipe mesmo se a IA ignorar a instrução', async () => {
    const { client } = ignoring({ name: 'criar_reserva', input: { data_hora: '2026-11-21T20:00', pessoas: 9, nome: 'Ana', observacao: '' } })
    const p = port({ check: async () => ({ ok: false, reason: 'grupo_grande' }) })
    const res = await handleWebhook(withModel(client, p), body({ text: 'mesa pra 9' }))
    expect(res.outcome).toBe('handoff')
    expect(store.handoffs.map((h) => h.reason)).toEqual(['reserva para grupo grande'])
    expect(sent).toEqual(expect.arrayContaining([{ to: CLIENT, text: FIXED.bigGroup.pt }]))
    expect(sent.some((m) => m.text === 'Tudo certo!')).toBe(false)
  })

  it('erro do banco numa ferramenta passa para a equipe e vai para o log do handler', async () => {
    const { client } = ignoring({ name: 'minhas_reservas', input: {} })
    const p = port({ mine: async () => { throw new Error('banco fora') } })
    const logs: string[] = []
    const res = await handleWebhook(withModel(client, p, [], logs), body({ text: 'minhas reservas?' }))
    expect(res.outcome).toBe('handoff')
    expect(store.handoffs.map((h) => h.reason)).toEqual(['falha ao consultar as reservas'])
    expect(logs).toContain('falha_ferramenta')
    expect(sent).toEqual(expect.arrayContaining([{ to: CLIENT, text: FIXED.failure.pt }]))
    expect(sent.some((m) => m.text === 'Tudo certo!')).toBe(false)
  })

  it('grupo de 9 → passa para a equipe com o motivo "reserva para grupo grande"', async () => {
    const checks: number[] = []
    const p = port({ check: async (_rid, _at, party) => { checks.push(party); return { ok: false, reason: 'grupo_grande' } } })
    const { client, seen } = model([
      {
        stop: 'tool_use',
        content: [{ type: 'tool_use', id: 'tu_1', name: 'criar_reserva', input: { data_hora: '2026-11-21T20:00', pessoas: 9, nome: 'Ana', observacao: '' } }],
      },
      {
        stop: 'end_turn',
        content: [{ type: 'text', text: '{"reply":"Para grupos grandes, vou chamar a equipe.","handoff":true,"reason":"reserva para grupo grande","lang":"pt"}' }],
      },
    ])
    const ctxs: unknown[] = []
    const res = await handleWebhook(withModel(client, p, ctxs), body({ text: 'mesa pra 9 amanhã 20h, nome Ana' }))
    expect(res.outcome).toBe('handoff')
    expect(ctxs).toEqual([{ rid: 'r1', tz: 'America/Bahia', phone: CLIENT, conversationId: 'c1' }])
    expect(checks).toEqual([9])
    expect(JSON.stringify(seen[1].messages.at(-1))).toContain('reserva para grupo grande')
    expect(store.handoffs.map((h) => h.reason)).toEqual(['reserva para grupo grande'])
    expect(sent).toEqual(expect.arrayContaining([
      { to: CLIENT, text: FIXED.bigGroup.pt },
      { to: r.teamPhone, text: expect.stringContaining('reserva para grupo grande') },
    ]))
  })

  it('laço de ferramentas sem fim → texto fixo de falha e passagem para a equipe', async () => {
    const { client, seen } = model([{ stop: 'tool_use', content: [{ type: 'tool_use', id: 'x', name: 'minhas_reservas', input: {} }] }])
    const res = await handleWebhook(withModel(client, port()), body({ text: 'quais minhas reservas?' }))
    expect(res.outcome).toBe('failure')
    expect(seen).toHaveLength(6)
    expect(sent).toEqual(expect.arrayContaining([
      { to: CLIENT, text: FIXED.failure.pt },
      { to: r.teamPhone, text: expect.stringContaining('[Aprile]') },
    ]))
    expect(store.handoffs.map((h) => h.reason)).toEqual(['falha no atendimento automático'])
  })
})
