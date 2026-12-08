import type Anthropic from '@anthropic-ai/sdk'
import { FIXED } from './rules.ts'
import type { Lang } from './types.ts'

export interface BrainReply {
  reply: string
  handoff: boolean
  reason: string
  lang: Lang
  usage: { input: number; output: number; cacheRead: number }
}

const SCHEMA = {
  type: 'object',
  properties: {
    reply: { type: 'string', description: 'Mensagem para o cliente, no idioma dele.' },
    handoff: { type: 'boolean', description: 'true quando a conversa deve passar para a equipe.' },
    reason: { type: 'string', description: 'Motivo do handoff em poucas palavras; vazio quando handoff é false.' },
    lang: { type: 'string', enum: ['pt', 'es', 'en'] },
  },
  required: ['reply', 'handoff', 'reason', 'lang'],
  additionalProperties: false,
} as const

// A Edge Function morre perto de 150 s; sem isto o SDK espera até 10 min com 2 novas tentativas.
export const ANTHROPIC_OPTIONS = { timeout: 20_000, maxRetries: 1 }

// Voltas de IA por mensagem do cliente (cada volta é uma chamada); acima disto é falha → equipe.
export const MAX_TURNS = 6

// Prazo total do laço: a Edge Function morre perto de 150 s e ainda precisa responder e avisar a equipe.
export const DEADLINE_MS = 90_000

export const TOOL_FAILURE_REASON = 'falha ao consultar as reservas'

// Passagem forçada: texto fixo no lugar do da IA, para o cliente nunca ver uma confirmação falsa.
const FORCED_REPLY: Record<string, Record<Lang, string>> = { 'reserva para grupo grande': FIXED.bigGroup }

const TOOL_FAILURE = 'Erro ao executar a ferramenta. Não confirme nada ao cliente: diga que a equipe vai confirmar e responda com handoff true.'

/**
 * Laço de tool use: cada resposta com stop_reason tool_use executa as ferramentas pedidas e devolve
 * todos os tool_result numa única mensagem; a resposta final (end_turn) vem no formato JSON.
 */
export async function askBrain(
  client: Anthropic,
  opts: {
    model: string
    system: string
    messages: Anthropic.MessageParam[]
    tools?: Anthropic.Tool[]
    /** Texto para a IA; com handoff, a resposta final passa para a equipe com esse motivo, diga a IA o que disser. */
    runTool?: (name: string, input: unknown) => Promise<string | { text: string; handoff?: string }>
    log?: (event: string, data: Record<string, unknown>) => void
    /** Relógio em ms (para testes); padrão Date.now. */
    now?: () => number
  },
): Promise<BrainReply> {
  const now = opts.now ?? Date.now
  const deadline = now() + DEADLINE_MS
  const messages: Anthropic.MessageParam[] = [...opts.messages]
  const usage = { input: 0, output: 0, cacheRead: 0 }
  let forced: string | null = null // primeiro motivo obrigatório de passagem visto no laço
  for (let turn = 1; turn <= MAX_TURNS; turn++) {
    const remaining = deadline - now()
    if (remaining <= 0) throw new Error(`IA passou do prazo de ${DEADLINE_MS / 1000} s`)
    const response = await client.messages.create({
      model: opts.model,
      max_tokens: 4096, // o raciocínio adaptativo do modelo também conta aqui
      system: [{ type: 'text', text: opts.system, cache_control: { type: 'ephemeral' } }],
      messages,
      ...(opts.tools?.length ? { tools: opts.tools } : {}),
      output_config: { effort: 'low', format: { type: 'json_schema', schema: SCHEMA } },
    }, { timeout: Math.min(ANTHROPIC_OPTIONS.timeout, remaining) })
    usage.input += response.usage.input_tokens
    usage.output += response.usage.output_tokens
    usage.cacheRead += response.usage.cache_read_input_tokens ?? 0

    if (response.stop_reason === 'tool_use') {
      if (!opts.runTool) throw new Error('IA pediu ferramenta sem executor')
      messages.push({ role: 'assistant', content: response.content })
      const results: Anthropic.ToolResultBlockParam[] = []
      for (const block of response.content) {
        if (block.type !== 'tool_use') continue
        try {
          const out = await opts.runTool(block.name, block.input)
          const { text, handoff } = typeof out === 'string' ? { text: out, handoff: undefined } : out
          if (handoff) forced ??= handoff
          results.push({ type: 'tool_result', tool_use_id: block.id, content: text })
        } catch (e) {
          opts.log?.('falha_ferramenta', { tool: block.name, error: String(e) })
          forced ??= TOOL_FAILURE_REASON
          results.push({ type: 'tool_result', tool_use_id: block.id, content: TOOL_FAILURE, is_error: true })
        }
      }
      messages.push({ role: 'user', content: results })
      continue
    }
    if (response.stop_reason !== 'end_turn') throw new Error(`IA parou com ${response.stop_reason}`)
    const reply = finalReply(response, usage)
    if (!forced) return reply
    return { ...reply, reply: (FORCED_REPLY[forced] ?? FIXED.failure)[reply.lang], handoff: true, reason: forced }
  }
  throw new Error(`IA passou de ${MAX_TURNS} voltas de ferramentas`)
}

function finalReply(response: Anthropic.Message, usage: BrainReply['usage']): BrainReply {
  const text = response.content.filter((b): b is Anthropic.TextBlock => b.type === 'text').at(-1)?.text ?? ''
  const data = JSON.parse(text) as Omit<BrainReply, 'usage'>
  if (typeof data.reply !== 'string' || !data.reply.trim()) throw new Error('IA devolveu resposta vazia')
  if (!['pt', 'es', 'en'].includes(data.lang)) throw new Error(`IA devolveu idioma inválido: ${data.lang}`)
  return {
    reply: data.reply.trim(),
    handoff: data.handoff === true,
    reason: typeof data.reason === 'string' ? data.reason : '',
    lang: data.lang,
    usage,
  }
}
