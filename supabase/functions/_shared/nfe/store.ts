// Porta de acesso a dados da importação de notas + implementação em memória para os testes.
import type { ContaBot } from '../finbot/conta.ts'
import type { Nota } from './xml.ts'

export type SituacaoNota = 'resumo' | 'lancada' | 'cancelada' | 'recusada'
export type StatusLancamento = 'a_conferir' | 'confirmado' | 'descartado'
export type FormaPagamento = 'pix' | 'dinheiro' | 'boleto' | 'cartao_pj' | 'debito' | 'transferencia'

export interface NotaGravada {
  id: string
  restaurantId: string
  chave: string
  numero: string | null
  serie: string | null
  emitidaEm: string | null
  emitenteCnpj: string | null
  emitenteNome: string | null
  valorCents: number | null
  situacao: SituacaoNota
  motivo: string | null
  origem: 'xml' | 'sefaz'
  xmlPath: string | null
  alertaDispensado: boolean
  canceladaEm: string | null
}

export type NovaNota = Omit<NotaGravada, 'id'>
export type AjusteNota = Partial<Omit<NotaGravada, 'id' | 'restaurantId' | 'chave'>>

export interface NovoLancamentoNfe {
  restaurantId: string
  kind: 'saida'
  amountCents: number
  description: string
  supplier: string
  accountId: string | null
  competenceOn: string
  dueOn: string
  paidOn: string | null
  paymentMethod: FormaPagamento | null
  receiptPath: string
  status: 'a_conferir'
  origin: 'sefaz'
}

/**
 * O documento não cabe no banco (dado inválido: códigos Postgres 22xxx/23xxx). Tentar de novo não adianta;
 * na busca da SEFAZ ele é registrado e pulado para o NSU andar. Queda de conexão nunca vira ErroDocumento.
 */
export class ErroDocumento extends Error {
  constructor(public readonly codigo: string) {
    super(`documento recusado pelo banco (${codigo})`)
    this.name = 'ErroDocumento'
  }
}

/** Código Postgres de dado inválido (22xxx) ou de restrição violada (23xxx). */
export const codigoDeDado = (codigo: string | undefined | null) => !!codigo && /^2[23][0-9A-Z]{3}$/.test(codigo)

export interface NfeStore {
  restaurante(id: string): Promise<{ cnpj: string | null } | null>
  notaPorChave(restaurantId: string, chave: string): Promise<NotaGravada | null>
  /** Insere a nota; devolve null se a chave já existe (importação concorrente): quem chama relê. */
  inserirNota(n: NovaNota): Promise<{ id: string } | null>
  /** Reserva a nota por 2 minutos, de forma atômica: só se `processando_ate` for nulo ou anterior a `agora`. */
  reivindicar(nfeId: string, agora: Date): Promise<boolean>
  /** Solta a reserva (`processando_ate` nulo). */
  liberar(nfeId: string): Promise<void>
  atualizarNota(id: string, ajuste: AjusteNota): Promise<void>
  /** Grava os itens da nota (substitui os que já existirem). */
  gravarItens(nfeId: string, itens: Nota['itens']): Promise<void>
  /** Atualiza o preço dos insumos ligados aos itens da nota (`fin_insumos_da_nota`). Erro vira exceção. */
  precosDosInsumos(nfeId: string): Promise<void>
  /** Parcelas (1..n) que já têm lançamento ligado à nota, com o id do lançamento. */
  parcelasLigadas(nfeId: string): Promise<{ parcela: number; entryId: string }[]>
  ligarLancamento(nfeId: string, entryId: string, parcela: number, duplicateOf: string | null): Promise<void>
  salvarXml(path: string, xml: string): Promise<void>
  classificacao(restaurantId: string): Promise<{
    contas: ContaBot[]
    aliases: Map<string, string>
    historico: { textoNorm: string; accountId: string }[]
  }>
  /** Lançamento parecido (mesmo tipo e valor, data a até 3 dias, não descartado), sem contar os ids de `ignorar`. */
  findDuplicate(p: { restaurantId: string; kind: 'saida'; amountCents: number; data: string; ignorar: string[] }): Promise<string | null>
  /** `detalhe`, se vier, deve ser só um código de erro (nunca texto do banco com dados): o log não o filtra. */
  insertEntry(e: NovoLancamentoNfe): Promise<{ id: string } | { erro: 'mes_fechado' | 'outro'; detalhe?: string }>
  /** Status dos lançamentos ligados à nota. */
  statusDosLancamentos(nfeId: string): Promise<StatusLancamento[]>
  /** Passa a 'descartado' os lançamentos a_conferir da nota; os de mês fechado ficam como estão. */
  descartarAConferir(nfeId: string): Promise<{ mesFechado: boolean }>
}

export interface LancamentoGravado extends Omit<NovoLancamentoNfe, 'status'> {
  id: string
  status: StatusLancamento
}

const DIA_MS = 86_400_000

export class FakeNfeStore implements NfeStore {
  restaurantes = new Map<string, { cnpj: string | null }>()
  notas: NotaGravada[] = []
  itens = new Map<string, Nota['itens']>()
  precosChamados: string[] = []
  ligacoes: { nfeId: string; entryId: string; parcela: number; duplicateOf: string | null }[] = []
  lancamentos: LancamentoGravado[] = []
  xmls = new Map<string, string>()
  contas: ContaBot[] = []
  aliases = new Map<string, string>()
  historico: { textoNorm: string; accountId: string }[] = []
  private fechados = new Set<string>()
  private reservas = new Map<string, Date>()
  private seq = 0

  /** Marca o mês (AAAA-MM) do restaurante como fechado. */
  fecharMes(restaurantId: string, mes: string): void {
    this.fechados.add(`${restaurantId}|${mes}`)
  }

  private fechado(restaurantId: string, data: string): boolean {
    return this.fechados.has(`${restaurantId}|${data.slice(0, 7)}`)
  }

  async restaurante(id: string) {
    return this.restaurantes.get(id) ?? null
  }

  async notaPorChave(restaurantId: string, chave: string) {
    return this.notas.find((n) => n.restaurantId === restaurantId && n.chave === chave) ?? null
  }

  async inserirNota(n: NovaNota) {
    if (this.notas.some((x) => x.restaurantId === n.restaurantId && x.chave === n.chave)) return null
    const id = `nfe-${++this.seq}`
    this.notas.push({ ...n, id })
    return { id }
  }

  async reivindicar(nfeId: string, agora: Date) {
    const ate = this.reservas.get(nfeId)
    if (ate && ate > agora) return false
    this.reservas.set(nfeId, new Date(agora.getTime() + 2 * 60_000))
    return true
  }

  async liberar(nfeId: string) {
    this.reservas.delete(nfeId)
  }

  async atualizarNota(id: string, ajuste: AjusteNota) {
    const n = this.notas.find((x) => x.id === id)
    if (!n) throw new Error(`nota ${id} não existe`)
    Object.assign(n, ajuste)
  }

  async gravarItens(nfeId: string, itens: Nota['itens']) {
    this.itens.set(nfeId, itens)
  }

  async precosDosInsumos(nfeId: string) {
    this.precosChamados.push(nfeId)
  }

  async parcelasLigadas(nfeId: string) {
    return this.ligacoes.filter((l) => l.nfeId === nfeId).map((l) => ({ parcela: l.parcela, entryId: l.entryId }))
  }

  async ligarLancamento(nfeId: string, entryId: string, parcela: number, duplicateOf: string | null) {
    this.ligacoes.push({ nfeId, entryId, parcela, duplicateOf })
  }

  async salvarXml(path: string, xml: string) {
    this.xmls.set(path, xml)
  }

  async classificacao(_restaurantId: string) {
    return { contas: this.contas, aliases: this.aliases, historico: this.historico }
  }

  async findDuplicate(p: { restaurantId: string; kind: 'saida'; amountCents: number; data: string; ignorar: string[] }) {
    const alvo = Date.parse(p.data)
    const perto = (d: string | null) => d !== null && Math.abs(Date.parse(d) - alvo) <= 3 * DIA_MS
    const achado = this.lancamentos.find(
      (e) =>
        e.restaurantId === p.restaurantId && e.kind === p.kind && e.amountCents === p.amountCents &&
        e.status !== 'descartado' && !p.ignorar.includes(e.id) && (perto(e.competenceOn) || perto(e.paidOn)),
    )
    return achado?.id ?? null
  }

  async insertEntry(e: NovoLancamentoNfe): ReturnType<NfeStore['insertEntry']> {
    if (this.fechado(e.restaurantId, e.competenceOn)) return { erro: 'mes_fechado' }
    if (e.amountCents <= 0) return { erro: 'outro', detalhe: '23514' } // check (amount_cents > 0) do banco
    const id = `ent-${++this.seq}`
    this.lancamentos.push({ ...e, id })
    return { id }
  }

  private doNota(nfeId: string): LancamentoGravado[] {
    const ids = new Set(this.ligacoes.filter((l) => l.nfeId === nfeId).map((l) => l.entryId))
    return this.lancamentos.filter((l) => ids.has(l.id))
  }

  async statusDosLancamentos(nfeId: string) {
    return this.doNota(nfeId).map((l) => l.status)
  }

  async descartarAConferir(nfeId: string) {
    let mesFechado = false
    for (const l of this.doNota(nfeId)) {
      if (l.status !== 'a_conferir') continue
      if (this.fechado(l.restaurantId, l.competenceOn)) mesFechado = true
      else l.status = 'descartado'
    }
    return { mesFechado }
  }
}
