import { describe, expect, it } from 'vitest'
import fixture from './fixtures/uazapi-grupo.json'
import { parseGroupMessage } from './mensagem.ts'

describe('parseGroupMessage', () => {
  it('lê imagem com legenda', () => {
    const m = parseGroupMessage(fixture.imagem)!
    expect(m.kind).toBe('imagem')
    expect(m.mimetype).toBe('image/jpeg')
    expect(m.text).toBe('Pix do fornecedor')
    expect(m.groupJid).toBe('120363000000000001@g.us')
    expect(m.groupName).toBe('Comprovantes Centro')
    expect(m.senderPhone).toBe('5573999990000')
    expect(m.senderName).toBe('Maria')
    expect(m.instance).toBe('rest-centro')
    expect(m.externalId).toBe('3EB0IMG0001')
    expect(m.fromMe).toBe(false)
    expect(m.at).toBeInstanceOf(Date)
  })

  it('lê pdf e usa a legenda do conteúdo', () => {
    const m = parseGroupMessage(fixture.pdf)!
    expect(m.kind).toBe('pdf')
    expect(m.mimetype).toBe('application/pdf')
    expect(m.text).toBe('Boleto luz')
  })

  it('lê texto', () => {
    const m = parseGroupMessage(fixture.texto)!
    expect(m.kind).toBe('texto')
    expect(m.text).toBe('pago o gás')
  })

  it('classifica áudio e documento não-pdf como outro', () => {
    expect(parseGroupMessage(fixture.audio)!.kind).toBe('outro')
    expect(parseGroupMessage(fixture.docx)!.kind).toBe('outro')
  })

  it('marca mensagem do próprio número', () => {
    expect(parseGroupMessage(fixture.doProprioNumero)!.fromMe).toBe(true)
  })

  it('ignora conversa privada, status e o que não é mensagem', () => {
    expect(parseGroupMessage(fixture.privado)).toBeNull()
    expect(parseGroupMessage(fixture.status)).toBeNull()
    expect(parseGroupMessage({ EventType: 'connection' })).toBeNull()
    expect(parseGroupMessage(null)).toBeNull()
  })
})
