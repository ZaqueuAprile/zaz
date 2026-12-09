import { beforeEach, describe, expect, it, vi } from 'vitest'
import fixture from './fixtures/uazapi-grupo.json'
import type { Leitura } from './leitura.ts'
import { handleFinBotWebhook } from './processar.ts'
import { FakeFinBotStore, type FinBotDeps } from './store.ts'

const RID = 'rest-1'
const JID = '120363000000000001@g.us'

const leitura = (extra: Partial<Leitura> = {}): Leitura => ({
  financeiro: true, kind: 'saida', amountCents: 12345, data: '2026-12-05', vencimento: null, pago: true,
  fornecedor: 'Peixaria Sol', descricao: 'Peixe', forma: 'pix', ...extra,
})

let store: FakeFinBotStore
let promessas: Promise<unknown>[]
let ler: ReturnType<typeof vi.fn>
let downloadMedia: ReturnType<typeof vi.fn>
let react: ReturnType<typeof vi.fn>
let log: ReturnType<typeof vi.fn>
let deps: FinBotDeps

beforeEach(() => {
  store = new FakeFinBotStore()
  store.grupos.set(JID, { restaurantId: RID, active: true })
  store.restaurantes.set(RID, { timezone: 'America/Bahia' })
  store.contas = [{ id: 'peixe', dreGroup: 'cmv', partner: false, active: true, level: 'folha' }]
  store.aliases = new Map([['peixaria sol', 'peixe']])
  promessas = []
  ler = vi.fn(async () => leitura())
  downloadMedia = vi.fn(async () => ({ bytes: new Uint8Array([1, 2, 3]), mimetype: 'image/jpeg' }))
  react = vi.fn(async () => {})
  log = vi.fn()
  deps = {
    store, uazapi: { downloadMedia, react } as FinBotDeps['uazapi'], ler: ler as FinBotDeps['ler'],
    now: () => new Date('2026-12-09T15:00:00Z'), waitUntil: (p) => { promessas.push(p) }, log: log as FinBotDeps['log'],
  }
})

async function rodar(body: unknown) {
  await handleFinBotWebhook(body, deps)
  await Promise.all(promessas)
}

const msg = () => store.mensagens[0]

describe('handleFinBotWebhook', () => {
  it('imagem num grupo ligado vira a_conferir com comprovante, conta sugerida e reação ✅', async () => {
    await rodar(fixture.imagem)
    expect(store.lancamentos).toHaveLength(1)
    const e = store.lancamentos[0]
    expect(e).toMatchObject({
      restaurantId: RID, kind: 'saida', amountCents: 12345, supplier: 'Peixaria Sol', description: 'Peixe',
      accountId: 'peixe', competenceOn: '2026-12-05', paidOn: '2026-12-05', dueOn: null, paymentMethod: 'pix',
      status: 'a_conferir', origin: 'bot', receiptPath: `${RID}/bot/3EB0IMG0001.jpg`,
    })
    expect(store.uploads.get(`${RID}/bot/3EB0IMG0001.jpg`)?.mimetype).toBe('image/jpeg')
    expect(msg()).toMatchObject({ status: 'lancada', entryId: e.id, mediaPath: `${RID}/bot/3EB0IMG0001.jpg` })
    expect(msg().processedAt).not.toBeNull()
    expect(react).toHaveBeenCalledWith(JID, '3EB0IMG0001', '✅')
    expect(ler.mock.calls[0][0]).toMatchObject({ texto: 'Pix do fornecedor', hoje: '2026-12-09' })
  })

  it('boleto a pagar: sem paid_on e com due_on', async () => {
    ler.mockResolvedValue(leitura({ pago: false, vencimento: '2026-12-20', forma: 'boleto' }))
    await rodar(fixture.imagem)
    expect(store.lancamentos[0]).toMatchObject({ paidOn: null, dueOn: '2026-12-20', paymentMethod: 'boleto' })
  })

  it('descrição cai para o fornecedor e depois para o texto padrão', async () => {
    ler.mockResolvedValue(leitura({ descricao: '' }))
    await rodar(fixture.imagem)
    expect(store.lancamentos[0].description).toBe('Peixaria Sol')
    store.mensagens = []; store.lancamentos = []
    ler.mockResolvedValue(leitura({ descricao: '', fornecedor: null }))
    await rodar({ ...fixture.imagem, message: { ...fixture.imagem.message, messageid: 'OUTRA' } })
    expect(store.lancamentos[0].description).toBe('Comprovante do WhatsApp')
  })

  it('pdf usa a extensão pdf', async () => {
    downloadMedia.mockResolvedValue({ bytes: new Uint8Array([1]), mimetype: 'application/pdf' })
    await rodar(fixture.pdf)
    expect(store.lancamentos[0].receiptPath).toBe(`${RID}/bot/${fixture.pdf.message.messageid}.pdf`)
  })

  it('mesmo webhook duas vezes → um registro e um lançamento', async () => {
    await rodar(fixture.imagem)
    await rodar(fixture.imagem)
    expect(store.mensagens).toHaveLength(1)
    expect(store.lancamentos).toHaveLength(1)
    expect(ler).toHaveBeenCalledTimes(1)
  })

  it('grupo desconhecido é registrado e nada é lido', async () => {
    store.grupos.clear()
    await rodar(fixture.imagem)
    expect(store.grupos.get(JID)).toMatchObject({ restaurantId: null, active: false, name: 'Comprovantes Centro' })
    expect(store.mensagens).toHaveLength(0)
    expect(downloadMedia).not.toHaveBeenCalled()
    expect(ler).not.toHaveBeenCalled()
  })

  it('grupo sem restaurante não é lido', async () => {
    store.grupos.set(JID, { restaurantId: null, active: true })
    await rodar(fixture.imagem)
    expect(store.mensagens).toHaveLength(0)
    expect(ler).not.toHaveBeenCalled()
  })

  it('grupo inativo não é lido', async () => {
    store.grupos.set(JID, { restaurantId: RID, active: false })
    await rodar(fixture.imagem)
    expect(store.mensagens).toHaveLength(0)
    expect(ler).not.toHaveBeenCalled()
  })

  it('mensagem do próprio número, áudio e texto sem cara de pagamento não geram registro', async () => {
    await rodar(fixture.doProprioNumero)
    await rodar(fixture.audio)
    await rodar({ ...fixture.texto, message: { ...fixture.texto.message, messageid: 'CONVERSA', text: 'bom dia pessoal' } })
    await rodar(fixture.privado)
    expect(store.mensagens).toHaveLength(0)
    expect(ler).not.toHaveBeenCalled()
    expect(react).not.toHaveBeenCalled()
  })

  it('texto com cara de pagamento vira lançamento sem comprovante', async () => {
    const body = { ...fixture.texto, message: { ...fixture.texto.message, text: 'pago o gás R$ 120,50 no pix' } }
    ler.mockResolvedValue(leitura({ amountCents: 12050, fornecedor: 'Gás', descricao: 'Gás' }))
    await rodar(body)
    expect(downloadMedia).not.toHaveBeenCalled()
    expect(ler.mock.calls[0][0].media).toBeUndefined()
    expect(ler.mock.calls[0][0].texto).toBe('pago o gás R$ 120,50 no pix')
    expect(store.lancamentos[0]).toMatchObject({ receiptPath: null, amountCents: 12050 })
    expect(msg()).toMatchObject({ kind: 'texto', status: 'lancada', mediaPath: null })
    expect(react).toHaveBeenCalledWith(JID, fixture.texto.message.messageid, '✅')
  })

  it('leitor diz que não é financeiro → ignorada, sem lançamento, sem reação', async () => {
    ler.mockResolvedValue(leitura({ financeiro: false }))
    await rodar(fixture.imagem)
    expect(msg().status).toBe('ignorada')
    expect(msg().processedAt).not.toBeNull()
    expect(store.lancamentos).toHaveLength(0)
    expect(react).not.toHaveBeenCalled()
  })

  const semMime = (corpo: typeof fixture.imagem) =>
    ({ ...corpo, message: { ...corpo.message, content: { ...corpo.message.content, mimetype: '' } } })

  it('arquivo que não é imagem nem pdf aceito → erro e reação ❓ (não ignorada)', async () => {
    downloadMedia.mockResolvedValue({ bytes: new Uint8Array([0x47, 0x49, 0x46, 0x38]), mimetype: 'image/gif' })
    await rodar(semMime(fixture.imagem))
    expect(msg()).toMatchObject({ status: 'erro', error: 'Não consegui ler o comprovante.' })
    expect(ler).not.toHaveBeenCalled()
    expect(store.uploads.size).toBe(0)
    expect(react).toHaveBeenCalledWith(JID, '3EB0IMG0001', '❓')
  })

  it('download sem mimetype usa o do webhook', async () => {
    downloadMedia.mockResolvedValue({ bytes: new Uint8Array([1, 2, 3]), mimetype: '' })
    await rodar(fixture.pdf)
    expect(msg()).toMatchObject({ status: 'lancada', mediaPath: `${RID}/bot/${fixture.pdf.message.messageid}.pdf` })
    expect(ler.mock.calls[0][0].media.mimetype).toBe('application/pdf')
  })

  it('sem mimetype no download nem no webhook: reconhece jpeg, png, webp e pdf pelos bytes', async () => {
    const casos: Array<[number[], string, string]> = [
      [[0xff, 0xd8, 0xff, 0xe0, 0], 'image/jpeg', 'jpg'],
      [[0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a], 'image/png', 'png'],
      [[0x52, 0x49, 0x46, 0x46, 1, 2, 3, 4, 0x57, 0x45, 0x42, 0x50], 'image/webp', 'webp'],
      [[0x25, 0x50, 0x44, 0x46, 0x2d], 'application/pdf', 'pdf'],
    ]
    for (const [bytes, mime, ext] of casos) {
      store.mensagens = []; store.lancamentos = []; ler.mockClear()
      downloadMedia.mockResolvedValue({ bytes: new Uint8Array(bytes), mimetype: '' })
      await rodar(semMime(fixture.imagem))
      expect(msg()).toMatchObject({ status: 'lancada', mediaPath: `${RID}/bot/3EB0IMG0001.${ext}` })
      expect(ler.mock.calls[0][0].media.mimetype).toBe(mime)
    }
  })

  it('sem mimetype e bytes irreconhecíveis → erro e ❓', async () => {
    downloadMedia.mockResolvedValue({ bytes: new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]), mimetype: '' })
    await rodar(semMime(fixture.imagem))
    expect(msg()).toMatchObject({ status: 'erro', error: 'Não consegui ler o comprovante.' })
    expect(ler).not.toHaveBeenCalled()
    expect(react).toHaveBeenCalledWith(JID, '3EB0IMG0001', '❓')
  })

  it('id da mensagem vira um nome de arquivo seguro', async () => {
    await rodar({ ...fixture.imagem, message: { ...fixture.imagem.message, messageid: 'AB/../C:D E' } })
    expect(msg().mediaPath).toBe(`${RID}/bot/AB_.._C_D_E.jpg`)
    expect(store.uploads.has(`${RID}/bot/AB_.._C_D_E.jpg`)).toBe(true)
  })

  it('mensagem anterior à ligação do grupo não gera registro', async () => {
    store.grupos.set(JID, { restaurantId: RID, active: true, linkedAt: new Date('2026-01-01T00:00:00Z') })
    await rodar(fixture.imagem) // 2025-11-20
    expect(store.mensagens).toHaveLength(0)
    expect(downloadMedia).not.toHaveBeenCalled()
    const depois = { ...fixture.imagem, message: { ...fixture.imagem.message, messageTimestamp: Date.parse('2026-01-02T00:00:00Z') } }
    await rodar(depois)
    expect(store.mensagens).toHaveLength(1)
  })

  it('grupo conhecido sem nome recebe o nome da mensagem; com nome, não muda', async () => {
    store.grupos.set(JID, { restaurantId: null, active: false, name: '' })
    await rodar(fixture.imagem)
    expect(store.grupos.get(JID)).toMatchObject({ restaurantId: null, name: 'Comprovantes Centro' })
    const registrar = vi.spyOn(store, 'registerGroup')
    await rodar({ ...fixture.imagem, message: { ...fixture.imagem.message, groupName: 'Outro nome' } })
    expect(registrar).not.toHaveBeenCalled()
    expect(store.grupos.get(JID)?.name).toBe('Comprovantes Centro')
  })

  it('grupo ligado sem nome também recebe o nome e a mensagem segue', async () => {
    store.grupos.set(JID, { restaurantId: RID, active: true, name: '' })
    await rodar(fixture.imagem)
    expect(store.grupos.get(JID)).toMatchObject({ restaurantId: RID, active: true, name: 'Comprovantes Centro' })
    expect(msg().status).toBe('lancada')
  })

  it('mimetype com parâmetros é aceito', async () => {
    downloadMedia.mockResolvedValue({ bytes: new Uint8Array([1]), mimetype: 'image/png; charset=binary' })
    await rodar(fixture.imagem)
    expect(msg().mediaPath).toBe(`${RID}/bot/3EB0IMG0001.png`)
    expect(ler.mock.calls[0][0].media.mimetype).toBe('image/png')
    expect(msg().status).toBe('lancada')
  })

  it("mês fechado → erro 'Mês fechado.' e reação ❓", async () => {
    store.fecharMes(RID, '2026-12')
    await rodar(fixture.imagem)
    expect(msg()).toMatchObject({ status: 'erro', error: 'Mês fechado.' })
    expect(msg().mediaPath).not.toBeNull()
    expect(msg().processedAt).not.toBeNull()
    expect(react).toHaveBeenCalledWith(JID, '3EB0IMG0001', '❓')
  })

  it('download falha → erro', async () => {
    downloadMedia.mockRejectedValue(new Error('timeout'))
    await rodar(fixture.imagem)
    expect(msg()).toMatchObject({ status: 'erro', error: 'Não consegui baixar o arquivo.' })
    expect(ler).not.toHaveBeenCalled()
    expect(react).toHaveBeenCalledWith(JID, '3EB0IMG0001', '❓')
  })

  it('imagem acima de 5 MB → erro; pdf de 6 MB passa', async () => {
    downloadMedia.mockResolvedValue({ bytes: new Uint8Array(5 * 1024 * 1024 + 1), mimetype: 'image/jpeg' })
    await rodar(fixture.imagem)
    expect(msg()).toMatchObject({ status: 'erro', error: 'Arquivo grande demais.' })
    expect(ler).not.toHaveBeenCalled()
    store.mensagens = []
    downloadMedia.mockResolvedValue({ bytes: new Uint8Array(6 * 1024 * 1024), mimetype: 'application/pdf' })
    await rodar(fixture.pdf)
    expect(msg().status).toBe('lancada')
  })

  it('arquivo de 11 MB → erro sem chamar o leitor', async () => {
    downloadMedia.mockResolvedValue({ bytes: new Uint8Array(11 * 1024 * 1024), mimetype: 'image/jpeg' })
    await rodar(fixture.imagem)
    expect(msg()).toMatchObject({ status: 'erro', error: 'Arquivo grande demais.' })
    expect(ler).not.toHaveBeenCalled()
    expect(react).toHaveBeenCalledWith(JID, '3EB0IMG0001', '❓')
  })

  it('leitor lança → erro, e o arquivo já está salvo', async () => {
    ler.mockRejectedValue(new Error('api'))
    await rodar(fixture.imagem)
    expect(msg()).toMatchObject({ status: 'erro', error: 'Não consegui ler o comprovante.', mediaPath: `${RID}/bot/3EB0IMG0001.jpg` })
    expect(store.uploads.has(`${RID}/bot/3EB0IMG0001.jpg`)).toBe(true)
    expect(react).toHaveBeenCalledWith(JID, '3EB0IMG0001', '❓')
  })

  it('valor nulo → erro', async () => {
    ler.mockResolvedValue(leitura({ amountCents: null }))
    await rodar(fixture.imagem)
    expect(msg()).toMatchObject({ status: 'erro', error: 'Não consegui ler o valor.' })
    expect(store.lancamentos).toHaveLength(0)
    expect(react).toHaveBeenCalledWith(JID, '3EB0IMG0001', '❓')
  })

  it('exceção inesperada vira erro e nunca deixa a mensagem recebida', async () => {
    store.insertEntry = async () => { throw new Error('banco fora') }
    await rodar(fixture.imagem)
    expect(msg()).toMatchObject({ status: 'erro', error: 'Não consegui ler o comprovante.' })
    expect(msg().processedAt).not.toBeNull()
    expect(react).toHaveBeenCalledWith(JID, '3EB0IMG0001', '❓')
  })

  it('falha ao gravar lancada depois do insert: não vira erro e reage ✅', async () => {
    const orig = store.updateMessage.bind(store)
    store.updateMessage = async (id, patch) => {
      if (patch.status === 'lancada') throw new Error('db')
      return orig(id, patch)
    }
    await rodar(fixture.imagem)
    expect(store.lancamentos).toHaveLength(1)
    expect(msg().status).toBe('recebida')
    expect(react).toHaveBeenCalledWith(JID, '3EB0IMG0001', '✅')
    expect(log).toHaveBeenCalledWith('registrar_lancada_falhou', expect.any(Object))
  })

  it('duplicado: lança e grava duplicate_of', async () => {
    await rodar(fixture.imagem)
    const primeiro = store.lancamentos[0].id
    await rodar({ ...fixture.imagem, message: { ...fixture.imagem.message, messageid: 'SEGUNDA' } })
    expect(store.lancamentos).toHaveLength(2)
    expect(store.mensagens[1]).toMatchObject({ status: 'lancada', duplicateOf: primeiro, entryId: store.lancamentos[1].id })
  })

  it('data nula usa o dia da mensagem no fuso do restaurante', async () => {
    ler.mockResolvedValue(leitura({ data: null, pago: true }))
    const body = { ...fixture.imagem, message: { ...fixture.imagem.message, messageTimestamp: Date.parse('2026-12-10T01:00:00Z') } }
    await rodar(body)
    expect(store.lancamentos[0].competenceOn).toBe('2026-12-09')
    expect(store.lancamentos[0].paidOn).toBe('2026-12-09')
  })

  it('reação que falha não muda o status lancada', async () => {
    react.mockRejectedValue(new Error('uazapi fora'))
    await rodar(fixture.imagem)
    expect(msg().status).toBe('lancada')
    expect(log).toHaveBeenCalledWith('react_falhou', expect.any(Object))
  })

  it('o log não carrega o texto da mensagem', async () => {
    ler.mockRejectedValue(new Error('api'))
    await rodar(fixture.imagem)
    expect(JSON.stringify(log.mock.calls)).not.toContain('Pix do fornecedor')
  })
})
