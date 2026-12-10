// Indicador global de gravação: toda escrita no banco (tabela, rpc que grava, função que grava) passa por aqui,
// para o app mostrar "Salvando…", "Salvo às HH:MM" ou "Não foi salvo" sem cada tela ter de avisar.

export interface EstadoSalvamento {
  pendentes: number
  erro: boolean
  ultimo: Date | null
}

export interface Salvamento {
  estado(): EstadoSalvamento
  /** Começa uma gravação; chame o retorno com true (gravou) ou false (falhou). */
  iniciar(): (ok: boolean) => void
  assinar(fn: () => void): () => void
}

/** rpcs que gravam; as demais são consultas (ou, como fin_ensure_recurring, rodam sozinhas ao abrir a tela). */
const RPC_GRAVA = new Set([
  'fin_bot_dismiss', 'fin_bot_link_group', 'fin_bot_unlink_group', 'fin_close_month', 'fin_reopen_month',
  'fin_ligar_item', 'fin_nfe_dismiss_alert', 'fin_salvar_receita', 'fin_set_cnpj',
  'fin_saipos_periodo', 'fin_saipos_pagamentos', 'fin_saipos_itens',
])
const FUNCAO_GRAVA = new Set(['fin-nfe-xml', 'fin-nfe-certificado', 'staff-admin'])
const ESCRITA = new Set(['POST', 'PATCH', 'PUT', 'DELETE'])

export function ehGravacao(url: string, metodo: string): boolean {
  if (!ESCRITA.has(metodo.toUpperCase())) return false
  let caminho: string
  try {
    caminho = new URL(url).pathname
  } catch {
    return false
  }
  const rpc = /\/rest\/v1\/rpc\/([^/]+)$/.exec(caminho)
  if (rpc) return RPC_GRAVA.has(rpc[1])
  if (caminho.includes('/rest/v1/')) return true
  const fn = /\/functions\/v1\/([^/]+)$/.exec(caminho)
  return fn ? FUNCAO_GRAVA.has(fn[1]) : false
}

export function criarSalvamento(agora: () => Date = () => new Date()): Salvamento {
  let estado: EstadoSalvamento = { pendentes: 0, erro: false, ultimo: null }
  const ouvintes = new Set<() => void>()
  const mudar = (novo: EstadoSalvamento) => {
    estado = novo
    for (const f of ouvintes) f()
  }
  return {
    estado: () => estado,
    iniciar() {
      mudar({ ...estado, pendentes: estado.pendentes + 1 })
      let feito = false
      return (ok) => {
        if (feito) return
        feito = true
        const pendentes = Math.max(0, estado.pendentes - 1)
        mudar(ok ? { pendentes, erro: false, ultimo: agora() } : { ...estado, pendentes, erro: true })
      }
    },
    assinar(fn) {
      ouvintes.add(fn)
      return () => ouvintes.delete(fn)
    },
  }
}

/** fetch que avisa o Salvamento quando a requisição é uma gravação. */
export function fetchComSalvamento(base: typeof fetch, s: Salvamento): typeof fetch {
  return async (entrada, init) => {
    const url = typeof entrada === 'string' ? entrada : entrada instanceof URL ? entrada.href : entrada.url
    const metodo = init?.method ?? (entrada instanceof Request ? entrada.method : 'GET')
    if (!ehGravacao(url, metodo)) return base(entrada, init)
    const fim = s.iniciar()
    try {
      const r = await base(entrada, init)
      fim(r.ok)
      return r
    } catch (e) {
      fim(false)
      throw e
    }
  }
}

/** O do app (um só, ligado ao cliente do Supabase). */
export const salvamento = criarSalvamento()
