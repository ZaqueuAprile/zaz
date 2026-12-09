import { describe, expect, it } from 'vitest'
import { FakeSupabase } from '../fake-supabase.ts'
import { createSupabaseSyncStore } from './supabase-sync-store.ts'

const R = 'rest-1'

describe('createSupabaseSyncStore — ciência', () => {
  it('resumosSemCiencia: só resumo da sefaz sem ciencia_em, do mais antigo, até o limite', async () => {
    const db = new FakeSupabase()
    db.tables.fin_nfe = [
      { restaurant_id: R, chave: 'c3', situacao: 'resumo', origem: 'sefaz', ciencia_em: null, created_at: '2026-12-03' },
      { restaurant_id: R, chave: 'c1', situacao: 'resumo', origem: 'sefaz', ciencia_em: null, created_at: '2026-12-01' },
      { restaurant_id: R, chave: 'c2', situacao: 'resumo', origem: 'sefaz', ciencia_em: null, created_at: '2026-12-02' },
      { restaurant_id: R, chave: 'feita', situacao: 'resumo', origem: 'sefaz', ciencia_em: '2026-12-01T00:00:00Z', created_at: '2026-12-01' },
      { restaurant_id: R, chave: 'xml', situacao: 'resumo', origem: 'xml', ciencia_em: null, created_at: '2026-12-01' },
      { restaurant_id: R, chave: 'lancada', situacao: 'lancada', origem: 'sefaz', ciencia_em: null, created_at: '2026-12-01' },
      { restaurant_id: 'outro', chave: 'o', situacao: 'resumo', origem: 'sefaz', ciencia_em: null, created_at: '2026-12-01' },
    ]
    const store = createSupabaseSyncStore(db as never)
    expect(await store.resumosSemCiencia(R, 2)).toEqual(['c1', 'c2'])
  })

  it('marcarCiencia grava ciencia_em só nas chaves do restaurante; lista vazia não toca o banco', async () => {
    const db = new FakeSupabase()
    db.tables.fin_nfe = [
      { restaurant_id: R, chave: 'c1', ciencia_em: null },
      { restaurant_id: R, chave: 'c2', ciencia_em: null },
      { restaurant_id: 'outro', chave: 'c1', ciencia_em: null },
    ]
    const store = createSupabaseSyncStore(db as never)
    await store.marcarCiencia(R, [], new Date())
    expect(db.log).toHaveLength(0)
    await store.marcarCiencia(R, ['c1'], new Date('2026-12-09T15:00:00Z'))
    expect(db.tables.fin_nfe.map((n) => n.ciencia_em)).toEqual(['2026-12-09T15:00:00.000Z', null, null])
  })
})
