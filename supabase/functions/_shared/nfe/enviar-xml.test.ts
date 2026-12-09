import { describe, expect, it, vi } from 'vitest'
import { handleEnviarXml } from './enviar-xml.ts'
import { FakeNfeStore } from './store.ts'
import { readFileSync } from 'node:fs'

const R = '11111111-1111-4111-8111-111111111111'
const CNPJ_RESTAURANTE = '12345678000195'

function deps(admin = true) {
  const store = new FakeNfeStore()
  store.restaurantes.set(R, { cnpj: CNPJ_RESTAURANTE })
  const podeAdmin = vi.fn(async () => admin)
  const log = vi.fn()
  return { store, podeAdmin, log }
}

const lixo = '<foo/>'

describe('handleEnviarXml', () => {
  it('403 sem admin, sem importar nada', async () => {
    const d = deps(false)
    const r = await handleEnviarXml({ restaurantId: R, arquivos: [{ nome: 'a.xml', xml: lixo }] }, d)
    expect(r).toEqual({ status: 403, body: { error: 'forbidden' } })
    expect(d.podeAdmin).toHaveBeenCalledWith(R)
    expect(d.store.notas).toHaveLength(0)
  })

  it('400 para corpo inválido e para mais de 50 arquivos', async () => {
    const d = deps()
    expect((await handleEnviarXml(null, d)).status).toBe(400)
    expect((await handleEnviarXml({ restaurantId: 1, arquivos: [] }, d)).status).toBe(400)
    expect((await handleEnviarXml({ restaurantId: R, arquivos: [{ nome: 1, xml: 'x' }] }, d)).status).toBe(400)
    const muitos = Array.from({ length: 51 }, (_, i) => ({ nome: `${i}.xml`, xml: lixo }))
    expect((await handleEnviarXml({ restaurantId: R, arquivos: muitos }, d)).status).toBe(400)
    const ok = Array.from({ length: 50 }, (_, i) => ({ nome: `${i}.xml`, xml: lixo }))
    expect((await handleEnviarXml({ restaurantId: R, arquivos: ok }, d)).status).toBe(200)
  })

  it('devolve um texto por arquivo, na ordem, sem derrubar os outros', async () => {
    const d = deps()
    const grande = 'x'.repeat(1_000_001)
    const r = await handleEnviarXml({
      restaurantId: R,
      arquivos: [{ nome: 'a.xml', xml: lixo }, { nome: 'b.xml', xml: grande }, { nome: 'c.xml', xml: '<nfeProc' }],
    }, d)
    expect(r.status).toBe(200)
    expect(r.body).toEqual({
      resultados: [
        { nome: 'a.xml', texto: 'Não é uma NF-e' },
        { nome: 'b.xml', texto: 'Arquivo grande demais' },
        { nome: 'c.xml', texto: expect.any(String) },
      ],
    })
  })

  it('erro numa importação vira texto e só o nome do erro vai para o log', async () => {
    const d = deps()
    d.store.restaurante = async () => { throw new Error('segredo do banco') }
    const xml = readFileSync(new URL('./fixtures/pix-avista.xml', import.meta.url), 'utf8')
    const r = await handleEnviarXml({ restaurantId: R, arquivos: [{ nome: 'a.xml', xml }, { nome: 'b.xml', xml: lixo }] }, d)
    expect(r.body).toEqual({ resultados: [{ nome: 'a.xml', texto: 'Não foi possível importar' }, { nome: 'b.xml', texto: 'Não é uma NF-e' }] })
    expect(JSON.stringify(d.log.mock.calls)).not.toContain('segredo')
    expect(d.log).toHaveBeenCalledWith('nfe_xml_erro', { erro: 'Error' })
  })

  it('XML com duplicata de valor zero lança as outras parcelas', async () => {
    const d = deps()
    d.store.restaurantes.set(R, { cnpj: '12345678000199' })
    const xml = readFileSync(new URL('./fixtures/com-duplicatas.xml', import.meta.url), 'utf8').replace('<vDup>115.00</vDup>', '<vDup>0.00</vDup>')
    const r = await handleEnviarXml({ restaurantId: R, arquivos: [{ nome: 'z.xml', xml }] }, d)
    expect(r).toEqual({ status: 200, body: { resultados: [{ nome: 'z.xml', texto: 'Lançada (2 parcelas)' }] } })
  })
})
