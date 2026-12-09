import type { User } from '@supabase/supabase-js'
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import type { Role } from './can'
import { consumirTipoAuth } from './authFragment'
import { Ctx, type SessionValue } from './session-context'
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

type Estado = 'carregando' | 'ok' | 'erro'

export function SessionProvider({ children }: { children: ReactNode }) {
  const sb = getSupabase()
  const [authReady, setAuthReady] = useState(!sb)
  const [user, setUser] = useState<User | null>(null)
  const [members, setMembers] = useState<SessionValue['members']>([])
  const [estado, setEstado] = useState<Estado>('carregando')
  const [precisaNovaSenha, setPrecisaNovaSenha] = useState(false)
  const [chosen, setChosen] = useState<string | null>(lerEscolha)
  const uid = user?.id
  const uidRef = useRef(uid)

  const carregar = useCallback(
    async (modo: 'inicial' | 'manual' | 'silencioso') => {
      const silencioso = modo === 'silencioso'
      if (!sb || !uid) return
      if (modo === 'manual') setEstado('carregando')
      try {
        const { data: rows, error } = await sb
          .from('members_public')
          .select('restaurant_id, role, active')
          .eq('user_id', uid)
          .eq('active', true)
        if (error) throw error
        const list = (rows ?? []) as Array<{ restaurant_id: string; role: Role }>
        const ids = list.map((r) => r.restaurant_id)
        let names = new Map<string, string>()
        if (ids.length) {
          const { data: rest, error: e2 } = await sb.from('restaurants').select('id, name').in('id', ids)
          if (e2) throw e2
          names = new Map(((rest ?? []) as Array<{ id: string; name: string }>).map((r) => [r.id, r.name]))
        }
        if (uidRef.current !== uid) return
        setMembers(list.map((r) => ({ restaurantId: r.restaurant_id, role: r.role, name: names.get(r.restaurant_id) ?? 'Restaurante' })))
        setEstado('ok')
      } catch {
        // Numa atualização em segundo plano, mantém o que já se sabe.
        if (!silencioso && uidRef.current === uid) setEstado('erro')
      }
    },
    [sb, uid],
  )
  const carregarRef = useRef(carregar)
  useEffect(() => {
    carregarRef.current = carregar
    uidRef.current = uid
  }, [carregar, uid])

  useEffect(() => {
    if (!sb) return
    const { data } = sb.auth.onAuthStateChange((evento, session) => {
      setUser(session?.user ?? null)
      setAuthReady(true)
      if (!session) {
        setMembers([])
        setEstado('carregando')
        setPrecisaNovaSenha(false)
        return
      }
      if (evento === 'PASSWORD_RECOVERY' || ((evento === 'SIGNED_IN' || evento === 'INITIAL_SESSION') && consumirTipoAuth())) {
        setPrecisaNovaSenha(true)
        location.hash = '#/nova-senha'
      }
      if (evento === 'TOKEN_REFRESHED') setTimeout(() => void carregarRef.current('silencioso'), 0)
    })
    return () => data.subscription.unsubscribe()
  }, [sb])

  useEffect(() => {
    if (uid) queueMicrotask(() => void carregar('inicial'))
  }, [uid, carregar])

  useEffect(() => {
    if (!uid) return
    const f = () => void carregarRef.current('silencioso')
    addEventListener('focus', f)
    return () => removeEventListener('focus', f)
  }, [uid])

  const setCurrent = useCallback((id: string) => {
    setChosen(id)
    guardarEscolha(id)
  }, [])

  const logout = useCallback(async () => {
    await sb?.auth.signOut()
    setUser(null)
    setMembers([])
    setEstado('carregando')
    setPrecisaNovaSenha(false)
  }, [sb])

  const reload = useCallback(() => void carregar('manual'), [carregar])

  const value = useMemo<SessionValue>(() => {
    const m = members.find((x) => x.restaurantId === chosen) ?? members[0]
    return {
      loading: !authReady || (user !== null && estado === 'carregando'),
      error: user !== null && estado === 'erro',
      reload,
      precisaNovaSenha,
      senhaDefinida: () => setPrecisaNovaSenha(false),
      user,
      members,
      current: m ? { restaurantId: m.restaurantId, role: m.role } : null,
      setCurrent,
      logout,
    }
  }, [authReady, estado, precisaNovaSenha, user, members, chosen, setCurrent, logout, reload])

  return <Ctx.Provider value={value}>{children}</Ctx.Provider>
}
