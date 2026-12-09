// Cliente supabase-js falso, em memória. Só para testes de contrato dos stores (não vai para produção).
// Cobre o pedaço da API que os stores usam: from().select/insert/update/delete com eq/in/gte/not/order,
// maybeSingle/single, count com head, rpc e auth (getUser e admin).
type Row = Record<string, unknown>
type Err = { message: string; code?: string }
export type FakeResult = { data: unknown; error: Err | null; count?: number | null }
export type LogEntry = { table: string; op: 'select' | 'insert' | 'update' | 'delete'; payload: Row | null; filters: string[] }

export class FakeSupabase {
  tables: Record<string, Row[]> = {}
  log: LogEntry[] = []
  rpcCalls: Array<{ fn: string; args: Row }> = []
  rpcHandlers: Record<string, (args: Row) => FakeResult> = {}
  /** Faz a próxima operação nesta tabela devolver este erro (sem mexer nos dados). */
  failNext: { table: string; error: Err } | null = null
  authCalls: Array<{ fn: string; args: unknown[] }> = []
  authResults: Record<string, FakeResult> = {}
  private seq = 0

  nextId(): string {
    this.seq++
    return `00000000-0000-4000-8000-${String(this.seq).padStart(12, '0')}`
  }

  from(table: string): FakeQuery {
    return new FakeQuery(this, table)
  }

  async rpc(fn: string, args: Row): Promise<FakeResult> {
    this.rpcCalls.push({ fn, args })
    const h = this.rpcHandlers[fn]
    return h ? h(args) : { data: null, error: { message: `função ${fn} não existe` } }
  }

  private authCall(fn: string, args: unknown[], fallback: FakeResult): Promise<FakeResult> {
    this.authCalls.push({ fn, args })
    return Promise.resolve(this.authResults[fn] ?? fallback)
  }

  /** Uploads feitos pelo storage falso (bucket, caminho, tipo, opções). */
  uploads: Array<{ bucket: string; path: string; bytes: Uint8Array; options: Row }> = []
  uploadError: Err | null = null
  storage = {
    from: (bucket: string) => ({
      upload: async (path: string, bytes: Uint8Array, options: Row) => {
        if (this.uploadError) return { data: null, error: this.uploadError }
        this.uploads.push({ bucket, path, bytes, options })
        return { data: { path }, error: null }
      },
    }),
  }

  auth = {
    getUser: (jwt?: string) => this.authCall('getUser', [jwt], { data: { user: null }, error: { message: 'invalid JWT' } }),
    admin: {
      inviteUserByEmail: (email: string, opts?: unknown) =>
        this.authCall('inviteUserByEmail', [email, opts], { data: { user: { id: 'u-invited' } }, error: null }),
      createUser: (attrs: unknown) => this.authCall('createUser', [attrs], { data: { user: { id: 'u-created' } }, error: null }),
      generateLink: (params: unknown) =>
        this.authCall('generateLink', [params], { data: { properties: { hashed_token: 'hashed-xyz' }, user: {} }, error: null }),
    },
  }
}

class FakeQuery implements PromiseLike<FakeResult> {
  private op: LogEntry['op'] = 'select'
  private filters: Array<(r: Row) => boolean> = []
  private filterDesc: string[] = []
  private payload: Row | null = null
  private cols: string[] | null = null
  private returning = false
  private countHead = false
  private mode: 'many' | 'maybe' | 'one' = 'many'
  private orderBy: string | null = null
  private limitTo: number | null = null
  private desc = false

  constructor(private db: FakeSupabase, private table: string) {}

  select(cols = '*', opts?: { count?: string; head?: boolean }): this {
    if (this.op !== 'select') this.returning = true
    this.cols = cols.trim() === '*' ? null : cols.split(',').map((c) => c.trim())
    if (opts?.count && opts.head) this.countHead = true
    return this
  }
  insert(row: Row | Row[]): this { this.op = 'insert'; this.payload = row as Row; return this }
  update(patch: Row): this { this.op = 'update'; this.payload = patch; return this }
  delete(): this { this.op = 'delete'; return this }
  eq(c: string, v: unknown): this {
    this.filterDesc.push(`${c}=eq.${String(v)}`)
    this.filters.push((r) => r[c] === v)
    return this
  }
  in(c: string, vs: unknown[]): this {
    this.filterDesc.push(`${c}=in.(${vs.map(String).join(',')})`)
    this.filters.push((r) => vs.includes(r[c]))
    return this
  }
  neq(c: string, v: unknown): this {
    this.filterDesc.push(`${c}=neq.${String(v)}`)
    this.filters.push((r) => r[c] !== v)
    return this
  }
  lte(c: string, v: string): this {
    this.filterDesc.push(`${c}=lte.${v}`)
    this.filters.push((r) => r[c] != null && String(r[c]) <= v)
    return this
  }
  is(c: string, v: null): this {
    if (v !== null) throw new Error('fake: só is(col, null)')
    this.filterDesc.push(`${c}=is.null`)
    this.filters.push((r) => r[c] == null)
    return this
  }
  limit(n: number): this { this.limitTo = n; return this }
  gte(c: string, v: string): this {
    this.filterDesc.push(`${c}=gte.${v}`)
    this.filters.push((r) => r[c] != null && String(r[c]) >= v)
    return this
  }
  not(c: string, op: string, v: unknown): this {
    if (op === 'in' && typeof v === 'string') {
      const ids = v.replace(/^\(|\)$/g, '').split(',').filter(Boolean)
      this.filterDesc.push(`${c}=not.in.${v}`)
      this.filters.push((r) => !ids.includes(String(r[c])))
      return this
    }
    if (op !== 'is' || v !== null) throw new Error('fake: só not(col, "is", null) e not(col, "in", "(a,b)")')
    this.filterDesc.push(`${c}=not.is.null`)
    this.filters.push((r) => r[c] != null)
    return this
  }
  lt(c: string, v: string): this {
    this.filterDesc.push(`${c}=lt.${v}`)
    this.filters.push((r) => r[c] != null && String(r[c]) < v)
    return this
  }
  /** Só condições `col.is.null` e `col.lt.valor`, separadas por vírgula. */
  or(expr: string): this {
    const conds = expr.split(',').map((c) => {
      const m = /^([^.]+)\.([^.]+)\.(.*)$/.exec(c)
      if (!m) throw new Error(`fake: or() não entende ${c}`)
      const [, col, op, val] = m
      if (op === 'is' && val === 'null') return (r: Row) => r[col] == null
      if (op === 'lt') return (r: Row) => r[col] != null && String(r[col]) < val
      throw new Error(`fake: or() não entende ${c}`)
    })
    this.filterDesc.push(`or(${expr})`)
    this.filters.push((r) => conds.some((f) => f(r)))
    return this
  }
  order(c: string, opts?: { ascending?: boolean }): this { this.orderBy = c; this.desc = opts?.ascending === false; return this }
  maybeSingle(): this { this.mode = 'maybe'; return this }
  single(): this { this.mode = 'one'; return this }

  then<A = FakeResult, B = never>(ok?: ((v: FakeResult) => A | PromiseLike<A>) | null, ko?: ((e: unknown) => B | PromiseLike<B>) | null): PromiseLike<A | B> {
    return Promise.resolve().then(() => this.run()).then(ok, ko)
  }

  private run(): FakeResult {
    const rows = (this.db.tables[this.table] ??= [])
    this.db.log.push({ table: this.table, op: this.op, payload: this.payload, filters: this.filterDesc })
    if (this.db.failNext?.table === this.table) {
      const { error } = this.db.failNext
      this.db.failNext = null
      return { data: null, error }
    }
    let out: Row[]
    if (this.op === 'insert') {
      const novas = (Array.isArray(this.payload) ? (this.payload as unknown as Row[]) : [this.payload!]).map((p) => ({ id: this.db.nextId(), ...p }))
      rows.push(...novas)
      out = novas
    } else {
      out = rows.filter((r) => this.filters.every((f) => f(r)))
      if (this.op === 'update') out.forEach((r) => Object.assign(r, this.payload))
      if (this.op === 'delete') this.db.tables[this.table] = rows.filter((r) => !out.includes(r))
    }
    if (this.countHead) return { data: null, error: null, count: out.length }
    if (this.op !== 'select' && !this.returning) return { data: null, error: null }
    if (this.orderBy) {
      const k = this.orderBy
      out = [...out].sort((a, b) => (this.desc ? -1 : 1) * String(a[k]).localeCompare(String(b[k])))
    }
    if (this.limitTo !== null) out = out.slice(0, this.limitTo)
    const data = out.map((r) => (this.cols ? Object.fromEntries(this.cols.map((c) => [c, r[c]])) : { ...r }))
    if (this.mode === 'maybe') {
      return data.length > 1 ? { data: null, error: { message: 'mais de uma linha' } } : { data: data[0] ?? null, error: null }
    }
    if (this.mode === 'one') {
      return data.length === 1 ? { data: data[0], error: null } : { data: null, error: { message: 'não é uma linha', code: 'PGRST116' } }
    }
    return { data, error: null }
  }
}
