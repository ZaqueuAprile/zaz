import { useEffect, useState } from 'react'
import type { Role } from '../lib/can'
import { getSupabase } from '../lib/supabase'

export interface FinAcesso { carregando: boolean; ver: boolean; admin: boolean; socios: boolean }

const NADA = { ver: false, admin: false, socios: false }
const TUDO = { ver: true, admin: true, socios: true }

interface Resolvido { chave: string; acesso: typeof NADA }

/** Quem pode ver o financeiro: dona e suporte sempre; gerente conforme a liberação (rpc fin_access). */
export function useFinAcesso(restaurantId: string | null, role: Role | null): FinAcesso {
  const [res, setRes] = useState<Resolvido | null>(null)
  const chave = `${restaurantId}:${role}`
  const consulta = role === 'gerente' && !!restaurantId

  useEffect(() => {
    if (!consulta) return
    let vivo = true
    const sb = getSupabase()
    const fim = (acesso: typeof NADA) => vivo && setRes({ chave, acesso })
    if (!sb) {
      fim(NADA)
      return
    }
    Promise.resolve(sb.rpc('fin_access', { rid: restaurantId }))
      .then(({ data, error }) => {
        const l = (Array.isArray(data) ? data[0] : data) as Partial<typeof NADA> | null | undefined
        fim(error || !l ? NADA : { ver: !!l.ver, admin: !!l.admin, socios: !!l.socios })
      })
      .catch(() => fim(NADA))
    return () => {
      vivo = false
    }
  }, [consulta, chave, restaurantId])

  if (role === 'dona' || role === 'suporte') return { carregando: false, ...TUDO }
  if (!consulta) return { carregando: false, ...NADA }
  if (res?.chave !== chave) return { carregando: true, ...NADA }
  return { carregando: false, ...res.acesso }
}
