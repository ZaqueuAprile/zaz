// Leitura do comprovante: filtro de texto, chamada ao Claude (ferramenta forçada) e validação da saída.
import type Anthropic from '@anthropic-ai/sdk'
import { ANTHROPIC_OPTIONS } from '../bot/brain.ts'

export type Forma = 'pix' | 'dinheiro' | 'boleto' | 'cartao_pj' | 'debito' | 'transferencia'
const FORMAS: readonly string[] = ['pix', 'dinheiro', 'boleto', 'cartao_pj', 'debito', 'transferencia']

export interface Leitura {
  financeiro: boolean
  kind: 'entrada' | 'saida'
  amountCents: number | null
  data: string | null
  vencimento: string | null
  pago: boolean
  fornecedor: string | null
  descricao: string
  forma: Forma | null
}

const SEM_ACENTO = /[̀-ͯ]/g
const VALOR = /r\$\s*\d|\d,\d{2}(?!\d)/
const PALAVRAS = /\b(pago|paguei|pix|boleto|vence|venc|nota|nf|transferencia|deposito|recebido|entrada)\b/

/** Texto de grupo com cara de pagamento: tem valor em dinheiro e uma palavra de pagamento. */
export function pareceSerPagamento(texto: string): boolean {
  const t = texto.toLowerCase().normalize('NFD').replace(SEM_ACENTO, '')
  return VALOR.test(t) && PALAVRAS.test(t)
}

export const LEITURA_TOOL: Anthropic.Tool = {
  name: 'registrar_leitura',
  description: 'Registra o que foi lido do comprovante, boleto, nota ou recibo.',
  input_schema: {
    type: 'object',
    properties: {
      e_financeiro: { type: 'boolean', description: 'Falso para foto que não é comprovante, boleto, nota ou recibo.' },
      tipo: { type: 'string', enum: ['saida', 'entrada'], description: 'Entrada só quando o restaurante recebe (ex.: Pix recebido).' },
      valor_centavos: { type: ['integer', 'null'], description: 'Valor total pago ou a pagar, em centavos (R$ 12,34 = 1234).' },
      data: { type: ['string', 'null'], description: 'AAAA-MM-DD: data do pagamento, ou da emissão se não houver.' },
      vencimento: { type: ['string', 'null'], description: 'AAAA-MM-DD: boletos e notas a prazo.' },
      pago: { type: 'boolean', description: 'Comprovante = pago; boleto ou nota sem comprovante = a pagar.' },
      fornecedor: { type: ['string', 'null'], description: 'Nome de quem recebe (ou de quem paga, numa entrada).' },
      descricao: { type: 'string', description: 'O que foi comprado, curto, se der para ver.' },
      forma: { type: ['string', 'null'], enum: [...FORMAS, null], description: 'Forma de pagamento.' },
    },
    required: ['e_financeiro', 'tipo', 'valor_centavos', 'data', 'vencimento', 'pago', 'fornecedor', 'descricao', 'forma'],
  },
}

const DIA_MS = 86_400_000
const MAX_DIAS = 400

function dataValida(v: unknown, hoje: string): string | null {
  if (typeof v !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(v)) return null
  const t = Date.parse(`${v}T00:00:00Z`)
  if (Number.isNaN(t) || new Date(t).toISOString().slice(0, 10) !== v) return null
  const dias = Math.abs(t - Date.parse(`${hoje}T00:00:00Z`)) / DIA_MS
  return dias <= MAX_DIAS ? v : null
}

/** Nunca lança: campo inválido vira null. */
export function validarLeitura(raw: unknown, hoje: string): Leitura {
  const o = (typeof raw === 'object' && raw !== null ? raw : {}) as Record<string, unknown>
  const valor = typeof o.valor_centavos === 'number' && Number.isFinite(o.valor_centavos) ? Math.round(o.valor_centavos) : null
  const fornecedor = typeof o.fornecedor === 'string' ? o.fornecedor.trim() : ''
  return {
    financeiro: o.e_financeiro === true,
    kind: o.tipo === 'entrada' ? 'entrada' : 'saida',
    amountCents: valor !== null && valor > 0 && Number.isSafeInteger(valor) ? valor : null,
    data: dataValida(o.data, hoje),
    vencimento: dataValida(o.vencimento, hoje),
    pago: o.pago === true,
    fornecedor: fornecedor || null,
    descricao: typeof o.descricao === 'string' ? o.descricao.trim().slice(0, 140) : '',
    forma: typeof o.forma === 'string' && FORMAS.includes(o.forma) ? (o.forma as Forma) : null,
  }
}

export type Leitor = (input: {
  media?: { bytes: Uint8Array; mimetype: string }
  texto: string
  hoje: string
}) => Promise<Leitura>

/** Base64 que funciona em Deno e Node, em blocos para não estourar a pilha. */
function base64(bytes: Uint8Array): string {
  let bin = ''
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
  return btoa(bin)
}

function sistema(hoje: string): string {
  return [
    'Você lê comprovantes de pagamento, boletos, notas e recibos de um restaurante no Brasil e chama a ferramenta registrar_leitura.',
    `Hoje é ${hoje} (fuso do restaurante); use esta data para completar datas sem ano.`,
    'O valor vai em centavos inteiros. A legenda da mensagem, quando houver, é uma dica ("pago no pix", "vence dia 15").',
    'Se a imagem não for um documento financeiro, marque e_financeiro como falso.',
    'Na dúvida, deixe o campo nulo em vez de inventar.',
  ].join('\n')
}

export function criarLeitor(anthropic: Anthropic, model: string): Leitor {
  return async ({ media, texto, hoje }) => {
    const content: Anthropic.ContentBlockParam[] = []
    if (media) {
      const data = base64(media.bytes)
      content.push(media.mimetype === 'application/pdf'
        ? { type: 'document', source: { type: 'base64', media_type: 'application/pdf', data } }
        : { type: 'image', source: { type: 'base64', media_type: media.mimetype as 'image/jpeg', data } })
    }
    if (texto.trim()) content.push({ type: 'text', text: texto })
    if (content.length === 0) throw new Error('Nada para ler: sem mídia e sem texto')
    const response = await anthropic.messages.create({
      model,
      max_tokens: 1024,
      system: sistema(hoje),
      tools: [LEITURA_TOOL],
      tool_choice: { type: 'tool', name: 'registrar_leitura' },
      messages: [{ role: 'user', content }],
    }, ANTHROPIC_OPTIONS)
    const bloco = response.content.find((b) => b.type === 'tool_use')
    if (!bloco || bloco.type !== 'tool_use') throw new Error('IA não devolveu a leitura')
    return validarLeitura(bloco.input, hoje)
  }
}
