import type { User } from '@supabase/supabase-js'
import { createContext, useContext } from 'react'
import type { Role } from './can'

export interface Membership {
  restaurantId: string
  name: string
  role: Role
}

export interface SessionValue {
  loading: boolean
  user: User | null
  members: Membership[]
  current: { restaurantId: string; role: Role } | null
  /** Falha ao carregar os vínculos (diferente de não ter nenhum). */
  error: boolean
  reload(): void
  /** Convite ou recuperação detectados: a pessoa precisa criar a senha antes de qualquer outra tela. */
  precisaNovaSenha: boolean
  senhaDefinida(): void
  setCurrent(restaurantId: string): void
  logout(): Promise<void>
}

export const Ctx = createContext<SessionValue | null>(null)

export function useSession(): SessionValue {
  const v = useContext(Ctx)
  if (!v) throw new Error('useSession fora do SessionProvider')
  return v
}
