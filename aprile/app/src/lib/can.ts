// Permissões por função (tabela "Funções" da spec).
export type Role = 'dona' | 'gerente' | 'atendente' | 'cozinha' | 'suporte'

export type Action =
  | 'ver_bot'
  | 'reconectar_bot'
  | 'ver_reservas'
  | 'forcar_reserva'
  | 'configurar_reservas'
  | 'ver_equipe'
  | 'gerir'
  | 'ver_financeiro'

export const ROLE_LABEL: Record<Role, string> = {
  dona: 'Dona',
  gerente: 'Gerente',
  atendente: 'Atendente',
  cozinha: 'Cozinha',
  suporte: 'Suporte Aprile',
}

const ALL: Action[] = ['ver_bot', 'reconectar_bot', 'ver_reservas', 'forcar_reserva', 'configurar_reservas', 'ver_equipe', 'gerir', 'ver_financeiro']

const TABLE: Record<Role, Action[]> = {
  dona: ALL,
  suporte: ALL,
  gerente: ALL,
  atendente: ['ver_bot', 'ver_reservas'],
  cozinha: [],
}

export function can(role: Role | null, action: Action): boolean {
  if (!role) return false
  return TABLE[role].includes(action)
}

/** Funções que entram por PIN (as demais entram por e-mail). */
export const PIN_ROLES: Role[] = ['atendente', 'cozinha']
export const isPinRole = (r: Role) => PIN_ROLES.includes(r)

/** Quem gere quem: espelha canManage da função staff-admin. */
export function podeGerir(ator: Role | null, alvo: Role): boolean {
  if (ator === 'dona' || ator === 'suporte') return true
  if (ator === 'gerente') return alvo === 'atendente' || alvo === 'cozinha'
  return false
}

/** Funções que o seletor oferece: "Suporte Aprile" só aparece para o próprio suporte. */
export function funcoesOferecidas(ator: Role | null): Role[] {
  const todas: Role[] = ['dona', 'gerente', 'atendente', 'cozinha', 'suporte']
  return todas.filter((r) => podeGerir(ator, r) && (r !== 'suporte' || ator === 'suporte'))
}
