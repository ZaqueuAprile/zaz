import { ROLE_LABEL } from '../lib/can'
import { useSession } from '../lib/session-context'

export default function Inicio() {
  const { members, current } = useSession()
  const m = members.find((x) => x.restaurantId === current?.restaurantId)
  return (
    <>
      <div className="head">
        <div>
          <h1>Olá{m ? `, ${m.name}` : ''}</h1>
          <p>{current ? `Você entrou como ${ROLE_LABEL[current.role]}.` : ''}</p>
        </div>
      </div>
      <p className="muted">O resumo do dia aparece aqui em breve.</p>
    </>
  )
}
