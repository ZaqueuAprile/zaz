import { describe, expect, it } from 'vitest'
import fixture from './fixtures/uazapi-message.json'
import { createUazapiClient, parseWebhook } from './uazapi.ts'

describe('parseWebhook', () => {
  it('lê uma mensagem de texto do cliente', () => {
    const m = parseWebhook(fixture.text)!
    expect(m.kind).toBe('text')
    expect(m.text).toBe('Vocês abrem hoje à noite?')
    expect(m.fromMe).toBe(false)
    expect(m.phone).toBe('5573999990000')
    expect(m.instance).toBe('rest-centro')
    expect(m.externalId).toBe('3EB0A1B2C3D4E5F6')
    expect(m.at).toBeInstanceOf(Date)
  })

  it('marca mensagem enviada pelo celular da casa', () => {
    const m = parseWebhook(fixture.fromPhone)!
    expect(m.fromMe).toBe(true)
    expect(m.sentByApi).toBe(false)
    expect(m.phone).toBe('5573999990000')
  })

  it('trata áudio como mídia sem texto', () => {
    const m = parseWebhook(fixture.audio)!
    expect(m.kind).toBe('media')
    expect(m.text).toBe('')
  })

  it('devolve null para o que não é mensagem', () => {
    expect(parseWebhook({})).toBeNull()
    expect(parseWebhook({ EventType: 'connection' })).toBeNull()
    expect(parseWebhook(null)).toBeNull()
  })
})

describe('createUazapiClient', () => {
  it('envia texto com o token da instância', async () => {
    const calls: { url: string; init: RequestInit }[] = []
    const fakeFetch = (async (url: string, init: RequestInit) => {
      calls.push({ url, init })
      return new Response('{}', { status: 200 })
    }) as unknown as typeof fetch
    await createUazapiClient('https://x.uazapi.com/', 'tok', fakeFetch).sendText('5573999990000', 'oi')
    expect(calls).toHaveLength(1)
    expect(calls[0].url).toBe('https://x.uazapi.com/send/text')
    expect((calls[0].init.headers as Record<string, string>).token).toBe('tok')
    expect(JSON.parse(calls[0].init.body as string)).toEqual({ number: '5573999990000', text: 'oi' })
  })

  it('falha quando a uazapi responde erro', async () => {
    const fakeFetch = (async () => new Response('x', { status: 500 })) as unknown as typeof fetch
    await expect(createUazapiClient('https://x.uazapi.com', 'tok', fakeFetch).sendText('1', 'oi')).rejects.toThrow()
  })
})

describe('timeout da uazapi', () => {
  it('envia com sinal de cancelamento', async () => {
    let signal: AbortSignal | undefined
    const fakeFetch = (async (_u: string, init: RequestInit) => {
      signal = init.signal ?? undefined
      return new Response('{}', { status: 200 })
    }) as unknown as typeof fetch
    await createUazapiClient('https://x.uazapi.com', 'tok', fakeFetch).sendText('1', 'oi')
    expect(signal).toBeInstanceOf(AbortSignal)
  })
})

describe('outros tipos', () => {
  it('reação vira kind other', () => {
    const m = parseWebhook({ ...fixture.text, message: { ...fixture.text.message, messageType: 'ReactionMessage', text: '' } })!
    expect(m.kind).toBe('other')
  })
})

describe('leitura e conexão', () => {
  const mk = (resp: unknown) => {
    const calls: { url: string; init: RequestInit }[] = []
    const f = (async (url: string, init: RequestInit) => {
      calls.push({ url, init })
      return new Response(JSON.stringify(resp), { status: 200 })
    }) as unknown as typeof fetch
    return { calls, c: createUazapiClient('https://x.uazapi.com', 'tok', f) }
  }
  it('markRead envia os ids', async () => {
    const { calls, c } = mk({})
    await c.markRead(['a', 'b'])
    expect(calls[0].url).toBe('https://x.uazapi.com/message/markread')
    expect(calls[0].init.method).toBe('POST')
    expect(JSON.parse(calls[0].init.body as string)).toEqual({ id: ['a', 'b'] })
  })
  it('instanceStatus lê o estado', async () => {
    const { calls, c } = mk({ instance: { status: 'connected' } })
    expect(await c.instanceStatus()).toBe('connected')
    expect(calls[0].url).toBe('https://x.uazapi.com/instance/status')
    expect(calls[0].init.method).toBe('GET')
    expect((calls[0].init.headers as Record<string, string>).token).toBe('tok')
  })
  it('instanceStatus desconhecido vira disconnected', async () => {
    expect(await mk({ status: 'xyz' }).c.instanceStatus()).toBe('disconnected')
  })
  it('connect devolve o qrcode', async () => {
    const { calls, c } = mk({ instance: { status: 'connecting', qrcode: 'data:image/png;base64,AAA' } })
    expect(await c.connect()).toEqual({ status: 'connecting', qrcode: 'data:image/png;base64,AAA' })
    expect(calls[0].url).toBe('https://x.uazapi.com/instance/connect')
    expect(calls[0].init.method).toBe('POST')
  })
})

describe('mídia e reação', () => {
  const b64 = btoa('conteudo-pdf')
  it('baixa a mídia decodificando o base64', async () => {
    const calls: { url: string; init: RequestInit }[] = []
    const fakeFetch = (async (url: string, init: RequestInit) => {
      calls.push({ url, init })
      return new Response(JSON.stringify({ base64Data: `data:application/pdf;base64,${b64}`, mimetype: 'application/pdf' }), { status: 200 })
    }) as unknown as typeof fetch
    const r = await createUazapiClient('https://x.uazapi.com', 'tok', fakeFetch).downloadMedia('MSG1')
    expect(calls[0].url).toBe('https://x.uazapi.com/message/download')
    expect(JSON.parse(calls[0].init.body as string)).toEqual({ id: 'MSG1', return_base64: true })
    expect(r.mimetype).toBe('application/pdf')
    expect(new TextDecoder().decode(r.bytes)).toBe('conteudo-pdf')
  })

  it('baixa pela fileURL quando não vem base64', async () => {
    const urls: string[] = []
    const fakeFetch = (async (url: string) => {
      urls.push(url)
      if (url.endsWith('/message/download')) {
        return new Response(JSON.stringify({ fileURL: 'https://files.example/a.png', mimetype: 'image/png' }), { status: 200 })
      }
      return new Response(new Uint8Array([1, 2, 3]), { status: 200 })
    }) as unknown as typeof fetch
    const r = await createUazapiClient('https://x.uazapi.com', 'tok', fakeFetch).downloadMedia('MSG2')
    expect(urls).toEqual(['https://x.uazapi.com/message/download', 'https://files.example/a.png'])
    expect(Array.from(r.bytes)).toEqual([1, 2, 3])
    expect(r.mimetype).toBe('image/png')
  })

  it('falha quando o download responde erro', async () => {
    const fakeFetch = (async () => new Response('x', { status: 500 })) as unknown as typeof fetch
    await expect(createUazapiClient('https://x.uazapi.com', 'tok', fakeFetch).downloadMedia('M')).rejects.toThrow()
  })

  it('reage com o token da instância', async () => {
    const calls: { url: string; init: RequestInit }[] = []
    const fakeFetch = (async (url: string, init: RequestInit) => {
      calls.push({ url, init })
      return new Response('{}', { status: 200 })
    }) as unknown as typeof fetch
    await createUazapiClient('https://x.uazapi.com', 'tok', fakeFetch).react('120@g.us', 'MSG3', '✅')
    expect(calls[0].url).toBe('https://x.uazapi.com/message/react')
    expect((calls[0].init.headers as Record<string, string>).token).toBe('tok')
    expect(JSON.parse(calls[0].init.body as string)).toEqual({ number: '120@g.us', id: 'MSG3', text: '✅' })
  })
})
