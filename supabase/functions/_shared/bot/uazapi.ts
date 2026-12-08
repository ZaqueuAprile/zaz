// Tudo o que depende do formato da uazapi fica neste arquivo.
// Formato assumido pela uazapi v2; confirmar com uma captura real (fixtures/uazapi-message.json).
import type { IncomingMessage } from './types.ts'

const TEXT_TYPES = new Set(['conversation', 'extendedtextmessage', 'text'])
const MEDIA_TYPES = new Set([
  'audiomessage', 'imagemessage', 'videomessage', 'stickermessage', 'documentmessage', 'ptvmessage',
])

type Obj = Record<string, unknown>
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null
const str = (v: unknown) => (typeof v === 'string' ? v : '')

function digits(jid: string): string {
  return jid.split('@')[0].split(':')[0].replace(/\D/g, '')
}

export function parseWebhook(body: unknown): IncomingMessage | null {
  if (!isObj(body) || str(body.EventType).toLowerCase() !== 'messages' || !isObj(body.message)) return null
  const m = body.message
  const chatid = str(m.chatid)
  const externalId = str(m.messageid) || str(m.id)
  if (!chatid || !externalId) return null
  const type = str(m.messageType).toLowerCase()
  const text = str(m.text).trim()
  const kind: IncomingMessage['kind'] = TEXT_TYPES.has(type) && text
    ? 'text'
    : MEDIA_TYPES.has(type) ? 'media' : text ? 'text' : 'other'
  const ts = typeof m.messageTimestamp === 'number' ? m.messageTimestamp : Date.now()
  return {
    instance: str(body.instanceName),
    externalId,
    phone: digits(chatid),
    fromMe: m.fromMe === true,
    sentByApi: m.wasSentByApi === true,
    isGroup: m.isGroup === true || chatid.endsWith('@g.us'),
    isStatus: chatid.startsWith('status@') || chatid.endsWith('@broadcast'),
    kind,
    text: kind === 'text' ? text : '',
    senderName: str(m.senderName) || undefined,
    at: new Date(ts < 1e12 ? ts * 1000 : ts),
  }
}

export interface UazapiClient {
  sendText(to: string, text: string): Promise<void>
  sendTyping(to: string, ms: number): Promise<void>
  markRead(messageIds: string[]): Promise<void>
  instanceStatus(): Promise<'connected' | 'disconnected' | 'connecting'>
  connect(): Promise<{ status: 'connected' | 'connecting'; qrcode?: string }>
}

export function createUazapiClient(baseUrl: string, instanceToken: string, fetchFn: typeof fetch = fetch): UazapiClient {
  const base = baseUrl.replace(/\/+$/, '')
  async function call(method: 'GET' | 'POST', path: string, body?: Obj): Promise<unknown> {
    const res = await fetchFn(base + path, {
      method,
      headers: { 'Content-Type': 'application/json', token: instanceToken },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(10_000),
    })
    if (!res.ok) throw new Error(`uazapi ${path} respondeu ${res.status}`)
    return await res.json().catch(() => ({}))
  }
  const post = async (path: string, body: Obj) => { await call('POST', path, body) }
  // A uazapi pode devolver o estado na raiz ou dentro de `instance`.
  const inner = (v: unknown): Obj => (isObj(v) && isObj(v.instance) ? v.instance : isObj(v) ? v : {})
  return {
    sendText: (to, text) => post('/send/text', { number: to, text }),
    sendTyping: (to, ms) => post('/message/presence', { number: to, presence: 'composing', delay: ms }),
    // Rotas assumidas da uazapi v2; confirmar com a documentação da instância.
    markRead: (ids) => post('/message/markread', { id: ids }),
    async instanceStatus() {
      const s = str(inner(await call('GET', '/instance/status')).status).toLowerCase()
      return s === 'connected' || s === 'connecting' ? s : 'disconnected'
    },
    async connect() {
      const i = inner(await call('POST', '/instance/connect', {}))
      const qrcode = str(i.qrcode) || undefined
      return { status: str(i.status).toLowerCase() === 'connected' ? 'connected' : 'connecting', qrcode }
    },
  }
}
