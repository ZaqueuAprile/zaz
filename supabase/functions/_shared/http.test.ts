import { describe, expect, it, vi } from 'vitest'
import { HttpError, serveJson } from './http.ts'

const post = (body: string, method = 'POST') => new Request('https://x.test/f', { method, body: method === 'POST' ? body : undefined })

describe('serveJson', () => {
  it('OPTIONS responde o preflight com a origem do app', async () => {
    const res = await serveJson(post('', 'OPTIONS'), 'https://hub.example', vi.fn())
    expect(res.status).toBe(204)
    expect(res.headers.get('access-control-allow-origin')).toBe('https://hub.example')
    expect(res.headers.get('access-control-allow-headers')).toMatch(/authorization/)
    expect(res.headers.get('access-control-allow-methods')).toMatch(/POST/)
  })

  it('sem HUB_ORIGIN usa *', async () => {
    const res = await serveJson(post('{}'), undefined, async () => ({ status: 200, body: { ok: true } }))
    expect(res.headers.get('access-control-allow-origin')).toBe('*')
    expect(await res.json()).toEqual({ ok: true })
  })

  it('método errado -> 405; JSON inválido -> 400', async () => {
    const h = vi.fn()
    expect((await serveJson(post('', 'GET'), 'o', h)).status).toBe(405)
    const bad = await serveJson(post('{'), 'o', h)
    expect(bad.status).toBe(400)
    expect(await bad.json()).toEqual({ error: 'invalid_json' })
    expect(h).not.toHaveBeenCalled()
  })

  it('passa o corpo ao handler e responde JSON com o status dele', async () => {
    const res = await serveJson(post('{"a":1}'), 'o', async (b) => ({ status: 201, body: { got: b } }))
    expect(res.status).toBe(201)
    expect(res.headers.get('content-type')).toMatch(/application\/json/)
    expect(await res.json()).toEqual({ got: { a: 1 } })
  })

  it('HttpError vira o status dele; outro erro vira 500 internal', async () => {
    const e1 = await serveJson(post('{}'), 'o', async () => { throw new HttpError(409, 'email_exists') })
    expect(e1.status).toBe(409)
    expect(await e1.json()).toEqual({ error: 'email_exists' })
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    const e2 = await serveJson(post('{}'), 'o', async () => { throw new Error('segredo') })
    expect(e2.status).toBe(500)
    expect(await e2.json()).toEqual({ error: 'internal' })
    expect(e2.headers.get('access-control-allow-origin')).toBe('o')
    log.mockRestore()
  })
})
