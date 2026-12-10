import { useEffect, useSyncExternalStore } from 'react'
import { salvamento as padrao, type Salvamento } from '../lib/salvamento'

const hora = (d: Date) => d.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })

/** Selo fixo no canto: "Salvando…", "Salvo às 14:32" ou "Não foi salvo". Some até a primeira gravação. */
export default function IndicadorSalvo({ salvamento = padrao }: { salvamento?: Salvamento }) {
  const e = useSyncExternalStore(salvamento.assinar, salvamento.estado)
  useEffect(() => {
    if (!e.pendentes) return
    const segurar = (ev: BeforeUnloadEvent) => ev.preventDefault()
    addEventListener('beforeunload', segurar)
    return () => removeEventListener('beforeunload', segurar)
  }, [e.pendentes])
  if (!e.pendentes && !e.erro && !e.ultimo) return null
  const [tom, texto] = e.pendentes
    ? ['salvando', 'Salvando…']
    : e.erro
      ? ['erro', 'Não foi salvo. Confira a conexão e tente de novo.']
      : ['ok', `Salvo às ${hora(e.ultimo!)}`]
  return (
    <div className={`selo-salvo ${tom}`} role="status" aria-live="polite">
      <span className="ponto" aria-hidden="true" />{texto}
    </div>
  )
}
