// Shim mínimo do Deno só para checar tipos das entradas das Edge Functions com tsc (não vai para o deploy).
// Uso: npx tsc -p supabase/tsconfig.edge.json
declare namespace Deno {
  const env: { get(key: string): string | undefined }
  function serve(handler: (req: Request) => Response | Promise<Response>): unknown
}
declare const EdgeRuntime: { waitUntil(p: Promise<unknown>): void }
