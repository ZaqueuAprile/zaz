// Cliente supabase-js falso, em memória, só para os testes do importador (não vai para produção).
// Cobre: select/insert (um ou vários)/upsert/update/delete com eq/in/not/is/order/range, single e o
// bloqueio de mês fechado (FIN01) em fin_entries e fin_sales_daily.
import type { SupabaseClient } from '@supabase/supabase-js'
import type { Conta } from '../../aprile/app/src/fin/dre.ts'
import type { DreGroup } from '../../aprile/app/src/fin/grupos.ts'

type Row = Record<string, unknown>
type Err = { message: string; code?: string }
type Res = { data: unknown; error: Err | null }
export interface Chamada { table: string; op: 'select' | 'insert' | 'upsert' | 'update' | 'delete'; n: number }

export class FakeDb {
  tables: Record<string, Row[]> = {}
  log: Chamada[] = []
  /** Meses ('2026-03-01') fechados: gravar ou apagar em fin_entries/fin_sales_daily neles dá FIN01. */
  closedMonths = new Set<string>()
  /** Faz a n-ésima inserção (a partir de 1) nesta tabela falhar com este erro. */
  failInsert: { table: string; nth: number; error: Err } | null = null
  /** Faz a primeira exclusão nesta tabela falhar. */
  failDelete: { table: string; error: Err } | null = null
  /** Colunas conhecidas por tabela: order() numa coluna inexistente devolve erro, como o PostgREST. */
  colunas: Record<string, string[]> = {}
  private inserts = new Map<string, number>()
  private seq = 0

  constructor(seed: Record<string, Row[]> = {}) {
    for (const [t, rows] of Object.entries(seed)) this.tables[t] = rows.map((r) => ({ ...r }))
  }

  asClient(): SupabaseClient {
    return this as unknown as SupabaseClient
  }

  from(table: string): FakeQ {
    return new FakeQ(this, table)
  }

  nextId(): string {
    this.seq++
    return `10000000-0000-4000-8000-${String(this.seq).padStart(12, '0')}`
  }

  guard(table: string, rows: Row[]): Err | null {
    const campo = table === 'fin_entries' ? 'competence_on' : table === 'fin_sales_daily' ? 'day' : null
    if (!campo) return null
    for (const r of rows) {
      const d = String(r[campo] ?? '')
      if (d && this.closedMonths.has(`${d.slice(0, 7)}-01`)) return { message: 'mes_fechado', code: 'FIN01' }
    }
    return null
  }

  countInsert(table: string): number {
    const n = (this.inserts.get(table) ?? 0) + 1
    this.inserts.set(table, n)
    return n
  }
}

class FakeQ implements PromiseLike<Res> {
  private op: Chamada['op'] = 'select'
  private filters: Array<(r: Row) => boolean> = []
  private payload: Row[] = []
  private returning = false
  private mode: 'many' | 'single' | 'maybe' = 'many'
  private orderBy: string | null = null
  private faixa: [number, number] | null = null
  private conflito: string[] = []

  constructor(private db: FakeDb, private table: string) {}

  select(_cols = '*'): this {
    if (this.op !== 'select') this.returning = true
    return this
  }
  insert(rows: Row | Row[]): this { this.op = 'insert'; this.payload = Array.isArray(rows) ? rows : [rows]; return this }
  upsert(rows: Row | Row[], opts?: { onConflict?: string }): this {
    this.op = 'upsert'
    this.payload = Array.isArray(rows) ? rows : [rows]
    this.conflito = (opts?.onConflict ?? 'id').split(',').map((s) => s.trim())
    return this
  }
  update(patch: Row): this { this.op = 'update'; this.payload = [patch]; return this }
  delete(): this { this.op = 'delete'; return this }
  eq(c: string, v: unknown): this { this.filters.push((r) => r[c] === v); return this }
  in(c: string, vs: unknown[]): this { this.filters.push((r) => vs.includes(r[c])); return this }
  not(c: string, _op: string, _v: null): this { this.filters.push((r) => r[c] != null); return this }
  is(c: string, _v: null): this { this.filters.push((r) => r[c] == null); return this }
  order(c: string): this { this.orderBy = c; return this }
  range(a: number, b: number): this { this.faixa = [a, b]; return this }
  single(): this { this.mode = 'single'; return this }
  maybeSingle(): this { this.mode = 'maybe'; return this }

  then<A = Res, B = never>(ok?: ((v: Res) => A | PromiseLike<A>) | null, ko?: ((e: unknown) => B | PromiseLike<B>) | null): PromiseLike<A | B> {
    return Promise.resolve().then(() => this.run()).then(ok, ko)
  }

  private run(): Res {
    const db = this.db
    const rows = (db.tables[this.table] ??= [])
    if (this.orderBy && db.colunas[this.table] && !db.colunas[this.table].includes(this.orderBy)) {
      return { data: null, error: { message: `column ${this.table}.${this.orderBy} does not exist`, code: '42703' } }
    }
    let out: Row[]
    if (this.op === 'insert' || this.op === 'upsert') {
      const n = db.countInsert(this.table)
      db.log.push({ table: this.table, op: this.op, n: this.payload.length })
      if (db.failInsert && db.failInsert.table === this.table && db.failInsert.nth === n) {
        return { data: null, error: db.failInsert.error }
      }
      const erro = db.guard(this.table, this.payload)
      if (erro) return { data: null, error: erro }
      out = []
      for (const p of this.payload) {
        const existente = this.op === 'upsert' ? rows.find((r) => this.conflito.every((c) => r[c] === p[c])) : undefined
        if (existente) {
          Object.assign(existente, p)
          out.push(existente)
        } else {
          const novo = { id: db.nextId(), ...p }
          rows.push(novo)
          out.push(novo)
        }
      }
    } else {
      out = rows.filter((r) => this.filters.every((f) => f(r)))
      db.log.push({ table: this.table, op: this.op, n: out.length })
      if (this.op === 'update') out.forEach((r) => Object.assign(r, this.payload[0]))
      if (this.op === 'delete') {
        if (db.failDelete?.table === this.table) {
          const { error } = db.failDelete
          db.failDelete = null
          return { data: null, error }
        }
        const erro = db.guard(this.table, out)
        if (erro) return { data: null, error: erro }
        db.tables[this.table] = rows.filter((r) => !out.includes(r))
      }
    }
    if (this.op !== 'select' && !this.returning) return { data: null, error: null }
    if (this.orderBy) {
      const k = this.orderBy
      out = [...out].sort((a, b) => String(a[k]).localeCompare(String(b[k])))
    }
    if (this.faixa) out = out.slice(this.faixa[0], this.faixa[1] + 1)
    const data = out.map((r) => ({ ...r }))
    if (this.mode === 'many') return { data, error: null }
    if (data.length === 1 || (this.mode === 'maybe' && data.length <= 1)) return { data: data[0] ?? null, error: null }
    return { data: null, error: { message: 'não é uma linha', code: 'PGRST116' } }
  }
}

// ---------- plano de contas de teste (subconjunto do plano-padrão) ----------

const CONTAS: [string, DreGroup, string | null][] = [
  ['Vendas', 'receita', null],
  ['Deduções', 'deducoes', null],
  ['CMV comida', 'cmv_comida', null],
  ['Ocupação', 'ocupacao', null],
  ['Utilidades', 'utilidades', null],
  ['Pró-labore', 'retirada', 'pro_labore'],
  ['Sócios', 'nao_operacional', null],
]
const FOLHAS: [string, string, string | null][] = [
  ['Vendas', 'Vendas em dinheiro', null],
  ['Deduções', 'Consumo dos sócios', 'consumo_socio'],
  ['CMV comida', 'Insumos', null],
  ['CMV comida', 'Carnes e frango', null],
  ['Ocupação', 'Aluguel', null],
  ['Utilidades', 'Luz', null],
  ['Pró-labore', 'Pró-labore', 'pro_labore'],
  ['Sócios', 'Empréstimo do sócio', 'emprestimo_socio'],
]

export function contasDeTeste(): Conta[] {
  const contas: Conta[] = CONTAS.map(([name, group, pk], i) => ({
    id: `c-${i}`, parentId: null, level: 'conta', name, group, partnerKind: pk, sort: i,
  }))
  FOLHAS.forEach(([pai, name, pk], i) => {
    const c = contas.find((x) => x.name === pai && x.level === 'conta')!
    contas.push({ id: `f-${i}`, parentId: c.id, level: 'folha', name, group: c.group, partnerKind: pk, sort: i })
  })
  return contas
}
