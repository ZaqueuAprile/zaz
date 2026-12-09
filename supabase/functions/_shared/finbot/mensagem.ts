// Mensagem de grupo da uazapi, para o bot de comprovantes.
// Campos assumidos pela uazapi v2; confirmar com uma captura real (fixtures/uazapi-grupo.json).
import { digits, isObj, str } from '../bot/uazapi.ts'

export interface GroupMessage {
  instance: string
  externalId: string
  groupJid: string
  groupName: string
  senderPhone: string
  senderName: string
  fromMe: boolean
  kind: 'imagem' | 'pdf' | 'texto' | 'outro'
  mimetype: string
  text: string // texto ou legenda
  at: Date
}

const TEXT_TYPES = new Set(['conversation', 'extendedtextmessage', 'text'])

// null: não é evento de mensagem, não é grupo, ou é status.
export function parseGroupMessage(body: unknown): GroupMessage | null {
  if (!isObj(body) || str(body.EventType).toLowerCase() !== 'messages' || !isObj(body.message)) return null
  const m = body.message
  const chat = isObj(body.chat) ? body.chat : {}
  const groupJid = str(m.chatid)
  const externalId = str(m.messageid) || str(m.id)
  if (!groupJid.endsWith('@g.us') || !externalId) return null

  const content = isObj(m.content) ? m.content : {}
  const type = str(m.messageType).toLowerCase()
  const mimetype = str(content.mimetype) || str(m.mimetype)
  const caption = str(m.text).trim() || str(content.caption).trim()

  let kind: GroupMessage['kind'] = 'outro'
  if (type === 'imagemessage') kind = 'imagem'
  else if (type === 'documentmessage' && mimetype.toLowerCase().split(';')[0].trim() === 'application/pdf') kind = 'pdf'
  else if (TEXT_TYPES.has(type) && caption) kind = 'texto'

  const ts = typeof m.messageTimestamp === 'number' ? m.messageTimestamp : Date.now()
  return {
    instance: str(body.instanceName),
    externalId,
    groupJid,
    groupName: str(m.groupName) || str(chat.name),
    senderPhone: digits(str(m.sender)),
    senderName: str(m.senderName),
    fromMe: m.fromMe === true,
    kind,
    mimetype,
    text: caption,
    at: new Date(ts < 1e12 ? ts * 1000 : ts),
  }
}
