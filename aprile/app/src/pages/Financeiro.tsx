import { useCallback, useEffect, useRef, useState } from 'react'
import { contarConferir, garantirRecorrencias } from '../fin/api'
import { mesAtual, PADRAO_FUSO } from '../fin/mes'
import type { FinAcesso } from '../fin/useFinAcesso'
import Conferir from './fin/Conferir'
import Dre from './fin/Dre'
import Fluxo from './fin/Fluxo'
import Lancar from './fin/Lancar'
import LivroCaixa from './fin/LivroCaixa'
import Cardapio from './fin/Cardapio'
import Configurar from './fin/Configurar'
import Insumos from './fin/Insumos'
import Notas from './fin/Notas'
import Painel from './fin/Painel'
import Socios from './fin/Socios'
import Vendas from './fin/Vendas'
import { useSession } from '../lib/session-context'
import { getSupabase } from '../lib/supabase'

const ABAS = [
  { id: 'lancar', label: 'Lançar' },
  { id: 'livro', label: 'Livro caixa' },
  { id: 'conferir', label: 'Conferir' },
  { id: 'notas', label: 'Notas' },
  { id: 'vendas', label: 'Vendas' },
  { id: 'painel', label: 'Painel' },
  { id: 'dre', label: 'DRE' },
  { id: 'fluxo', label: 'Fluxo de caixa' },
  { id: 'socios', label: 'Sócios' },
  { id: 'cardapio', label: 'Cardápio' },
  { id: 'insumos', label: 'Insumos' },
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

export default function Financeiro({ aba, acesso, params = [] }: { aba?: string; acesso: FinAcesso; params?: string[] }) {
  const { current, members, user } = useSession()
  const nomeRestaurante = members?.find((m) => m.restaurantId === current?.restaurantId)?.name ?? ''
  const rid = current?.restaurantId ?? null
  const feitos = useRef(new Set<string>())
  const [carregado, setCarregado] = useState<{ rid: string; tz: string } | null>(null)
  const fuso = carregado && carregado.rid === rid ? carregado.tz : null
  const [pendentes, setPendentes] = useState<{ rid: string; n: number } | null>(null)
  const conferirAtivo = acesso.ver && acesso.admin
  const contagem = pendentes && pendentes.rid === rid ? pendentes.n : 0

  const atualizarContagem = useCallback(async () => {
    if (!rid) return
    const r = await contarConferir(rid)
    if (!r.error) setPendentes({ rid, n: r.data ?? 0 })
  }, [rid])

  useEffect(() => {
    if (conferirAtivo) void atualizarContagem()
  }, [conferirAtivo, atualizarContagem])

  useEffect(() => {
    if (!rid || !acesso.ver) return
    let vivo = true
    void (async () => {
      const tz = await fusoDoRestaurante(rid)
      if (vivo) setCarregado({ rid, tz })
      const mes = mesAtual(tz)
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

  const abas = ABAS.filter((a) => (a.id === 'socios' ? acesso.socios : a.id === 'configurar' || a.id === 'conferir' || a.id === 'notas' || a.id === 'insumos' ? acesso.admin : true))
  const ativa = abas.find((a) => a.id === aba) ?? abas.find((a) => a.id === 'painel')!
  return (
    <>
      <div className="head"><h1>Financeiro</h1></div>
      <nav className="fin-tabs" aria-label="Seções do financeiro">
        {abas.map((a) => (
          <a key={a.id} href={`#/financeiro/${a.id}`} aria-current={a.id === ativa.id ? 'page' : undefined}>{a.id === 'conferir' && contagem > 0 ? `${a.label} (${contagem})` : a.label}</a>
        ))}
      </nav>
      <section aria-label={ativa.label}>
        {(ativa.id === 'lancar' || ativa.id === 'livro' || ativa.id === 'conferir' || ativa.id === 'notas' || ativa.id === 'vendas' || ativa.id === 'painel' || ativa.id === 'dre' || ativa.id === 'fluxo' || ativa.id === 'cardapio' || ativa.id === 'insumos' || ativa.id === 'socios' || ativa.id === 'configurar') && rid ? (
          fuso ? (
            ativa.id === 'lancar' ? <Lancar key={rid} rid={rid} timezone={fuso} admin={acesso.admin} />
              : ativa.id === 'livro' ? <LivroCaixa key={`${rid}|${params.join('/')}`} rid={rid} timezone={fuso} admin={acesso.admin} mesInicial={params[0]} contaInicial={params[1]} />
              : ativa.id === 'conferir' ? <Conferir key={rid} rid={rid} timezone={fuso} userId={user?.id} onMudou={() => void atualizarContagem()} />
              : ativa.id === 'notas' ? <Notas key={`${rid}|${params.join('/')}`} rid={rid} timezone={fuso} notaInicial={params[0]} onMudou={() => void atualizarContagem()} />
              : ativa.id === 'vendas' ? <Vendas key={rid} rid={rid} timezone={fuso} admin={acesso.admin} nomeRestaurante={nomeRestaurante} />
              : ativa.id === 'dre' ? <Dre key={rid} rid={rid} timezone={fuso} semRetirada={current?.role === 'gerente'} admin={acesso.admin} nomeRestaurante={nomeRestaurante} />
              : ativa.id === 'fluxo' ? <Fluxo key={rid} rid={rid} timezone={fuso} semSocios={current?.role === 'gerente'} />
              : ativa.id === 'cardapio' ? <Cardapio key={rid} rid={rid} timezone={fuso} admin={acesso.admin} />
              : ativa.id === 'insumos' ? <Insumos key={rid} rid={rid} timezone={fuso} />
              : ativa.id === 'configurar' ? <Configurar key={rid} rid={rid} timezone={fuso} />
              : ativa.id === 'socios' ? <Socios key={rid} rid={rid} timezone={fuso} />
              : <Painel key={rid} rid={rid} timezone={fuso} semRetirada={current?.role === 'gerente'} />
          ) : <p className="muted">Carregando...</p>
        ) : <p className="muted">Em construção</p>}
      </section>
    </>
  )
}
