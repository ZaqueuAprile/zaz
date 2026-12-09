// Porta de acesso aos dados da busca na SEFAZ (fin_nfe_sync e certificados) + implementação em memória para os testes.
import { FakeNfeStore } from './store.ts'

export interface RestauranteSync {
  restaurantId: string
  cnpj: string
  uf: string
  timezone: string
  pfxCifrado: string
  senhaCifrada: string
}

export interface EstadoSync {
  ultNsu: string
  maxNsu: string
  ultimaEm: Date | null
  proximaEm: Date | null
  ultimoStatus: string | null
  ultimoErro: string | null
  notasUltima: number
}

export const NSU_ZERO = '000000000000000'

export interface SyncStore {
  /** Restaurantes com certificado cadastrado (e o que precisa para consultar). */
  restaurantesComCertificado(): Promise<RestauranteSync[]>
  lerSync(restaurantId: string): Promise<EstadoSync | null>
  /** Upsert parcial: só os campos informados mudam (linha nova nasce com os padrões). */
  gravarSync(restaurantId: string, campos: Partial<EstadoSync>): Promise<void>
}

export class FakeSyncStore extends FakeNfeStore implements SyncStore {
  restaurantes_cert: RestauranteSync[] = []
  sync = new Map<string, EstadoSync>()

  async restaurantesComCertificado() {
    return this.restaurantes_cert
  }

  async lerSync(restaurantId: string) {
    const s = this.sync.get(restaurantId)
    return s ? { ...s } : null
  }

  async gravarSync(restaurantId: string, campos: Partial<EstadoSync>) {
    const base: EstadoSync = this.sync.get(restaurantId) ?? {
      ultNsu: NSU_ZERO, maxNsu: NSU_ZERO, ultimaEm: null, proximaEm: null, ultimoStatus: null, ultimoErro: null, notasUltima: 0,
    }
    this.sync.set(restaurantId, { ...base, ...campos })
  }
}
