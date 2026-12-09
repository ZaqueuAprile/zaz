import { useEffect, useRef } from 'react'
import { garantirRecorrencias } from '../fin/api'
import { mesAtual, PADRAO_FUSO } from '../fin/mes'
import { useFinAcesso } from '../fin/useFinAcesso'
import { useSession } from '../lib/session-context'
import { getSupabase } from '../lib/supabase'

const ABAS = [
  { id: 'lancar', label: 'Lançar' },
  { id: 'livro', label: 'Livro caixa' },
  { id: 'vendas', label: 'Vendas' },
  { id: 'painel', label: 'Painel' },
  { id: 'dre', label: 'DRE' },
  { id: 'fluxo', label: 'Fluxo de caixa' },
  { id: 'socios', label: 'Sócios' },
  { id: 'cardapio', label: 'Cardápio' },
  { id: 'configurar', label: 'Configurar' },
] as const

async function fusoDoRestaurante(rid: string): Promise<string> {
  try {
    const r = await getSupabase()?.from('restaurants').select('timezone').eq('id', rid)
    const tz = (r?.data as Array<{ timezone?: string }> | null | undefined)?.[0]?.timezone
    return tz || PADRAO_FUSO
  } catch {
    return PADRAO_FUSO
  }
}

export default function Financeiro({ aba }: { aba?: string }) {
  const { current } = useSession()
  const rid = current?.restaurantId ?? null
  const acesso = useFinAcesso(rid, current?.role ?? null)
  const feitos = useRef(new Set<string>())

  useEffect(() => {
    if (!rid || !acesso.ver) return
    let vivo = true
    void (async () => {
      const mes = mesAtual(await fusoDoRestaurante(rid))
      const chave = `${rid}:${mes}`
      if (vivo && !feitos.current.has(chave)) {
        feitos.current.add(chave)
        await garantirRecorrencias(rid, mes)
      }
    })()
    return () => {
      vivo = false
    }
  }, [rid, acesso.ver])

  if (acesso.carregando) return <p className="muted">Carregando...</p>
  if (!acesso.ver)
    return (
      <>
        <div className="head"><h1>Financeiro</h1></div>
        <p className="muted">O financeiro não foi liberado para a sua função. Fale com a dona.</p>
      </>
    )

  const abas = ABAS.filter((a) => (a.id === 'socios' ? acesso.socios : a.id === 'configurar' ? acesso.admin : true))
  const ativa = abas.find((a) => a.id === aba) ?? abas.find((a) => a.id === 'painel')!
  return (
    <>
      <div className="head"><h1>Financeiro</h1></div>
      <nav className="fin-tabs" aria-label="Seções do financeiro">
        {abas.map((a) => (
          <a key={a.id} href={`#/financeiro/${a.id}`} aria-current={a.id === ativa.id ? 'page' : undefined}>{a.label}</a>
        ))}
      </nav>
      <section aria-label={ativa.label}><p className="muted">Em construção</p></section>
    </>
  )
}
