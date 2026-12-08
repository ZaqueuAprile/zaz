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

export const ROLE_LABEL: Record<Role, string> = {
  dona: 'Dona',
  gerente: 'Gerente',
  atendente: 'Atendente',
  cozinha: 'Cozinha',
  suporte: 'Suporte Aprile',
}

const ALL: Action[] = ['ver_bot', 'reconectar_bot', 'ver_reservas', 'forcar_reserva', 'configurar_reservas', 'ver_equipe', 'gerir']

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
