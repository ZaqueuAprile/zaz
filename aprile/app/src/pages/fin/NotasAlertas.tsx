import type { Nota } from '../../fin/apiNfe'

export const MSG_ERRO_DISPENSAR = 'Não foi possível dispensar. Tente de novo.'

/** Alertas "Nota cancelada depois de aprovada", com Dispensar e link para o detalhe da nota. */
export default function NotasAlertas({ alertas, onDispensar, ocupado, erro }: {
  alertas: Nota[]
  onDispensar: (id: string) => void
  ocupado?: string | null
  erro?: string
}) {
  if (alertas.length === 0 && !erro) return null
  return (
    <div className="notas-alertas">
      {alertas.map((n) => (
        <div key={n.id} className="aviso" role="status">
          <span>{`Nota cancelada depois de aprovada: NF ${n.numero ?? 's/n'} de ${n.emitente_nome ?? 'fornecedor'}`}</span>
          <div className="acoes">
            <a href={`#/financeiro/notas/${n.id}`}>Ver nota</a>
            <button type="button" className="btn-line" disabled={ocupado === n.id} onClick={() => onDispensar(n.id)}>Dispensar</button>
          </div>
        </div>
      ))}
      {erro && <p className="erro" role="alert">{erro}</p>}
    </div>
  )
}
