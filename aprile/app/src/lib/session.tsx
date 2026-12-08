import type { User } from '@supabase/supabase-js'
import type { Role } from './can'
import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react'
import { Ctx, type Membership, type SessionValue } from './session-context'
import { getSupabase } from './supabase'

const KEY = 'aprile-hub:restaurante'

function lerEscolha(): string | null {
  try {
    return localStorage.getItem(KEY)
  } catch {
    return null
  }
}

function guardarEscolha(id: string) {
  try {
    localStorage.setItem(KEY, id)
  } catch {
    /* sem armazenamento */
  }
}

export function SessionProvider({ children }: { children: ReactNode }) {
  const sb = getSupabase()
  const [loading, setLoading] = useState(!!sb)
  const [user, setUser] = useState<User | null>(null)
  const [members, setMembers] = useState<Membership[]>([])
  const [chosen, setChosen] = useState<string | null>(lerEscolha)

  useEffect(() => {
    if (!sb) return
    const { data } = sb.auth.onAuthStateChange((_e, session) => {
      setUser(session?.user ?? null)
      if (!session) {
        setMembers([])
        setLoading(false)
      }
    })
    return () => data.subscription.unsubscribe()
  }, [sb])

  const uid = user?.id
  useEffect(() => {
    if (!sb || !uid) return
    let cancel = false
    void (async () => {
      const { data: rows } = await sb
        .from('members_public')
        .select('restaurant_id, role, active')
        .eq('user_id', uid)
        .eq('active', true)
      const list = (rows ?? []) as Array<{ restaurant_id: string; role: Role }>
      const ids = list.map((r) => r.restaurant_id)
      const { data: rest } = ids.length ? await sb.from('restaurants').select('id, name').in('id', ids) : { data: [] }
      const names = new Map(((rest ?? []) as Array<{ id: string; name: string }>).map((r) => [r.id, r.name]))
      if (cancel) return
      setMembers(list.map((r) => ({ restaurantId: r.restaurant_id, role: r.role, name: names.get(r.restaurant_id) ?? 'Restaurante' })))
      setLoading(false)
    })()
    return () => {
      cancel = true
    }
  }, [sb, uid])

  const setCurrent = useCallback((id: string) => {
    setChosen(id)
    guardarEscolha(id)
  }, [])

  const logout = useCallback(async () => {
    await sb?.auth.signOut()
    setUser(null)
    setMembers([])
  }, [sb])

  const value = useMemo<SessionValue>(() => {
    const m = members.find((x) => x.restaurantId === chosen) ?? members[0]
    return { loading, user, members, current: m ? { restaurantId: m.restaurantId, role: m.role } : null, setCurrent, logout }
  }, [loading, user, members, chosen, setCurrent, logout])

  return <Ctx.Provider value={value}>{children}</Ctx.Provider>
}
