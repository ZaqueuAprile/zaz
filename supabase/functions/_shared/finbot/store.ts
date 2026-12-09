// Porta de acesso a dados do bot de comprovantes + implementação em memória para os testes.
import type { UazapiClient } from '../bot/uazapi.ts'
import type { ContaBot } from './conta.ts'
import type { Forma, Leitor } from './leitura.ts'

export type StatusMsg = 'recebida' | 'lancada' | 'ignorada' | 'erro'

export interface NovaMensagem {
  externalId: string
  groupJid: string
  restaurantId: string
  senderPhone: string
  senderName: string
  kind: 'imagem' | 'pdf' | 'texto'
  text: string
}

export interface NovoLancamento {
  restaurantId: string
  kind: 'entrada' | 'saida'
  amountCents: number
  description: string
  supplier: string | null
  accountId: string | null
  competenceOn: string
  dueOn: string | null
  paidOn: string | null
  paymentMethod: Forma | null
  receiptPath: string | null
  status: 'a_conferir'
  origin: 'bot'
}

export interface FinBotStore {
  group(jid: string): Promise<{ restaurantId: string | null; active: boolean; name: string; linkedAt: Date | null } | null>
  /** Cria o grupo sem restaurante; se já existe sem nome, só dá o nome (nunca mexe no restaurante). */
  registerGroup(jid: string, name: string): Promise<void>
  restaurant(id: string): Promise<{ timezone: string } | null>
  insertMessage(m: NovaMensagem): Promise<string | null> // id; null se external_id já existe
  /** Qualquer status diferente de 'recebida' é terminal e grava processed_at. */
  updateMessage(
    id: string,
    patch: Partial<{ status: StatusMsg; error: string | null; mediaPath: string | null; entryId: string | null; duplicateOf: string | null }>,
  ): Promise<void>
  uploadReceipt(path: string, bytes: Uint8Array, mimetype: string): Promise<void>
  classificacao(restaurantId: string): Promise<{
    contas: ContaBot[]
    aliases: Map<string, string>
    historico: { textoNorm: string; accountId: string }[]
  }>
  findDuplicate(p: { restaurantId: string; kind: 'entrada' | 'saida'; amountCents: number; data: string }): Promise<string | null>
  insertEntry(e: NovoLancamento): Promise<{ id: string } | { erro: 'mes_fechado' | 'outro'; detalhe?: string }>
}

export interface FinBotDeps {
  store: FinBotStore
  uazapi: Pick<UazapiClient, 'downloadMedia' | 'react'>
  ler: Leitor
  now: () => Date
  waitUntil: (p: Promise<unknown>) => void
  log: (event: string, data: Record<string, unknown>) => void
}

export interface MensagemGravada extends NovaMensagem {
  id: string
  status: StatusMsg
  error: string | null
  mediaPath: string | null
  entryId: string | null
  duplicateOf: string | null
  processedAt: Date | null
}

export interface LancamentoGravado extends NovoLancamento {
  id: string
}

const DIA_MS = 86_400_000

export class FakeFinBotStore implements FinBotStore {
  grupos = new Map<string, { restaurantId: string | null; active: boolean; name?: string; linkedAt?: Date | null }>()
  restaurantes = new Map<string, { timezone: string }>()
  mensagens: MensagemGravada[] = []
  lancamentos: LancamentoGravado[] = []
  uploads = new Map<string, { bytes: Uint8Array; mimetype: string }>()
  contas: ContaBot[] = []
  aliases = new Map<string, string>()
  historico: { textoNorm: string; accountId: string }[] = []
  private fechados = new Set<string>()
  private seq = 0

  /** Marca o mês (AAAA-MM) do restaurante como fechado: insertEntry devolve 'mes_fechado'. */
  fecharMes(restaurantId: string, mes: string): void {
    this.fechados.add(`${restaurantId}|${mes}`)
  }

  async group(jid: string) {
    const g = this.grupos.get(jid)
    return g ? { restaurantId: g.restaurantId, active: g.active, name: g.name ?? '', linkedAt: g.linkedAt ?? null } : null
  }

  async registerGroup(jid: string, name: string) {
    const g = this.grupos.get(jid)
    if (!g) this.grupos.set(jid, { restaurantId: null, active: false, name })
    else if (!g.name && name) g.name = name
  }

  async restaurant(id: string) {
    return this.restaurantes.get(id) ?? null
  }

  async insertMessage(m: NovaMensagem) {
    if (this.mensagens.some((x) => x.externalId === m.externalId)) return null
    const id = `msg-${++this.seq}`
    this.mensagens.push({ ...m, id, status: 'recebida', error: null, mediaPath: null, entryId: null, duplicateOf: null, processedAt: null })
    return id
  }

  async updateMessage(id: string, patch: Parameters<FinBotStore['updateMessage']>[1]) {
    const m = this.mensagens.find((x) => x.id === id)
    if (!m) throw new Error(`mensagem ${id} não existe`)
    if (patch.status !== undefined) {
      m.status = patch.status
      if (patch.status !== 'recebida') m.processedAt = new Date()
    }
    if (patch.error !== undefined) m.error = patch.error
    if (patch.mediaPath !== undefined) m.mediaPath = patch.mediaPath
    if (patch.entryId !== undefined) m.entryId = patch.entryId
    if (patch.duplicateOf !== undefined) m.duplicateOf = patch.duplicateOf
  }

  async uploadReceipt(path: string, bytes: Uint8Array, mimetype: string) {
    this.uploads.set(path, { bytes, mimetype })
  }

  async classificacao(_restaurantId: string) {
    return { contas: this.contas, aliases: this.aliases, historico: this.historico }
  }

  async findDuplicate(p: { restaurantId: string; kind: 'entrada' | 'saida'; amountCents: number; data: string }) {
    const alvo = Date.parse(p.data)
    const perto = (d: string | null) => d !== null && Math.abs(Date.parse(d) - alvo) <= 3 * DIA_MS
    const achado = this.lancamentos.find(
      (e) =>
        e.restaurantId === p.restaurantId && e.kind === p.kind && e.amountCents === p.amountCents &&
        (e.status as string) !== 'descartado' && (perto(e.competenceOn) || perto(e.paidOn)),
    )
    return achado?.id ?? null
  }

  async insertEntry(e: NovoLancamento) {
    if (this.fechados.has(`${e.restaurantId}|${e.competenceOn.slice(0, 7)}`)) return { erro: 'mes_fechado' as const }
    const id = `ent-${++this.seq}`
    this.lancamentos.push({ ...e, id })
    return { id }
  }
}
