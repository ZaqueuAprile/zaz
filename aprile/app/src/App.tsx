import { useEffect, useState, type ReactNode } from 'react'
import { can, ROLE_LABEL, type Action } from './lib/can'
import { MODULOS_ATIVOS } from './lib/modulos'
import { SessionProvider } from './lib/session'
import { useSession } from './lib/session-context'
import { supabaseConfig } from './lib/supabase'
import Entrar from './pages/Entrar'
import NovaSenha from './pages/NovaSenha'
import logo from '../../logo.png'
import Equipe from './pages/Equipe'
import Financeiro from './pages/Financeiro'
import Inicio from './pages/Inicio'
import IndicadorSalvo from './components/IndicadorSalvo'
import { useFinAcesso } from './fin/useFinAcesso'

interface Rota { id: string; label: string; icon: string; acao?: Action }
const ROTAS: Rota[] = [
  { id: 'inicio', label: 'Início', icon: 'M3 11l9-8 9 8v9a1 1 0 0 1-1 1h-5v-6H9v6H4a1 1 0 0 1-1-1z' },
  { id: 'reservas', label: 'Reservas', icon: 'M4 5h16v15H4zM4 10h16M9 3v4M15 3v4', acao: 'ver_reservas' },
  { id: 'bot', label: 'Bot', icon: 'M4 5h16v11H9l-5 4z', acao: 'ver_bot' },
  { id: 'equipe', label: 'Equipe', icon: 'M16 20v-2a4 4 0 0 0-4-4H7a4 4 0 0 0-4 4v2M9.5 10a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7M21 20v-2a4 4 0 0 0-3-3.9', acao: 'ver_equipe' },
  { id: 'financeiro', label: 'Financeiro', icon: 'M4 19V5M4 19h16M8 15v-4M12 15V8M16 15v-6', acao: 'ver_financeiro' },
]

function useHash(): string {
  const [h, setH] = useState(() => location.hash.replace(/^#\/?/, ''))
  useEffect(() => {
    const f = () => setH(location.hash.replace(/^#\/?/, ''))
    addEventListener('hashchange', f)
    return () => removeEventListener('hashchange', f)
  }, [])
  return h
}

function ir(id: string) {
  location.hash = `#/${id}`
}

function Aviso({ titulo, children }: { titulo: string; children: ReactNode }) {
  return (
    <div className="login">
      <div className="card">
        <h1>{titulo}</h1>
        <div className="muted">{children}</div>
      </div>
    </div>
  )
}

function Icone({ d }: { d: string }) {
  return <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={d} /></svg>
}

function Casca({ rota, aba, params }: { rota: string; aba?: string; params: string[] }) {
  const { members, current, setCurrent, logout } = useSession()
  const role = current?.role ?? null
  const fin = useFinAcesso(current?.restaurantId ?? null, role)
  const gerente = role === 'gerente'
  const visiveis = ROTAS.filter(
    (r) =>
      MODULOS_ATIVOS.includes(r.id) &&
      (!r.acao || can(role, r.acao)) &&
      !(r.id === 'financeiro' && gerente && (fin.carregando || !fin.ver)),
  )
  const ativa = visiveis.find((r) => r.id === rota)
  const aguardando = rota === 'financeiro' && gerente && fin.carregando
  useEffect(() => {
    if (!ativa && !aguardando) ir('inicio')
  }, [ativa, aguardando])

  const pagina = aguardando ? <p className="muted">Carregando...</p> : ativa?.id === 'equipe' ? <Equipe /> : ativa?.id === 'financeiro' ? <Financeiro aba={aba} acesso={fin} params={params} /> : <Inicio />
  return (
    <div className="app">
      <aside className="side">
        <div className="brand">
          <img src={logo} alt="" width="38" />
          <div><b>Hub Aprile</b><small>{role ? ROLE_LABEL[role] : ''}</small></div>
        </div>
        {members.length > 1 && (
          <select className="switch" aria-label="Restaurante" value={current?.restaurantId} onChange={(e) => setCurrent(e.target.value)}>
            {members.map((m) => <option key={m.restaurantId} value={m.restaurantId}>{m.name}</option>)}
          </select>
        )}
        {visiveis.map((r) => (
          <a key={r.id} className="nav" href={`#/${r.id}`} aria-current={ativa?.id === r.id ? 'page' : undefined}><Icone d={r.icon} />{r.label}</a>
        ))}
        <button type="button" className="nav sair" onClick={() => void logout()}>Sair</button>
      </aside>
      <main>
        {members.length > 1 && (
          <select className="switch mobile-only" aria-label="Restaurante" value={current?.restaurantId} onChange={(e) => setCurrent(e.target.value)}>
            {members.map((m) => <option key={m.restaurantId} value={m.restaurantId}>{m.name}</option>)}
          </select>
        )}
        {pagina}
        <IndicadorSalvo />
      </main>
      <nav className="bottom" style={{ ['--n' as string]: visiveis.length + 1 }}>
        {visiveis.map((r) => (
          <a key={r.id} href={`#/${r.id}`} aria-current={ativa?.id === r.id ? 'page' : undefined}><Icone d={r.icon} />{r.label}</a>
        ))}
        <button type="button" onClick={() => void logout()}><Icone d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4M16 17l5-5-5-5M21 12H9" />Sair</button>
      </nav>
    </div>
  )
}

function Rotas() {
  const hash = useHash()
  const { loading, error, reload, precisaNovaSenha, senhaDefinida, user, members, logout } = useSession()
  const [rota, aba, ...params] = hash.split('/')

  useEffect(() => {
    if (loading) return
    if (!user && rota !== 'entrar') ir('entrar')
    else if (user && rota === 'entrar') ir('inicio')
  }, [loading, user, rota])

  if (user && precisaNovaSenha) return <NovaSenha onSalva={senhaDefinida} />
  if (loading) return <Aviso titulo="Carregando">Um instante...</Aviso>
  if (!user) return <Entrar onEntrou={() => ir('inicio')} />
  if (rota === 'nova-senha') return <NovaSenha onSalva={senhaDefinida} />
  if (error)
    return (
      <Aviso titulo="Não foi possível carregar">
        <p>Houve uma falha ao buscar seus restaurantes. Verifique a conexão.</p>
        <button type="button" className="btn" onClick={reload}>Tentar de novo</button>
      </Aviso>
    )
  if (!members.length)
    return (
      <Aviso titulo="Sem acesso">
        <p>Sua conta não tem nenhum restaurante ativo. Fale com quem administra a equipe.</p>
        <button type="button" className="btn" onClick={() => void logout()}>Sair</button>
      </Aviso>
    )
  return <Casca rota={rota} aba={aba} params={params} />
}

export default function App() {
  if (!supabaseConfig())
    return (
      <Aviso titulo="App não configurado">
        Faltam as variáveis VITE_SUPABASE_URL e VITE_SUPABASE_ANON_KEY no build.
      </Aviso>
    )
  return (
    <SessionProvider>
      <Rotas />
    </SessionProvider>
  )
}
