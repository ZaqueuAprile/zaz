// Ferramentas de reserva da IA. A IA nunca grava direto: cada ferramenta chama a ReservationPort,
// que chama as funções do banco (elas aplicam lotação, janelas, bloqueios e limites).
import type Anthropic from '@anthropic-ai/sdk'
import type { Reservation } from './types.ts'

/** Só dígitos; 10–11 dígitos (DDD + número) ganham o 55 do Brasil. */
export function normalizePhone(raw: string): string {
  const digits = raw.split('@')[0].replace(/\D/g, '')
  return digits.length === 10 || digits.length === 11 ? `55${digits}` : digits
}

/** Falha de regra vinda do banco (SQLSTATE RSV01): fora_da_janela, bloqueado, antecedencia, grupo_grande, lotado. */
export class ReservationError extends Error {
  constructor(readonly reason: string) {
    super(`reserva recusada: ${reason}`)
    this.name = 'ReservationError'
  }
}

export interface ReservationPort {
  check(rid: string, startsAt: Date, party: number): Promise<{ ok: boolean; reason?: string }>
  book(rid: string, input: { startsAt: Date; party: number; name: string; phone: string; notes?: string; conversationId: string }): Promise<string>
  /** Só source='bot', ativas, futuras, deste telefone normalizado. */
  mine(rid: string, phone: string): Promise<Reservation[]>
  change(id: string, startsAt: Date, party: number): Promise<void>
  cancel(id: string): Promise<void>
  alternatives(rid: string, startsAt: Date, party: number): Promise<Date[]>
}

export interface ToolContext { rid: string; tz: string; phone: string; conversationId: string }

// ---------------------------------------------------------------------------------------------
// Hora local do restaurante, sem dependências: o deslocamento do fuso sai do Intl.

function localParts(date: Date, timeZone: string) {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', {
    timeZone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23', weekday: 'short',
  }).formatToParts(date).map((x) => [x.type, x.value]))
  return {
    y: +p.year, mo: +p.month, d: +p.day, h: +p.hour, mi: +p.minute,
    wd: ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].indexOf(p.weekday),
  }
}

const offsetMs = (date: Date, tz: string) => {
  const p = localParts(date, tz)
  return Date.UTC(p.y, p.mo - 1, p.d, p.h, p.mi) - Math.floor(date.getTime() / 60_000) * 60_000
}

/** "2026-12-11T20:00" no fuso do restaurante → instante. Null se o texto ou a hora local não existir. */
export function localToInstant(local: string, tz: string): Date | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/.exec(local)
  if (!m) return null
  const [y, mo, d, h, mi] = m.slice(1).map(Number)
  const wall = Date.UTC(y, mo - 1, d, h, mi)
  let t = wall - offsetMs(new Date(wall), tz)
  t = wall - offsetMs(new Date(t), tz)
  const back = localParts(new Date(t), tz)
  if (back.y !== y || back.mo !== mo || back.d !== d || back.h !== h || back.mi !== mi) return null
  return new Date(t)
}

const WEEKDAYS = ['domingo', 'segunda-feira', 'terça-feira', 'quarta-feira', 'quinta-feira', 'sexta-feira', 'sábado']
const pad = (n: number) => String(n).padStart(2, '0')

/** "sexta-feira, 11/12/2026 às 20:00" */
export function formatLocal(date: Date, tz: string): string {
  const p = localParts(date, tz)
  return `${WEEKDAYS[p.wd]}, ${pad(p.d)}/${pad(p.mo)}/${p.y} às ${pad(p.h)}:${pad(p.mi)}`
}

const hhmm = (date: Date, tz: string) => {
  const p = localParts(date, tz)
  return `${pad(p.h)}:${pad(p.mi)}`
}

// ---------------------------------------------------------------------------------------------
// Definições para a IA (strict: o esquema é garantido; ainda assim validamos de novo).

const DATA_HORA = {
  type: 'string',
  description: 'Dia e hora local do restaurante no formato YYYY-MM-DDTHH:mm (ex.: 2026-12-11T20:00). Use a linha [agora: ...] para resolver "hoje", "amanhã", "sexta".',
} as const
const PESSOAS = { type: 'integer', description: 'Número de pessoas, contando o cliente.' } as const
const ID = { type: 'string', description: 'id da reserva, exatamente como veio de minhas_reservas nesta conversa.' } as const

export const RESERVATION_TOOLS: Anthropic.Tool[] = [
  {
    name: 'consultar_disponibilidade',
    description: 'Verifica se cabe uma reserva no dia e horário para o número de pessoas, sem gravar nada. Se não couber, sugere até 3 horários livres no mesmo dia.',
    strict: true,
    input_schema: { type: 'object', properties: { data_hora: DATA_HORA, pessoas: PESSOAS }, required: ['data_hora', 'pessoas'], additionalProperties: false },
  },
  {
    name: 'criar_reserva',
    description: 'Cria a reserva quando o cliente já informou nome, número de pessoas, dia e horário. Confirma na hora se couber; se não, devolve horários livres para oferecer. O telefone é o desta conversa.',
    strict: true,
    input_schema: {
      type: 'object',
      properties: {
        data_hora: DATA_HORA,
        pessoas: PESSOAS,
        nome: { type: 'string', description: 'Nome para a reserva, como o cliente informou.' },
        observacao: { type: 'string', description: 'Observação opcional (aniversário, cadeirinha, área externa). Texto vazio se não houver.' },
      },
      required: ['data_hora', 'pessoas', 'nome', 'observacao'],
      additionalProperties: false,
    },
  },
  {
    name: 'minhas_reservas',
    description: 'Lista as reservas futuras que este cliente fez pelo WhatsApp com este telefone, com os ids. Reservas feitas pela equipe não aparecem.',
    strict: true,
    input_schema: { type: 'object', properties: {}, required: [], additionalProperties: false },
  },
  {
    name: 'alterar_reserva',
    description: 'Muda dia, horário ou número de pessoas de uma reserva do cliente. Só aceita ids que vieram de minhas_reservas nesta conversa.',
    strict: true,
    input_schema: { type: 'object', properties: { id: ID, data_hora: DATA_HORA, pessoas: PESSOAS }, required: ['id', 'data_hora', 'pessoas'], additionalProperties: false },
  },
  {
    name: 'cancelar_reserva',
    description: 'Cancela uma reserva do cliente. Só aceita ids que vieram de minhas_reservas nesta conversa. Confirme com o cliente antes.',
    strict: true,
    input_schema: { type: 'object', properties: { id: ID }, required: ['id'], additionalProperties: false },
  },
]

// ---------------------------------------------------------------------------------------------
// Execução: devolve sempre um texto curto para a IA; regra recusada vira explicação.

type Input = Record<string, unknown>
const isObj = (v: unknown): v is Input => typeof v === 'object' && v !== null && !Array.isArray(v)
const invalid = (what: string) => `Entrada inválida: ${what}. Corrija e chame de novo.`
const people = (n: number) => (n === 1 ? '1 pessoa' : `${n} pessoas`)

function when(input: Input, tz: string): Date | string {
  if (typeof input.data_hora !== 'string') return invalid('data_hora ausente')
  return localToInstant(input.data_hora, tz) ?? invalid('data_hora precisa ser uma data e hora reais no formato YYYY-MM-DDTHH:mm')
}
function party(input: Input): number | string {
  const n = input.pessoas
  return typeof n === 'number' && Number.isInteger(n) && n >= 1 && n <= 500 ? n : invalid('pessoas precisa ser um inteiro maior que zero')
}

const GROUP = 'Grupo acima do limite de reservas pelo WhatsApp. Não reserve: diga ao cliente, com gentileza, que vai chamar a equipe para cuidar dessa reserva, e responda com handoff true e reason "reserva para grupo grande".' // = GROUP_HANDOFF_REASON
const EXPLAIN: Record<string, string> = {
  fora_da_janela: 'Esse horário está fora dos horários que aceitam reserva nesse dia. Peça outro horário ao cliente, dentro do horário de reservas.',
  antecedencia: 'Esse horário está fora do prazo de reservas pelo WhatsApp (muito em cima da hora, já passou ou longe demais). Peça outro dia ou horário ao cliente.',
}

async function refusal(port: ReservationPort, ctx: ToolContext, reason: string | undefined, at: Date, n: number): Promise<string> {
  if (reason === 'grupo_grande') return GROUP
  if (reason === 'lotado' || reason === 'bloqueado') {
    const why = reason === 'lotado' ? 'Não há lugar' : 'Esse horário está fechado para reservas'
    const free = (await port.alternatives(ctx.rid, at, n)).slice(0, 3)
    return free.length
      ? `${why} para ${people(n)} em ${formatLocal(at, ctx.tz)}. Horários livres no mesmo dia: ${free.map((d) => hhmm(d, ctx.tz)).join(', ')}. Ofereça esses horários ao cliente.`
      : `${why} para ${people(n)} em ${formatLocal(at, ctx.tz)} e não há nenhum horário livre nesse dia. Sugira outro dia ao cliente.`
  }
  return EXPLAIN[reason ?? ''] ?? 'Não foi possível fazer essa reserva. Diga ao cliente que vai chamar a equipe e responda com handoff true.'
}

/** Ids só valem se forem do cliente: reservas do bot, confirmadas, futuras, deste telefone. */
async function own(port: ReservationPort, ctx: ToolContext, id: unknown): Promise<Reservation | string> {
  if (typeof id !== 'string' || !id.trim()) return invalid('id ausente')
  // Só confirmada: depois que o cliente chegou, mudança é com a equipe.
  const found = (await port.mine(ctx.rid, normalizePhone(ctx.phone))).find((r) => r.id === id && r.status === 'confirmada')
  return found ?? 'Essa reserva não está entre as reservas deste cliente feitas pelo WhatsApp, então não pode ser mudada por aqui. Chame minhas_reservas para ver os ids certos; se for uma reserva feita com a equipe, diga ao cliente que vai chamar a equipe e responda com handoff true.'
}

const line = (r: Reservation, tz: string) =>
  `- id ${r.id}: ${formatLocal(r.startsAt, tz)}, ${people(r.party)}, em nome de ${r.name}${r.notes ? ` (${r.notes})` : ''}`

export const GROUP_HANDOFF_REASON = 'reserva para grupo grande'

/** Texto para a IA e, quando a conversa precisa ir para a equipe de qualquer jeito, o motivo. */
export interface ToolOutcome { text: string; handoff?: string }

/** Como runTool, mas diz ao laço quando a passagem para a equipe é obrigatória (grupo grande). */
export async function toolOutcome(port: ReservationPort, ctx: ToolContext, name: string, input: unknown): Promise<ToolOutcome> {
  const text = await runTool(port, ctx, name, input)
  return text === GROUP ? { text, handoff: GROUP_HANDOFF_REASON } : { text }
}

export async function runTool(port: ReservationPort, ctx: ToolContext, name: string, input: unknown): Promise<string> {
  if (!isObj(input)) return invalid('esperava um objeto')
  try {
    switch (name) {
      case 'consultar_disponibilidade': {
        const at = when(input, ctx.tz); if (typeof at === 'string') return at
        const n = party(input); if (typeof n === 'string') return n
        const c = await port.check(ctx.rid, at, n)
        return c.ok ? `Cabe: ${people(n)} em ${formatLocal(at, ctx.tz)}. Nada foi gravado ainda.` : await refusal(port, ctx, c.reason, at, n)
      }
      case 'criar_reserva': {
        const at = when(input, ctx.tz); if (typeof at === 'string') return at
        const n = party(input); if (typeof n === 'string') return n
        const nome = typeof input.nome === 'string' ? input.nome.trim() : ''
        if (!nome) return invalid('nome vazio; pergunte o nome ao cliente')
        const notes = typeof input.observacao === 'string' ? input.observacao.trim() : ''
        const c = await port.check(ctx.rid, at, n)
        if (!c.ok) return await refusal(port, ctx, c.reason, at, n)
        const phone = normalizePhone(ctx.phone)
        const same = (await port.mine(ctx.rid, phone)).find((r) => r.startsAt.getTime() === at.getTime())
        if (same) return `Já existe uma reserva deste cliente em ${formatLocal(at, ctx.tz)} (${people(same.party)}, em nome de ${same.name}). Nada foi gravado de novo; se ele quiser mudar algo, use alterar_reserva.`
        await port.book(ctx.rid, { startsAt: at, party: n, name: nome, phone, notes, conversationId: ctx.conversationId })
        return `Reserva confirmada: ${formatLocal(at, ctx.tz)}, ${people(n)}, em nome de ${nome}${notes ? `, observação: ${notes}` : ''}. Mande esse resumo ao cliente.`
      }
      case 'minhas_reservas': {
        const list = await port.mine(ctx.rid, normalizePhone(ctx.phone))
        return list.length
          ? `Reservas deste cliente pelo WhatsApp:\n${list.map((r) => line(r, ctx.tz)).join('\n')}`
          : 'Nenhuma reserva futura feita pelo WhatsApp com este telefone. Reservas feitas com a equipe não aparecem aqui: se o cliente falar de uma, diga que vai chamar a equipe e responda com handoff true.'
      }
      case 'alterar_reserva': {
        const at = when(input, ctx.tz); if (typeof at === 'string') return at
        const n = party(input); if (typeof n === 'string') return n
        const r = await own(port, ctx, input.id); if (typeof r === 'string') return r
        await port.change(r.id, at, n)
        return `Reserva alterada: agora ${formatLocal(at, ctx.tz)}, ${people(n)}, em nome de ${r.name}. Mande esse resumo ao cliente.`
      }
      case 'cancelar_reserva': {
        const r = await own(port, ctx, input.id); if (typeof r === 'string') return r
        await port.cancel(r.id)
        return `Reserva cancelada: ${formatLocal(r.startsAt, ctx.tz)}, ${people(r.party)}, em nome de ${r.name}.`
      }
      default:
        return `Ferramenta desconhecida: ${name}.`
    }
  } catch (e) {
    // Regra recusada na hora de gravar (por exemplo, outra reserva ocupou o lugar): trata como na checagem.
    if (e instanceof ReservationError && (name === 'criar_reserva' || name === 'alterar_reserva')) {
      const at = when(input, ctx.tz) as Date
      return await refusal(port, ctx, e.reason, at, party(input) as number)
    }
    throw e
  }
}
