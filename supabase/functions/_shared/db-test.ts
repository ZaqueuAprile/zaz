// Banco Postgres em memória (PGlite) para testar migrações e RLS.
// Só para testes: o stub de `auth` imita o que o Supabase já tem e não faz parte das migrações.
import { PGlite } from '@electric-sql/pglite'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

const MIGRATIONS = join(import.meta.dirname, '..', '..', 'migrations')

const AUTH_STUB = `
create schema auth;
create table auth.users (id uuid primary key, email text);
create function auth.uid() returns uuid language sql stable as $$
  select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid
$$;
create role anon nologin;
create role authenticated nologin;
create role service_role nologin;
grant usage on schema auth to anon, authenticated;
grant usage on schema public to anon, authenticated, service_role;
-- Como no Supabase: tabelas novas do schema public já nascem com privilégios; quem filtra é o RLS.
alter default privileges in schema public grant select, insert, update, delete on tables to anon, authenticated, service_role;
`

export async function createTestDb(): Promise<{ db: PGlite; as(userId: string | null): Promise<void> }> {
  const db = new PGlite()
  await db.exec(AUTH_STUB)
  for (const f of readdirSync(MIGRATIONS).filter((x) => x.endsWith('.sql')).sort()) {
    await db.exec(readFileSync(join(MIGRATIONS, f), 'utf8'))
  }
  return {
    db,
    // Passa a agir como o usuário (role authenticated) ou, com null, como anônimo (role anon).
    async as(userId) {
      await db.exec('reset role')
      await db.query(`select set_config('request.jwt.claim.sub', $1, false)`, [userId ?? ''])
      await db.exec(userId ? 'set role authenticated' : 'set role anon')
    },
  }
}
