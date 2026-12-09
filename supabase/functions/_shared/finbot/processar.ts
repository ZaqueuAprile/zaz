// Processamento das mensagens de grupo do bot de comprovantes (spec: "Ordem dentro da função").
import { parseGroupMessage, type GroupMessage } from './mensagem.ts'
import { pareceSerPagamento } from './leitura.ts'
import { sugerirContaBot } from './conta.ts'
import type { FinBotDeps } from './store.ts'

const LIMITE_BYTES = 10 * 1024 * 1024
const FUSO_PADRAO = 'America/Bahia'
const EXTENSOES: Record<string, string> = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
  'application/pdf': 'pdf',
}

/** Dia (AAAA-MM-DD) de um instante no fuso do restaurante. */
function diaNoFuso(data: Date, timeZone: string): string {
  const fmt = (tz: string) => new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(data)
  try {
    return fmt(timeZone)
  } catch {
    return fmt(FUSO_PADRAO)
  }
}

export async function handleFinBotWebhook(body: unknown, deps: FinBotDeps): Promise<void> {
  const { store } = deps
  const m = parseGroupMessage(body)
  if (!m || m.fromMe) return

  const grupo = await store.group(m.groupJid)
  if (!grupo) {
    await store.registerGroup(m.groupJid, m.groupName)
    return
  }
  if (!grupo.restaurantId || !grupo.active) return

  if (m.kind === 'outro') return
  if (m.kind === 'texto' && !pareceSerPagamento(m.text)) return

  const id = await store.insertMessage({
    externalId: m.externalId,
    groupJid: m.groupJid,
    restaurantId: grupo.restaurantId,
    senderPhone: m.senderPhone,
    senderName: m.senderName,
    kind: m.kind,
    text: m.text,
  })
  if (id === null) return

  deps.waitUntil(processar(m, id, grupo.restaurantId, deps))
}

class ErroMensagem extends Error {}

async function processar(m: GroupMessage, id: string, restaurantId: string, deps: FinBotDeps): Promise<void> {
  const { store, log } = deps
  try {
    await lancar(m, id, restaurantId, deps)
  } catch (e) {
    const erro = e instanceof ErroMensagem ? e.message : 'Não consegui ler o comprovante.'
    if (!(e instanceof ErroMensagem)) log('processar_falhou', { id, externalId: m.externalId, erro: e instanceof Error ? e.name : 'desconhecido' })
    try {
      await store.updateMessage(id, { status: 'erro', error: erro })
    } catch (e2) {
      log('registrar_erro_falhou', { id, erro: e2 instanceof Error ? e2.name : 'desconhecido' })
    }
    await reagirNaMensagem(m, '❓', deps)
  }
}

async function reagirNaMensagem(m: GroupMessage, emoji: string, deps: FinBotDeps): Promise<void> {
  try {
    await deps.uazapi.react(m.groupJid, m.externalId, emoji)
  } catch (e) {
    deps.log('react_falhou', { externalId: m.externalId, erro: e instanceof Error ? e.name : 'desconhecido' })
  }
}

async function lancar(m: GroupMessage, id: string, restaurantId: string, deps: FinBotDeps): Promise<void> {
  const { store } = deps
  const restaurante = await store.restaurant(restaurantId)
  if (!restaurante) deps.log('restaurante_sem_fuso', { restaurantId })
  const fuso = restaurante?.timezone ?? FUSO_PADRAO

  let media: { bytes: Uint8Array; mimetype: string } | undefined
  let entrada: { bytes: Uint8Array; mimetype: string } | undefined
  let receiptPath: string | null = null
  if (m.kind !== 'texto') {
    try {
      media = await deps.uazapi.downloadMedia(m.externalId)
    } catch {
      throw new ErroMensagem('Não consegui baixar o arquivo.')
    }
    if (media.bytes.length > LIMITE_BYTES) throw new ErroMensagem('Arquivo grande demais.')
    const mimetype = media.mimetype.toLowerCase().split(';')[0].trim()
    const ext = EXTENSOES[mimetype]
    if (!ext) {
      await store.updateMessage(id, { status: 'ignorada' })
      return
    }
    entrada = { bytes: media.bytes, mimetype }
    receiptPath = `${restaurantId}/bot/${m.externalId}.${ext}`
    await store.uploadReceipt(receiptPath, media.bytes, mimetype)
    await store.updateMessage(id, { mediaPath: receiptPath })
  }

  let leitura
  try {
    leitura = await deps.ler({ media: entrada, texto: m.text, hoje: diaNoFuso(deps.now(), fuso) })
  } catch {
    throw new ErroMensagem('Não consegui ler o comprovante.')
  }
  if (!leitura.financeiro) {
    await store.updateMessage(id, { status: 'ignorada' })
    return
  }
  if (leitura.amountCents === null) throw new ErroMensagem('Não consegui ler o valor.')

  const data = leitura.data ?? diaNoFuso(m.at, fuso)
  const descricao = leitura.descricao || leitura.fornecedor || 'Comprovante do WhatsApp'
  const { contas, aliases, historico } = await store.classificacao(restaurantId)
  const accountId = sugerirContaBot({ fornecedor: leitura.fornecedor, descricao, kind: leitura.kind, aliases, historico, contas })
  const duplicateOf = await store.findDuplicate({ restaurantId, kind: leitura.kind, amountCents: leitura.amountCents, data })

  const r = await store.insertEntry({
    restaurantId,
    kind: leitura.kind,
    amountCents: leitura.amountCents,
    description: descricao,
    supplier: leitura.fornecedor,
    accountId,
    competenceOn: data,
    dueOn: leitura.vencimento,
    paidOn: leitura.pago ? data : null,
    paymentMethod: leitura.forma,
    receiptPath,
    status: 'a_conferir',
    origin: 'bot',
  })
  if ('erro' in r) {
    if (r.erro === 'mes_fechado') throw new ErroMensagem('Mês fechado.')
    deps.log('insert_lancamento_falhou', { id, restaurantId, detalhe: r.detalhe ?? null })
    throw new Error('insert falhou')
  }

  try {
    await store.updateMessage(id, { status: 'lancada', error: null, entryId: r.id, duplicateOf })
  } catch (e) {
    deps.log('registrar_lancada_falhou', { id, entryId: r.id, erro: e instanceof Error ? e.name : 'desconhecido' })
  }
  await reagirNaMensagem(m, '✅', deps)
}
