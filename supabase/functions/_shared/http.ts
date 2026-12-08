// Casca HTTP das Edge Functions do Hub: CORS para a origem do app, corpo JSON e resposta JSON.
export type HttpResult = { status: number; body: unknown }

/** Erro com status HTTP e código para o app (ex.: 409 email_exists). */
export class HttpError extends Error {
  readonly status: number
  readonly code: string
  constructor(status: number, code: string) {
    super(code)
    this.status = status
    this.code = code
  }
}

export function corsHeaders(origin: string | undefined): Record<string, string> {
  return {
    'Access-Control-Allow-Origin': origin || '*',
    'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    Vary: 'Origin',
  }
}

/** Responde o preflight, aceita só POST com JSON e entrega o corpo ao handler. */
export async function serveJson(
  req: Request,
  origin: string | undefined,
  handle: (body: unknown) => Promise<HttpResult>,
): Promise<Response> {
  const headers = corsHeaders(origin)
  const reply = (status: number, body: unknown) => Response.json(body, { status, headers })
  if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers })
  if (req.method !== 'POST') return reply(405, { error: 'method_not_allowed' })
  let body: unknown
  try {
    body = await req.json()
  } catch {
    return reply(400, { error: 'invalid_json' })
  }
  try {
    const r = await handle(body)
    return reply(r.status, r.body)
  } catch (e) {
    if (e instanceof HttpError) return reply(e.status, { error: e.code })
    console.error(JSON.stringify({ event: 'unhandled', error: String(e) }))
    return reply(500, { error: 'internal' })
  }
}
