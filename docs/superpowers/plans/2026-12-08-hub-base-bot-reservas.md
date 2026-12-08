# Hub Aprile (base, bot e reservas) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Hub de verdade com login por restaurante, equipe com funções, aba do bot do WhatsApp e reservas de mesa confirmadas pelo bot dentro da lotação.

**Architecture:** O mesmo Supabase do bot guarda tudo, com RLS por restaurante. Regras críticas (lotação, permissões, PIN) ficam no banco (funções SQL) ou em módulos TypeScript puros testados com Vitest; as Edge Functions são cascas finas. O app é React + Vite em `aprile/app/`, falando com o Supabase pela chave pública.

**Tech Stack:** TypeScript, React 19, Vite, Supabase (Postgres, Auth, Realtime, Edge Functions/Deno), `@supabase/supabase-js`, `@anthropic-ai/sdk`, Vitest, `@electric-sql/pglite` (Postgres em memória para testar SQL), `@testing-library/react` + `jsdom`.

**Spec:** `docs/superpowers/specs/2026-12-08-hub-base-bot-reservas-design.md`

## Global Constraints

- Funções: `dona`, `gerente`, `atendente`, `cozinha`, `suporte` (Suporte Aprile = poderes da Dona). Nomes na tela: Dona, Gerente, Atendente, Cozinha, Suporte Aprile.
- Permissões exatamente como a tabela "Funções" da spec; Cozinha não vê bot nem reservas.
- Só Dona e Suporte criam ou alteram Gerente e Dona; Gerente cria e altera Atendente e Cozinha.
- PIN: 6 dígitos, guardado com hash PBKDF2-SHA256 (Web Crypto, 100 000 iterações, sal de 16 bytes); 5 erros seguidos bloqueiam o funcionário 15 min; mais de 20 erros em 15 min bloqueiam o login por PIN do restaurante 15 min.
- Código do restaurante: 6 caracteres maiúsculos sem ambiguidade (`ABCDEFGHJKMNPQRSTUVWXYZ23456789`), único.
- Reservas — padrões: faixa 30 min; tempo de mesa 90 min; grupo máximo pelo bot 8; tolerância 15 min; antecedência mínima 2 h e máxima 30 dias pelo bot; lembrete 3 h antes; lugares por faixa = um número por dia da semana.
- Reserva às `T` para `n` ocupa `n` em cada faixa de `T` até `T + tempo de mesa` (fim exclusivo); `T` precisa ser início de faixa dentro da janela de reservas do dia; faixas depois da janela contam com o número daquele dia.
- Situações de reserva: `confirmada`, `chegou`, `nao_veio`, `cancelada`; ativas = `confirmada`, `chegou`. Origem: `bot`, `manual`.
- Fuso padrão `America/Bahia` (campo `restaurants.timezone` já existe).
- Até 3 horários alternativos no mesmo dia quando não cabe.
- Lembrete (texto exato): `Te esperamos hoje às {HH}h{MM?}, mesa para {n}. Se não puder vir, é só avisar aqui.` (`20h` quando minutos = 00, senão `20h30`).
- Segredos só no servidor: `restaurant_secrets.instance_token`; nenhuma tela lê essa tabela.
- Modelo da IA: `BOT_MODEL` (padrão `claude-haiku-5-5`); seguir o skill `claude-api` (TypeScript) para tool use; nada de `temperature`, `thinking: disabled` nem prefill.
- App publicado em `aprile/app/` (entrada `aprile-app` no `vite.config.ts`), roteamento por hash (GitHub Pages), interface em português, funciona a partir de 360 px de largura.

## Review Focus

- Dia da reserva calculado no fuso do restaurante, não em UTC: pedido "hoje às 20h" feito às 22h UTC em Porto Seguro cai no dia certo. Teste na Task 5.
- Telefone do cliente em formatos diferentes (`5573999990000`, `73 99999-0000`, `+55 (73) 99999-0000`) acha as mesmas reservas do bot. Teste na Task 6.
- Funcionário desativado com sessão aberta perde acesso na próxima leitura (RLS checa `active`). Teste na Task 1.
- QR Code expira: a tela pede um novo a cada 30 s até conectar, e para quando conecta. Teste na Task 11.
- Reserva que atravessa a meia-noite (janela até 23h30, mesa de 90 min) conta as faixas do dia seguinte sem erro. Teste na Task 5.

---

## File Structure

```
supabase/migrations/
  20261208000000_hub_base.sql        # códigos, members, secrets, RLS e helpers
  20261208000100_hub_bot.sql         # horário estruturado, handoffs, métricas, devolver ao bot
  20261208000200_reservas.sql        # configuração, bloqueios, reservas e funções de lotação
supabase/functions/_shared/
  db-test.ts                         # (só testes) PGlite com stub de auth e as migrações aplicadas
  pin.ts                             # hash/verificação de PIN e geração de código
  staff.ts                           # regras de equipe e login por PIN (puro, com Store)
  bot/…                              # existentes; ganham tools.ts e reminders.ts
supabase/functions/staff-admin/index.ts
supabase/functions/staff-pin-login/index.ts
supabase/functions/bot-admin/index.ts
supabase/functions/reservation-reminders/index.ts
aprile/app/index.html
aprile/app/src/
  main.tsx, App.tsx                  # rotas por hash e layout
  lib/supabase.ts, lib/session.tsx   # cliente, sessão, restaurante atual
  lib/can.ts                         # permissões por função
  lib/slots.ts                       # montar a agenda por faixa a partir das reservas
  pages/Entrar.tsx, Inicio.tsx, Equipe.tsx, Bot.tsx, Reservas.tsx, ReservaForm.tsx, ReservasConfig.tsx
  styles.css                         # tokens e componentes do protótipo
```

---

### Task 1: Banco da base — membros, códigos, segredos e RLS

**Files:**
- Modify: `package.json` (devDependencies `@electric-sql/pglite`)
- Create: `supabase/functions/_shared/db-test.ts`, `supabase/migrations/20261208000000_hub_base.sql`
- Test: `supabase/functions/_shared/db.base.test.ts`

**Interfaces:**
- Produces (SQL):
  - `restaurants.code text unique not null` (gerado), coluna `instance_token` removida.
  - `restaurant_secrets(restaurant_id pk fk, instance_token text not null)` — RLS ligado, sem política.
  - `members(id uuid pk, restaurant_id fk, user_id uuid null references auth.users, role text check in (dona,gerente,atendente,cozinha,suporte), name text, phone text, email text null, active bool default true, pin_hash text null, pin_failures int default 0, pin_locked_until timestamptz null, created_at)`; `unique(restaurant_id, user_id)`.
  - `pin_attempts(restaurant_id, at timestamptz)` para o limite por restaurante.
  - `public.my_role(rid uuid) returns text` (security definer; função do usuário atual se ativo, senão null).
  - `public.has_role(rid uuid, roles text[]) returns bool`.
  - Políticas: `restaurants` select para quem tem `my_role` não nulo; `members` select para qualquer membro ativo do mesmo restaurante (sem `pin_hash`: expor via view `members_public` sem as colunas de PIN; a tabela em si sem select direto); `conversations` e `messages` select para `dona, gerente, atendente, suporte`; `knowledge` select para membros.
- Produces (TS, só testes): `createTestDb(): Promise<{ db: PGlite; as(userId: string | null): Promise<void> }>` — aplica stub `auth` (schema `auth`, tabela `auth.users(id uuid pk)`, `auth.uid()` lendo `current_setting('request.jwt.claim.sub', true)`, roles `authenticated` e `anon`) e todas as migrações em ordem; `as()` faz `set role authenticated` + `set request.jwt.claim.sub`.

- [ ] **Step 1: Testes que falham** (`db.base.test.ts`):
  - membro ativo do restaurante A lê A em `restaurants` e não lê B;
  - `members_public` não tem coluna `pin_hash`;
  - atendente lê `conversations` de A; cozinha não lê nenhuma linha;
  - membro desativado (`active=false`) deixa de ler A;
  - ninguém autenticado lê `restaurant_secrets`;
  - inserir dois restaurantes gera `code` diferente, com 6 caracteres do alfabeto da constraint.
- [ ] **Step 2: Rodar** `npx vitest run supabase/functions/_shared/db.base.test.ts` — FAIL (migração não existe).
- [ ] **Step 3: Implementar** a migração (inclui mover `instance_token` existente para `restaurant_secrets`) e o `db-test.ts`.
- [ ] **Step 4: Rodar** de novo — PASS; `npm run test:bot` continua verde (ajustar `store.ts` para ler o token de `restaurant_secrets`).
- [ ] **Step 5: Commit** `feat(hub): banco base com membros, códigos e RLS`.

### Task 2: Equipe e login por PIN (regras puras)

**Files:**
- Create: `supabase/functions/_shared/pin.ts`, `supabase/functions/_shared/staff.ts`
- Test: `supabase/functions/_shared/pin.test.ts`, `supabase/functions/_shared/staff.test.ts`

**Interfaces:**
- Produces (`pin.ts`): `hashPin(pin: string): Promise<string>` (formato `pbkdf2$100000$<salB64>$<hashB64>`); `verifyPin(pin: string, stored: string): Promise<boolean>`; `isValidPin(pin: string): boolean` (exatamente 6 dígitos).
- Produces (`staff.ts`):
  - `type Role = 'dona'|'gerente'|'atendente'|'cozinha'|'suporte'`
  - `canManage(actor: Role, target: Role): boolean` — dona/suporte: tudo; gerente: só atendente/cozinha; demais: nada.
  - `interface StaffStore { member(id: string): Promise<Member|null>; restaurantByCode(code: string): Promise<{id:string}|null>; recentFailures(rid: string, sinceMs: number): Promise<number>; recordFailure(rid: string, memberId: string): Promise<void>; resetFailures(memberId: string): Promise<void>; lock(memberId: string, until: Date): Promise<void> }`
  - `pinLogin(store: StaffStore, input: { code: string; memberId: string; pin: string }, now: Date): Promise<{ ok: true; memberId: string } | { ok: false; reason: 'invalid'|'locked'|'restaurant_locked' }>`

- [ ] **Step 1: Testes que falham:**
  - `verifyPin('123456', await hashPin('123456'))` true; com `'123457'` false; dois hashes do mesmo PIN diferentes; `isValidPin('12345')` false, `'12a456'` false.
  - `canManage('gerente','gerente')` false, `('gerente','atendente')` true, `('suporte','dona')` true, `('atendente','cozinha')` false.
  - `pinLogin`: PIN certo → ok e zera falhas; 5º erro seguido → `lock` chamado até `now + 15 min` e próxima tentativa (mesmo com PIN certo) → `locked`; 21º erro no restaurante em 15 min → `restaurant_locked`; membro de outro restaurante que o código → `invalid`; membro inativo → `invalid`.
- [ ] **Step 2: Rodar** `npx vitest run supabase/functions/_shared/pin.test.ts supabase/functions/_shared/staff.test.ts` — FAIL.
- [ ] **Step 3: Implementar** com Web Crypto (`crypto.subtle`, PBKDF2-SHA256), comparação em tempo constante.
- [ ] **Step 4: Rodar** — PASS.
- [ ] **Step 5: Commit** `feat(hub): regras de equipe e PIN`.

### Task 3: Edge Functions de equipe

**Files:**
- Create: `supabase/functions/staff-admin/index.ts`, `supabase/functions/staff-pin-login/index.ts`, `supabase/functions/_shared/staff-supabase.ts` (StaffStore com supabase-js)
- Test: `supabase/functions/_shared/staff-supabase.test.ts` (contra PGlite via um adaptador mínimo, ou testes de contrato com fake do cliente)

**Interfaces:**
- Consumes: Task 1 (tabelas), Task 2 (`pinLogin`, `hashPin`, `canManage`).
- Produces (HTTP, JSON):
  - `staff-admin` (exige JWT): `{action:'create', restaurantId, name, phone, role, pin?, email?}` → cria `members`; para dona/gerente/suporte envia convite por e-mail (`auth.admin.inviteUserByEmail`), para atendente/cozinha cria usuário Auth com e-mail sintético `staff-<memberId>@hub.aprile.invalid` e guarda `pin_hash`. `{action:'update', memberId, role?, name?, phone?, pin?, active?}`. Ambas recusam com 403 quando `!canManage(minhaFunção, alvo)` (alvo = função atual e nova).
  - `staff-pin-login` (sem JWT): `{code, memberId}` ou `{code, list:true}` → lista `{id,name}` dos funcionários ativos com PIN; `{code, memberId, pin}` → `{token_hash}` de `auth.admin.generateLink({type:'magiclink', email: e-mail sintético})`; o app troca por sessão com `supabase.auth.verifyOtp({token_hash, type:'magiclink'})`. Erros: 401 `invalid`, 423 `locked`/`restaurant_locked`.

- [ ] **Step 1: Testes que falham** do `StaffStore` real: `recentFailures` conta só os últimos 15 min do restaurante; `lock` grava `pin_locked_until`; `resetFailures` zera `pin_failures`.
- [ ] **Step 2: Rodar** — FAIL.
- [ ] **Step 3: Implementar** o store e as duas funções (cascas: CORS, parse, chamar regras, responder).
- [ ] **Step 4: Rodar** testes — PASS; `npx tsc` nas duas entradas com o shim de Deno usado no bot.
- [ ] **Step 5: Commit** `feat(hub): funções de equipe e login por PIN`.

### Task 4: Bot — horário estruturado, passagens registradas, leitura e token protegido

**Files:**
- Create: `supabase/migrations/20261208000100_hub_bot.sql`
- Modify: `supabase/functions/_shared/bot/{types,store,handler,knowledge,uazapi}.ts` e testes
- Test: `supabase/functions/_shared/db.bot.test.ts` + testes existentes do bot

**Interfaces:**
- Produces (SQL):
  - `opening_hours(restaurant_id, weekday smallint 0-6 (0=domingo), opens time, closes time)` — várias faixas por dia; `closes < opens` significa passar da meia-noite.
  - `handoffs(id, restaurant_id, conversation_id, reason text, last_text text, created_at, seen_at null)`; select/update(`seen_at`) para dona, gerente, atendente, suporte.
  - `return_to_bot(conv uuid) returns void` (security definer; exige `has_role(... ['dona','gerente','atendente','suporte'])`; zera `paused_until`).
  - `bot_metrics(rid uuid, since timestamptz) returns table(replies int, avg_reply_seconds numeric, after_hours int, handoffs int, bot_reservations int)` — `after_hours` = mensagens de cliente fora de `opening_hours` no fuso do restaurante; `avg_reply_seconds` = média entre cada mensagem de cliente e a primeira resposta do bot seguinte na mesma conversa; `bot_reservations` = 0 até a Task 5 (depois conta reservas `source='bot'`).
- Produces (TS):
  - `Store.openingHours(rid): Promise<{weekday:number; opens:string; closes:string}[]>`; `Store.saveHandoff(rid, convId, reason, lastText): Promise<void>`; `Store.instanceToken(rid): Promise<string>`.
  - `buildSystemPrompt(r, k, hours)` passa a listar o horário por dia ("Segunda: fechado", "Terça: 18:00–23:00").
  - `UazapiClient.markRead(messageIds: string[]): Promise<void>`; `instanceStatus(): Promise<'connected'|'disconnected'|'connecting'>`; `connect(): Promise<{ status: 'connected'|'connecting'; qrcode?: string }>` (rotas assumidas da uazapi v2: `POST /message/markread {id:[...]}`, `GET /instance/status`, `POST /instance/connect`; isoladas no adaptador).
  - `handleWebhook` chama `markRead([msg.externalId])` antes de responder (falha só loga) e `saveHandoff` em toda passagem para a equipe.

- [ ] **Step 1: Testes que falham:**
  - `bot_metrics` com mensagens semeadas: 2 respostas, tempos 4 s e 8 s → `avg_reply_seconds = 6`; mensagem de cliente às 03:00 local com horário 18–23 → `after_hours = 1`; horário 18:00–02:00 conta 01:00 como dentro.
  - `return_to_bot` por atendente zera a pausa; por cozinha lança erro.
  - handler: passagem por "quero falar com um atendente" grava um handoff com esse motivo; `markRead` é chamado com o `externalId`; erro em `markRead` não impede a resposta.
  - prompt contém "Terça: 18:00–23:00" e "Segunda: fechado".
- [ ] **Step 2: Rodar** `npx vitest run` — os novos FALHAM.
- [ ] **Step 3: Implementar** migração e mudanças no bot.
- [ ] **Step 4: Rodar** — PASS, suíte inteira verde, `npx tsc -p supabase/tsconfig.json` limpo.
- [ ] **Step 5: Commit** `feat(bot): horário estruturado, passagens registradas e leitura`.

### Task 5: Reservas no banco — configuração, lotação e funções

**Files:**
- Create: `supabase/migrations/20261208000200_reservas.sql`
- Test: `supabase/functions/_shared/db.reservas.test.ts`

**Interfaces:**
- Produces (SQL):
  - `reservation_settings(restaurant_id pk, slot_minutes int default 30, table_minutes int default 90, max_party_bot int default 8, tolerance_minutes int default 15, min_advance_minutes int default 120, max_advance_days int default 30, reminder_minutes int default 180)`.
  - `reservation_windows(restaurant_id, weekday, starts time, ends time, seats int)` — janela de reservas e lugares por faixa daquele dia (ends = último início aceito).
  - `reservation_blocks(id, restaurant_id, starts_at timestamptz, ends_at timestamptz, reason text)`.
  - `reservations(id uuid, restaurant_id, conversation_id null, name, phone text (só dígitos), party int check > 0, starts_at timestamptz, status text default 'confirmada', source text, notes text, created_by uuid null, reminder_sent_at null, created_at, updated_at)`.
  - `check_reservation(rid, starts_at, party, source text, ignore_id uuid default null) returns table(ok bool, reason text)`; razões: `fora_da_janela`, `bloqueado`, `antecedencia`, `grupo_grande` (só `source='bot'`), `lotado`.
  - `book_reservation(rid, starts_at, party, name, phone, notes, source, conversation_id default null, force bool default false) returns uuid` — trava `pg_advisory_xact_lock(hashtext(rid::text || data local))`, roda `check_reservation`, grava; `force=true` só se `has_role(rid, ['dona','gerente','suporte'])` e pula só `lotado` e `grupo_grande`.
  - `change_reservation(id, starts_at, party, force default false) returns void`; `cancel_reservation(id) returns void`; `set_reservation_status(id, status) returns void`.
  - `free_slots_near(rid, starts_at, party, max int default 3) returns setof timestamptz` — mesmo dia local, ordenados pela distância de `starts_at`.
  - `reserved_seats_by_slot(rid, day date) returns table(slot timestamptz, seats int)`.
  - RLS: `reservations` select/insert/update para dona, gerente, atendente, suporte (insert e update só pelas funções); settings, windows e blocks: select para os mesmos, escrita para dona, gerente, suporte.

- [ ] **Step 1: Testes que falham** (restaurante em `America/Bahia`, janela ter 19:00–21:30, 30 lugares, mesa 90 min):
  - 20 pessoas às 19:00 + 10 às 19:30 cabem; mais 1 às 20:00 → `lotado` (faixa 20:00 tem 30); às 21:00 cabe (faixas 21:00–22:00 só com a de 19:30 terminando 21:00).
  - 19:15 → `fora_da_janela`; 22:00 → `fora_da_janela`; segunda → `fora_da_janela`.
  - grupo de 9 pelo bot → `grupo_grande`; manual com `force` por gerente → grava; por atendente com `force` → erro.
  - bloqueio 20:00–21:00 → `bloqueado` às 20:00.
  - pedido às 18:30 para 19:00 do mesmo dia pelo bot → `antecedencia`; 31 dias à frente → `antecedencia`.
  - `cancel_reservation` libera os lugares; `change_reservation` para horário lotado falha sem alterar a reserva.
  - `free_slots_near(19:30, 6)` com 19:30 lotado devolve no máximo 3 horários do mesmo dia, o mais próximo primeiro.
  - janela até 23:30 com mesa de 90 min: reserva às 23:30 conta faixas 00:00 e 00:30 do dia seguinte com os lugares do dia da reserva.
  - "hoje" no fuso: `now` 22:00 UTC (19:00 local) aceita 21:30 local de hoje e não aceita amanhã às 21:30 como hoje.
- [ ] **Step 2: Rodar** `npx vitest run supabase/functions/_shared/db.reservas.test.ts` — FAIL.
- [ ] **Step 3: Implementar** a migração em plpgsql; `bot_metrics.bot_reservations` passa a contar `source='bot'`.
- [ ] **Step 4: Rodar** — PASS.
- [ ] **Step 5: Commit** `feat(reservas): lotação e funções no banco`.

### Task 6: Bot com ferramentas de reserva

**Files:**
- Create: `supabase/functions/_shared/bot/tools.ts`
- Modify: `supabase/functions/_shared/bot/{brain,handler,store,knowledge}.ts`, testes
- Test: `supabase/functions/_shared/bot/tools.test.ts`, `brain.test.ts`, `handler.test.ts`

**Interfaces:**
- Consumes: Task 5 (funções SQL), Task 4 (Store).
- Produces:
  - `normalizePhone(raw: string): string` — só dígitos, prefixa `55` quando tiver 10–11 dígitos.
  - `interface ReservationPort { check(rid, startsAt: Date, party: number): Promise<{ok:boolean; reason?:string}>; book(rid, input: {startsAt: Date; party: number; name: string; phone: string; notes?: string; conversationId: string}): Promise<string>; mine(rid, phone): Promise<Reservation[]>; change(id, startsAt: Date, party: number): Promise<void>; cancel(id): Promise<void>; alternatives(rid, startsAt: Date, party: number): Promise<Date[]> }` — `mine` devolve só `source='bot'`, ativas, futuras, do telefone normalizado.
  - `RESERVATION_TOOLS: Anthropic.Tool[]` com `consultar_disponibilidade`, `criar_reserva`, `minhas_reservas`, `alterar_reserva`, `cancelar_reserva` (`strict: true`; datas como `YYYY-MM-DDTHH:mm` no fuso do restaurante; `alterar`/`cancelar` só aceitam ids que vieram de `minhas_reservas` nesta conversa).
  - `runTool(port, ctx: {rid, tz, phone, conversationId}, name: string, input: unknown): Promise<string>` — devolve texto curto para a IA; `grupo_grande` vira instrução de passar para a equipe.
  - `askBrain` vira laço de tool use (máx. 6 voltas), mantendo o retorno final `BrainReply`; o formato estruturado da resposta final continua.

- [ ] **Step 1: Testes que falham:**
  - `normalizePhone` para os três formatos do Review Focus → `5573999990000`.
  - `runTool('criar_reserva', …)` com `check` ok chama `book` e responde com o resumo; com `lotado` chama `alternatives` e lista até 3 horários.
  - `alterar_reserva` com id que não está em `minhas_reservas` → recusa sem chamar `change`.
  - cliente falso: primeira resposta `tool_use` (`criar_reserva`), segunda `end_turn` com JSON → `askBrain` devolve o JSON final e o histórico enviado tem o `tool_result`.
  - laço passa de 6 voltas → rejeita (vira falha → passagem para a equipe no handler).
  - handler: reserva de grupo de 9 → `handoff` com motivo "reserva para grupo grande".
- [ ] **Step 2: Rodar** — FAIL.
- [ ] **Step 3: Implementar** seguindo `typescript/claude-api/tool-use.md` do skill `claude-api`.
- [ ] **Step 4: Rodar** — suíte verde, `tsc` limpo.
- [ ] **Step 5: Commit** `feat(bot): reservas pelo WhatsApp com ferramentas`.

### Task 7: Lembrete de reserva

**Files:**
- Create: `supabase/functions/_shared/bot/reminders.ts`, `supabase/functions/reservation-reminders/index.ts`
- Test: `supabase/functions/_shared/bot/reminders.test.ts`

**Interfaces:**
- Produces: `dueReminders(list: Reservation[], now: Date, reminderMinutes: number): Reservation[]` — `source='bot'`, `status='confirmada'`, sem `reminder_sent_at`, `starts_at` entre `now` e `now + reminderMinutes`; `reminderText(startsAt: Date, party: number, tz: string): string` (texto exato da Global Constraints); `runReminders(deps): Promise<number>` envia e marca `reminder_sent_at`, pula conversas pausadas.
- Agendamento: a cada 15 minutos (cron do Supabase), documentado no README.

- [ ] **Step 1: Testes que falham:** reserva manual não entra; já lembrada não entra; 20:00 com `now` 16:30 entra; texto "Te esperamos hoje às 20h, mesa para 4. Se não puder vir, é só avisar aqui." e "às 19h30"; conversa pausada não recebe.
- [ ] **Step 2–4:** rodar (FAIL), implementar, rodar (PASS).
- [ ] **Step 5: Commit** `feat(reservas): lembrete pelo WhatsApp`.

### Task 8: `bot-admin` (status e QR Code)

**Files:**
- Create: `supabase/functions/bot-admin/index.ts`, `supabase/functions/_shared/bot/admin.ts`
- Test: `supabase/functions/_shared/bot/admin.test.ts`

**Interfaces:**
- Produces: `botAdmin(deps: { role: (rid) => Promise<Role|null>; token: (rid) => Promise<string>; uazapi: (token) => UazapiClient }, input: { action: 'status'|'connect'; restaurantId: string }): Promise<{ status: string; qrcode?: string } | { error: 'forbidden' }>` — `status` para dona, gerente, atendente, suporte; `connect` só dona, gerente, suporte.

- [ ] **Step 1: Testes que falham:** atendente pede `connect` → forbidden; gerente pede `connect` com uazapi falsa → devolve `qrcode`; cozinha pede `status` → forbidden; o token nunca aparece na resposta.
- [ ] **Step 2–4:** rodar, implementar (casca HTTP lê o JWT, chama `botAdmin`), rodar.
- [ ] **Step 5: Commit** `feat(bot): status e reconexão para o Hub`.

### Task 9: App — esqueleto, login e permissões

**Files:**
- Modify: `vite.config.ts` (entrada `aprile-app`), `vitest.config.ts` (incluir `aprile/app/**/*.test.tsx?`, ambiente `jsdom` para eles), `package.json` (devDeps `@testing-library/react`, `jsdom`)
- Create: `aprile/app/index.html`, `aprile/app/src/{main.tsx,App.tsx,styles.css}`, `lib/{supabase.ts,session.tsx,can.ts}`, `pages/{Entrar.tsx,Inicio.tsx}`
- Test: `aprile/app/src/lib/can.test.ts`, `aprile/app/src/pages/Entrar.test.tsx`

**Interfaces:**
- Produces:
  - `can(role: Role|null, action: 'ver_bot'|'reconectar_bot'|'ver_reservas'|'forcar_reserva'|'configurar_reservas'|'ver_equipe'|'gerir'): boolean` (tabela da spec).
  - `useSession(): { user; members: {restaurantId; name; role}[]; current: {restaurantId; role} | null; setCurrent(rid) }`.
  - Rotas: `#/entrar`, `#/inicio`, `#/reservas`, `#/bot`, `#/equipe`; menu mostra só o que `can` permite; troca de restaurante no topo quando `members.length > 1`.
  - Variáveis de build `VITE_SUPABASE_URL`, `VITE_SUPABASE_ANON_KEY`.

- [ ] **Step 1: Testes que falham:** `can('cozinha','ver_reservas')` false; `can('atendente','forcar_reserva')` false; `can('gerente','reconectar_bot')` true; `Entrar` mostra as abas "E-mail" e "Código e PIN", e no PIN lista nomes depois do código válido (fetch falso).
- [ ] **Step 2–4:** rodar, implementar (visual do protótipo: tokens de cor, Lora/Manrope, menu lateral ≥ 1000 px e barra inferior no celular), rodar; `npm run build` gera `dist/aprile/app/index.html`.
- [ ] **Step 5: Commit** `feat(hub): app com login e permissões`.

### Task 10: App — Equipe

**Files:** Create `aprile/app/src/pages/Equipe.tsx`; Test `Equipe.test.tsx`

**Interfaces:** Consumes `staff-admin` (Task 3), `members_public` (Task 1), `can`.

- [ ] **Step 1: Testes que falham:** gerente não vê opções Gerente/Dona no seletor de função; criar Atendente exige PIN de 6 dígitos; tela mostra o código do restaurante; desativar pede confirmação.
- [ ] **Step 2–4:** rodar, implementar, rodar.
- [ ] **Step 5: Commit** `feat(hub): tela de equipe`.

### Task 11: App — Bot

**Files:** Create `aprile/app/src/pages/Bot.tsx`; Test `Bot.test.tsx`

**Interfaces:** Consumes `bot-admin` (Task 8), `bot_metrics`, `handoffs`, `return_to_bot` (Task 4), `conversations`/`messages` com Realtime.

- [ ] **Step 1: Testes que falham** (com timers falsos): status "Conectado"; atendente não vê "Reconectar"; ao reconectar mostra o QR e pede de novo a cada 30 s, e para quando o status vira conectado; indicadores renderizam os números de `bot_metrics`; "devolver para o bot" chama `return_to_bot` e some a pausa; "visto" grava `seen_at`.
- [ ] **Step 2–4:** rodar, implementar, rodar.
- [ ] **Step 5: Commit** `feat(hub): aba do bot`.

### Task 12: App — Reservas

**Files:** Create `aprile/app/src/lib/slots.ts`, `pages/{Reservas,ReservaForm,ReservasConfig}.tsx`; Test `slots.test.ts`, `Reservas.test.tsx`

**Interfaces:**
- Produces: `buildAgenda(day: string, tz: string, windows, reservations, slotMinutes, tableMinutes): { slot: string; used: number; seats: number; items: Reservation[] }[]`; `isLate(r, now, toleranceMinutes): boolean`.
- Consumes: funções da Task 5, Realtime em `reservations`.

- [ ] **Step 1: Testes que falham:** `buildAgenda` com 4 às 19:00 e 2 às 19:30 (mesa 90) → 19:00 usa 4, 19:30 usa 6, 20:30 usa 2; `isLate` true 16 min depois; formulário mostra "cabe" ou o motivo da recusa ao mudar horário; atendente não vê "encaixar mesmo assim"; gerente vê e grava com `force`; configuração salva lugares por dia da semana.
- [ ] **Step 2–4:** rodar, implementar, rodar.
- [ ] **Step 5: Commit** `feat(hub): reservas`.

### Task 13: Início, documentação e publicação

**Files:** Modify `aprile/app/src/pages/Inicio.tsx`, `README.md`; Create `scripts/hub/cadastrar-restaurante.ts`

- [ ] **Step 1: Teste que falha:** Início mostra reservas de hoje com total de pessoas, passagens não vistas e status do WhatsApp (dados falsos).
- [ ] **Step 2–4:** rodar, implementar, rodar.
- [ ] **Step 5:** script de cadastro: cria restaurante, segredo da instância, janela de reservas padrão, convite da Dona e o membro "Suporte Aprile"; README com variáveis, migrações, deploy das 4 funções, cron do lembrete e o endereço `/aprile/app/`.
- [ ] **Step 6:** `npm run test:bot`, `npx tsc -p supabase/tsconfig.json`, `npm run build` — todos verdes.
- [ ] **Step 7: Commit** `feat(hub): início, cadastro e documentação`.
