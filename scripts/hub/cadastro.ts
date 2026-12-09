// Lógica do cadastro de restaurante no Hub (sem E/S de terminal), para poder ser testada.
import type { SupabaseClient } from '@supabase/supabase-js'

export const CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789'
export const SUPORTE_NOME = 'Suporte Aprile'

export interface CadastroInput {
  name: string
  cnpj: string | null
  timezone: string
  donaName: string
  donaEmail: string
  instance: string | null
  instanceToken: string | null
  teamPhone: string | null
}

export interface CadastroOptions {
  hubUrl: string
  suporteEmail: string | null
  /** Cria o usuário da Dona sem mandar o e-mail de convite (ela recebe o acesso depois, quando autorizado). */
  semConviteDona?: boolean
  /** Sorteio em [0, 1); injetável para os testes. */
  random?: () => number
  log?: (msg: string) => void
}

export interface CadastroResult {
  restaurantId: string
  code: string
  created: boolean
}

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/

export function validateInput(raw: Record<string, unknown>): CadastroInput {
  const str = (k: string) => (typeof raw[k] === 'string' ? (raw[k] as string).trim() : '')
  const errors: string[] = []
  const name = str('name')
  if (!name) errors.push('nome do restaurante')
  const donaName = str('donaName')
  if (!donaName) errors.push('nome da Dona')
  const donaEmail = str('donaEmail').toLowerCase()
  if (!EMAIL.test(donaEmail)) errors.push('e-mail da Dona (válido)')
  const cnpjRaw = str('cnpj')
  const cnpj = cnpjRaw ? cnpjRaw.replace(/\D/g, '') : null
  if (cnpj !== null && cnpj.length !== 14) errors.push('CNPJ (14 dígitos)')
  const timezone = str('timezone') || 'America/Bahia'
  try {
    new Intl.DateTimeFormat('en', { timeZone: timezone })
  } catch {
    errors.push('fuso horário (ex.: America/Bahia)')
  }
  const instance = str('instance') || null
  const instanceToken = str('instanceToken') || null
  if (instanceToken && !instance) errors.push('instância (obrigatória quando há token)')
  const teamPhone = str('teamPhone').replace(/\D/g, '') || null
  if (errors.length) throw new Error(`Dados inválidos: ${errors.join('; ')}`)
  return { name, cnpj, timezone, donaName, donaEmail, instance, instanceToken, teamPhone }
}

export function randomCode(random: () => number = Math.random): string {
  let c = ''
  for (let i = 0; i < 6; i++) c += CODE_ALPHABET[Math.floor(random() * CODE_ALPHABET.length)]
  return c
}

type Db = Pick<SupabaseClient, 'from' | 'rpc' | 'auth'>

function check(what: string, error: { message: string } | null): void {
  if (error) throw new Error(`${what}: ${error.message}`)
}

type Found = { id: string; code: string; instance: string | null }

async function findRestaurant(db: Db, input: CadastroInput): Promise<Found | null> {
  const q = db.from('restaurants').select('id, code, instance')
  const { data, error } = await (input.cnpj ? q.eq('cnpj', input.cnpj) : q.eq('name', input.name))
  check('restaurants', error)
  const rows = (data as Found[] | null) ?? []
  if (rows.length > 1) {
    throw new Error(`Há ${rows.length} restaurantes com este ${input.cnpj ? 'CNPJ' : 'nome'}; informe o CNPJ (--cnpj) para identificar qual é.`)
  }
  return rows[0] ?? null
}

async function createRestaurant(db: Db, input: CadastroInput, random: () => number): Promise<Found> {
  for (let attempt = 0; attempt < 20; attempt++) {
    const code = randomCode(random)
    const taken = await db.from('restaurants').select('id').eq('code', code).maybeSingle()
    check('restaurants', taken.error)
    if (taken.data) continue
    const { data, error } = await db.from('restaurants').insert({
      name: input.name,
      cnpj: input.cnpj,
      timezone: input.timezone,
      code,
      // A tabela exige instância e telefone; sem WhatsApp ainda, ficam valores provisórios.
      instance: input.instance ?? `pendente-${code.toLowerCase()}`,
      team_phone: input.teamPhone ?? '',
    }).select('id').single()
    if (error && (error as { code?: string }).code === '23505') continue // código (ou instância) tomado entre a checagem e o insert
    check('restaurants', error)
    return { id: (data as { id: string }).id, code, instance: null }
  }
  throw new Error('Não consegui gerar um código livre para o restaurante.')
}

/** Id do usuário Auth com este e-mail: reaproveita o existente, senão convida. */
async function ensureUser(db: Db, email: string, hubUrl: string, log: (m: string) => void, semConvite = false): Promise<string> {
  const lookup = async () => {
    const { data, error } = await db.rpc('auth_user_id_by_email', { p_email: email })
    check('auth_user_id_by_email', error)
    return (data as string | null) ?? null
  }
  const existing = await lookup()
  if (existing) {
    log(`Usuário já existe (${email}); vinculando sem novo convite.`)
    return existing
  }
  if (semConvite) {
    const { data, error } = await db.auth.admin.createUser({ email, email_confirm: true })
    if (error && (error as { code?: string }).code === 'email_exists') {
      const again = await lookup()
      if (again) return again
    }
    check('createUser', error)
    if (!data?.user) throw new Error('createUser: resposta sem usuário')
    log(`Usuário ${email} criado sem convite (nenhum e-mail enviado).`)
    return data.user.id
  }
  const { data, error } = await db.auth.admin.inviteUserByEmail(email, { redirectTo: hubUrl })
  if (error && (error as { code?: string }).code === 'email_exists') {
    const again = await lookup()
    if (again) return again
  }
  check('inviteUserByEmail', error)
  if (!data?.user) throw new Error('inviteUserByEmail: resposta sem usuário')
  log(`Convite enviado para ${email}.`)
  return data.user.id
}

async function ensureMember(
  db: Db, restaurantId: string, role: 'dona' | 'suporte', name: string, email: string, hubUrl: string, log: (m: string) => void,
  semConvite = false,
): Promise<void> {
  const { count, error } = await db.from('members').select('id', { count: 'exact', head: true })
    .eq('restaurant_id', restaurantId).eq('role', role).eq('email', email)
  check('members', error)
  if ((count ?? 0) > 0) {
    log(`Membro ${role} (${email}) já cadastrado.`)
    return
  }
  const userId = await ensureUser(db, email, hubUrl, log, semConvite)
  const same = await db.from('members').select('id', { count: 'exact', head: true })
    .eq('restaurant_id', restaurantId).eq('user_id', userId)
  check('members', same.error)
  if ((same.count ?? 0) > 0) {
    log(`${email} já é membro deste restaurante com outro papel ou e-mail; não criei o membro ${role}.`)
    return
  }
  const ins = await db.from('members').insert({ restaurant_id: restaurantId, user_id: userId, role, name, email })
  check('members', ins.error)
}

export async function cadastrar(db: Db, input: CadastroInput, opts: CadastroOptions): Promise<CadastroResult> {
  const log = opts.log ?? (() => {})
  const random = opts.random ?? Math.random
  const found = await findRestaurant(db, input)
  const created = !found
  let restaurant: Found
  if (found) {
    restaurant = found
    log(`Restaurante já existe (código ${restaurant.code}); completando o que falta.`)
    const patch: Record<string, unknown> = {}
    if (input.instance) {
      const old = restaurant.instance
      if (old && old !== input.instance && !old.startsWith('pendente-')) {
        log(`Aviso: a instância "${old}" está sendo substituída por "${input.instance}".`)
      }
      patch.instance = input.instance
    }
    if (input.teamPhone) patch.team_phone = input.teamPhone
    if (Object.keys(patch).length) {
      const up = await db.from('restaurants').update(patch).eq('id', restaurant.id)
      check('restaurants', up.error)
    }
  } else {
    restaurant = await createRestaurant(db, input, random)
  }
  const { id } = restaurant

  if (input.instanceToken) {
    const found = await db.from('restaurant_secrets').select('restaurant_id').eq('restaurant_id', id).maybeSingle()
    check('restaurant_secrets', found.error)
    const res = found.data
      ? await db.from('restaurant_secrets').update({ instance_token: input.instanceToken }).eq('restaurant_id', id)
      : await db.from('restaurant_secrets').insert({ restaurant_id: id, instance_token: input.instanceToken })
    check('restaurant_secrets', res.error)
  }

  // Configurações padrão de reserva (valores padrão das colunas). Janelas ficam para depois.
  const settings = await db.from('reservation_settings').select('restaurant_id').eq('restaurant_id', id).maybeSingle()
  check('reservation_settings', settings.error)
  if (!settings.data) {
    const ins = await db.from('reservation_settings').insert({ restaurant_id: id })
    check('reservation_settings', ins.error)
  }

  await ensureMember(db, id, 'dona', input.donaName, input.donaEmail, opts.hubUrl, log, opts.semConviteDona)
  if (opts.suporteEmail) await ensureMember(db, id, 'suporte', SUPORTE_NOME, opts.suporteEmail.toLowerCase(), opts.hubUrl, log)
  else log('Aviso: APRILE_SUPORTE_EMAIL não definido; membro "Suporte Aprile" não criado.')

  return { restaurantId: id, code: restaurant.code, created }
}
