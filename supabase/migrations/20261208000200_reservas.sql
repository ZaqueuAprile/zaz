-- Hub da Aprile, reservas: configuração, janelas por dia da semana, bloqueios, reservas e as funções
-- que verificam a lotação e gravam (o bot pela service role, a equipe pelo Hub).
--
-- Regra de lotação: reserva às T para n ocupa n em cada faixa de T até T + tempo de mesa (fim exclusivo).
-- T precisa ser início de faixa (contada do início da janela) dentro de uma das janelas do dia local
-- (no fuso do restaurante); um dia pode ter várias janelas sem sobreposição (almoço e jantar).
-- Lugares de uma faixa: dentro de uma janela, os daquela janela; numa faixa de sobra (depois do fim de
-- uma janela, inclusive depois da meia-noite), os da janela em que começou a reserva que a ocupa; se
-- reservas de janelas diferentes ocupam a mesma sobra, vale o maior número.
-- Situações ativas (ocupam lugar): confirmada, chegou.
--
-- Falhas de book_reservation / change_reservation / set_reservation_status: exceção com
-- SQLSTATE 'RSV01' e mensagem igual ao código da razão (fora_da_janela, bloqueado, antecedencia,
-- grupo_grande, lotado), para quem chama mapear.

create table public.reservation_settings (
  restaurant_id uuid primary key references public.restaurants (id) on delete cascade,
  slot_minutes int not null default 30 check (slot_minutes > 0),
  table_minutes int not null default 90 check (table_minutes > 0),
  max_party_bot int not null default 8 check (max_party_bot > 0),
  tolerance_minutes int not null default 15 check (tolerance_minutes >= 0),
  min_advance_minutes int not null default 120 check (min_advance_minutes >= 0),
  max_advance_days int not null default 30 check (max_advance_days > 0),
  reminder_minutes int not null default 180 check (reminder_minutes >= 0)
);

-- Janelas por dia da semana (várias, sem sobreposição). ends = último início aceito (não a hora em
-- que a mesa sai).
create table public.reservation_windows (
  id uuid primary key default gen_random_uuid(),
  restaurant_id uuid not null references public.restaurants (id) on delete cascade,
  weekday smallint not null check (weekday between 0 and 6), -- 0 = domingo
  starts time not null,
  ends time not null,
  seats int not null check (seats > 0),
  check (ends >= starts)
);
create index reservation_windows_restaurant on public.reservation_windows (restaurant_id, weekday);

-- Sem sobreposição no mesmo dia (trigger em vez de exclusion constraint, que pediria btree_gist).
create function public.reservation_windows_no_overlap() returns trigger
language plpgsql set search_path = '' as $$
begin
  perform pg_advisory_xact_lock(hashtext('reservation_windows' || new.restaurant_id::text));
  if exists (
    select 1 from public.reservation_windows w
    where w.restaurant_id = new.restaurant_id and w.weekday = new.weekday and w.id <> new.id
      and w.starts <= new.ends and new.starts <= w.ends
  ) then
    raise exception 'janela sobreposta a outra do mesmo dia' using errcode = '23P01';
  end if;
  return new;
end
$$;
create trigger reservation_windows_no_overlap before insert or update on public.reservation_windows
  for each row execute function public.reservation_windows_no_overlap();

-- Bloqueio: nenhuma reserva cuja mesa (T até T + tempo de mesa) encoste no intervalo.
create table public.reservation_blocks (
  id uuid primary key default gen_random_uuid(),
  restaurant_id uuid not null references public.restaurants (id) on delete cascade,
  starts_at timestamptz not null,
  ends_at timestamptz not null,
  reason text not null default '',
  check (ends_at > starts_at)
);
create index reservation_blocks_restaurant on public.reservation_blocks (restaurant_id, starts_at);

create table public.reservations (
  id uuid primary key default gen_random_uuid(),
  restaurant_id uuid not null references public.restaurants (id) on delete cascade,
  conversation_id uuid references public.conversations (id) on delete set null,
  name text not null check (btrim(name) <> ''),
  phone text not null check (phone ~ '^[0-9]+$'),
  party int not null check (party > 0),
  starts_at timestamptz not null,
  status text not null default 'confirmada' check (status in ('confirmada', 'chegou', 'nao_veio', 'cancelada')),
  source text not null check (source in ('bot', 'manual')),
  notes text not null default '',
  created_by uuid references auth.users (id) on delete set null,
  reminder_sent_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index reservations_restaurant_starts on public.reservations (restaurant_id, starts_at);
create index reservations_conversation on public.reservations (conversation_id);

create function public.reservations_touch() returns trigger
language plpgsql set search_path = '' as $$
begin
  new.updated_at := now();
  return new;
end
$$;
create trigger reservations_touch before update on public.reservations
  for each row execute function public.reservations_touch();

-- RLS. Reservas: a equipe (sem cozinha) lê; gravar só pelas funções abaixo.
alter table public.reservation_settings enable row level security;
alter table public.reservation_windows enable row level security;
alter table public.reservation_blocks enable row level security;
alter table public.reservations enable row level security;
revoke all on public.reservation_settings, public.reservation_windows, public.reservation_blocks, public.reservations
  from anon, authenticated;
grant select on public.reservations to authenticated;
grant select, insert, update on public.reservation_settings to authenticated;
grant select, insert, update, delete on public.reservation_windows, public.reservation_blocks to authenticated;

create policy reservations_select on public.reservations for select to authenticated
  using (public.has_role(restaurant_id, array['dona', 'gerente', 'atendente', 'suporte']));

create policy reservation_settings_select on public.reservation_settings for select to authenticated
  using (public.has_role(restaurant_id, array['dona', 'gerente', 'atendente', 'suporte']));
create policy reservation_settings_insert on public.reservation_settings for insert to authenticated
  with check (public.has_role(restaurant_id, array['dona', 'gerente', 'suporte']));
create policy reservation_settings_update on public.reservation_settings for update to authenticated
  using (public.has_role(restaurant_id, array['dona', 'gerente', 'suporte']))
  with check (public.has_role(restaurant_id, array['dona', 'gerente', 'suporte']));

create policy reservation_windows_select on public.reservation_windows for select to authenticated
  using (public.has_role(restaurant_id, array['dona', 'gerente', 'atendente', 'suporte']));
create policy reservation_windows_insert on public.reservation_windows for insert to authenticated
  with check (public.has_role(restaurant_id, array['dona', 'gerente', 'suporte']));
create policy reservation_windows_update on public.reservation_windows for update to authenticated
  using (public.has_role(restaurant_id, array['dona', 'gerente', 'suporte']))
  with check (public.has_role(restaurant_id, array['dona', 'gerente', 'suporte']));
create policy reservation_windows_delete on public.reservation_windows for delete to authenticated
  using (public.has_role(restaurant_id, array['dona', 'gerente', 'suporte']));

create policy reservation_blocks_select on public.reservation_blocks for select to authenticated
  using (public.has_role(restaurant_id, array['dona', 'gerente', 'atendente', 'suporte']));
create policy reservation_blocks_insert on public.reservation_blocks for insert to authenticated
  with check (public.has_role(restaurant_id, array['dona', 'gerente', 'suporte']));
create policy reservation_blocks_update on public.reservation_blocks for update to authenticated
  using (public.has_role(restaurant_id, array['dona', 'gerente', 'suporte']))
  with check (public.has_role(restaurant_id, array['dona', 'gerente', 'suporte']));
create policy reservation_blocks_delete on public.reservation_blocks for delete to authenticated
  using (public.has_role(restaurant_id, array['dona', 'gerente', 'suporte']));

-- ---------------------------------------------------------------------------------------------
-- Funções internas (sem execute para ninguém; chamadas só de dentro das funções públicas).

-- Configuração do restaurante; sem linha, grava uma com os padrões das colunas.
create function public.reservation_settings_of(rid uuid) returns public.reservation_settings
language plpgsql security definer set search_path = '' as $$
declare
  s public.reservation_settings;
begin
  select * into s from public.reservation_settings x where x.restaurant_id = rid;
  if not found then
    insert into public.reservation_settings (restaurant_id) values (rid)
      on conflict (restaurant_id) do nothing;
    select * into s from public.reservation_settings x where x.restaurant_id = rid;
  end if;
  return s;
end
$$;

-- Quem pode mexer em reservas do restaurante: a service role (o bot, qualquer origem) ou a equipe
-- (dona, gerente, atendente, suporte), esta só com origem 'manual'.
create function public.reservation_gate(rid uuid, p_source text) returns void
language plpgsql stable security definer set search_path = '' as $$
begin
  if p_source is null or p_source not in ('bot', 'manual') then
    raise exception 'origem inválida' using errcode = '22023';
  end if;
  if coalesce(auth.role(), '') = 'service_role' then
    return;
  end if;
  if not public.has_role(rid, array['dona', 'gerente', 'atendente', 'suporte']) then
    raise exception 'sem permissão' using errcode = '42501';
  end if;
  if p_source <> 'manual' then
    raise exception 'origem não permitida' using errcode = '42501';
  end if;
end
$$;

-- Janela em que começa uma reserva às p_starts (null se nenhuma).
create function public.reservation_window_seats(rid uuid, tz text, p_starts timestamptz) returns int
language sql stable security definer set search_path = '' as $$
  select w.seats from public.reservation_windows w
  where w.restaurant_id = rid
    and w.weekday = extract(dow from (p_starts at time zone tz))
    and (p_starts at time zone tz)::time between w.starts and w.ends
$$;

-- Lugares da faixa g. Dentro de uma janela: os dela. Na sobra: o maior entre os lugares das janelas
-- em que começaram as reservas ativas que ocupam g (e own_seats, a janela da reserva que se verifica).
create function public.reservation_slot_seats(
  rid uuid, tz text, g timestamptz, dur interval, p_ignore uuid, own_seats int
) returns int
language sql stable security definer set search_path = '' as $$
  select coalesce(
    public.reservation_window_seats(rid, tz, g),
    (select max(x) from (
      select own_seats as x
      union all
      select public.reservation_window_seats(rid, tz, r.starts_at)
      from public.reservations r
      where r.restaurant_id = rid and r.status in ('confirmada', 'chegou')
        and r.id is distinct from p_ignore
        and r.starts_at <= g and g < r.starts_at + dur
    ) t),
    0
  )
$$;

-- Verifica uma reserva; devolve null se cabe, senão o código da razão. Sem checagem de permissão.
-- antecedencia e grupo_grande só valem para p_source = 'bot'; p_force pula lotado e grupo_grande.
create function public.reservation_check_core(
  rid uuid, p_starts timestamptz, p_party int, p_source text, p_ignore uuid, p_now timestamptz, p_force boolean
) returns text
language plpgsql security definer set search_path = '' as $$
declare
  s public.reservation_settings;
  tz text;
  loc timestamp;
  w public.reservation_windows;
  dur interval;
begin
  select r.timezone into tz from public.restaurants r where r.id = rid;
  if tz is null then
    raise exception 'restaurante não encontrado' using errcode = 'P0002';
  end if;
  if p_starts is null or p_party is null or p_party <= 0 then
    raise exception 'reserva inválida' using errcode = '22023';
  end if;
  -- null não pode pular checagens: force null = false, p_now null = now().
  p_force := coalesce(p_force, false);
  p_now := coalesce(p_now, now());
  s := public.reservation_settings_of(rid);
  dur := make_interval(mins => s.table_minutes);
  loc := p_starts at time zone tz;

  select * into w from public.reservation_windows x
  where x.restaurant_id = rid and x.weekday = extract(dow from loc)
    and loc::time between x.starts and x.ends
    and mod(extract(epoch from (loc::time - x.starts)), s.slot_minutes * 60) = 0;
  if not found then
    return 'fora_da_janela';
  end if;

  if exists (
    select 1 from public.reservation_blocks b
    where b.restaurant_id = rid and b.starts_at < p_starts + dur and b.ends_at > p_starts
  ) then
    return 'bloqueado';
  end if;

  if p_source = 'bot' then
    if p_starts < p_now + make_interval(mins => s.min_advance_minutes)
       or p_starts > p_now + make_interval(days => s.max_advance_days) then
      return 'antecedencia';
    end if;
    if not p_force and p_party > s.max_party_bot then
      return 'grupo_grande';
    end if;
  end if;

  if not p_force and exists (
    select 1
    from generate_series(p_starts, p_starts + dur - interval '1 microsecond', make_interval(mins => s.slot_minutes)) g
    where p_party + (
      select coalesce(sum(r.party), 0) from public.reservations r
      where r.restaurant_id = rid
        and r.status in ('confirmada', 'chegou')
        and r.id is distinct from p_ignore
        and r.starts_at <= g and g < r.starts_at + dur
    ) > public.reservation_slot_seats(rid, tz, g, dur, p_ignore, w.seats)
  ) then
    return 'lotado';
  end if;

  return null;
end
$$;

-- Trava por restaurante e dia local, para duas gravações do mesmo dia não passarem juntas da lotação.
-- Limite aceito: uma reserva que passa da meia-noite e ocupa faixas da janela do dia seguinte não é
-- serializada contra as gravações desse dia seguinte (caso raro; a chave segue o dia da reserva).
create function public.reservation_lock(rid uuid, p_starts timestamptz) returns void
language plpgsql security definer set search_path = '' as $$
declare
  tz text;
begin
  select r.timezone into tz from public.restaurants r where r.id = rid;
  perform pg_advisory_xact_lock(hashtext(rid::text || ((p_starts at time zone tz)::date)::text));
end
$$;

revoke execute on function public.reservation_settings_of(uuid) from public, anon, authenticated, service_role;
revoke execute on function public.reservation_gate(uuid, text) from public, anon, authenticated, service_role;
revoke execute on function public.reservation_window_seats(uuid, text, timestamptz) from public, anon, authenticated, service_role;
revoke execute on function public.reservation_slot_seats(uuid, text, timestamptz, interval, uuid, int)
  from public, anon, authenticated, service_role;
revoke execute on function public.reservation_windows_no_overlap() from public, anon, authenticated, service_role;
revoke execute on function public.reservation_check_core(uuid, timestamptz, int, text, uuid, timestamptz, boolean)
  from public, anon, authenticated, service_role;
revoke execute on function public.reservation_lock(uuid, timestamptz) from public, anon, authenticated, service_role;
revoke execute on function public.reservations_touch() from public, anon, authenticated, service_role;

-- ---------------------------------------------------------------------------------------------
-- Funções públicas. p_now existe para os testes; em produção fica o padrão now().

create function public.check_reservation(
  rid uuid, starts_at timestamptz, party int, source text, ignore_id uuid default null, p_now timestamptz default now()
) returns table (ok boolean, reason text)
language plpgsql security definer set search_path = '' as $$
declare
  why text;
begin
  perform public.reservation_gate(rid, source);
  why := public.reservation_check_core(rid, starts_at, party, source, ignore_id, p_now, false);
  return query select why is null, why;
end
$$;

create function public.book_reservation(
  rid uuid, starts_at timestamptz, party int, name text, phone text, notes text, source text,
  conversation_id uuid default null, force boolean default false, p_now timestamptz default now()
) returns uuid
language plpgsql security definer set search_path = '' as $$
declare
  why text;
  new_id uuid;
begin
  perform public.reservation_gate(rid, source);
  force := coalesce(force, false);
  if force and not public.has_role(rid, array['dona', 'gerente', 'suporte']) then
    raise exception 'sem permissão para forçar' using errcode = '42501';
  end if;
  if conversation_id is not null and not exists (
    select 1 from public.conversations c where c.id = conversation_id and c.restaurant_id = rid
  ) then
    raise exception 'conversa de outro restaurante' using errcode = '22023';
  end if;
  perform public.reservation_lock(rid, starts_at);
  why := public.reservation_check_core(rid, starts_at, party, source, null, p_now, force);
  if why is not null then
    raise exception using message = why, errcode = 'RSV01';
  end if;
  insert into public.reservations (restaurant_id, conversation_id, name, phone, party, starts_at, source, notes, created_by)
  values (rid, conversation_id, btrim(name), regexp_replace(coalesce(phone, ''), '[^0-9]', '', 'g'), party,
          starts_at, source, coalesce(notes, ''), auth.uid())
  returning id into new_id;
  return new_id;
end
$$;

-- A equipe altera qualquer reserva (também as do bot) e sempre verifica como 'manual'; a service role
-- verifica com a origem da reserva. force (dona/gerente/suporte) pula lotado e grupo_grande.
-- Falhou: nada muda.
create function public.change_reservation(
  id uuid, starts_at timestamptz, party int, force boolean default false, p_now timestamptz default now()
) returns void
language plpgsql security definer set search_path = '' as $$
declare
  r public.reservations;
  why text;
begin
  select * into r from public.reservations x where x.id = change_reservation.id for update;
  if not found then
    raise exception 'reserva não encontrada' using errcode = 'P0002';
  end if;
  perform public.reservation_gate(r.restaurant_id, 'manual');
  force := coalesce(force, false);
  if force and not public.has_role(r.restaurant_id, array['dona', 'gerente', 'suporte']) then
    raise exception 'sem permissão para forçar' using errcode = '42501';
  end if;
  perform public.reservation_lock(r.restaurant_id, starts_at);
  why := public.reservation_check_core(r.restaurant_id, starts_at, party,
    case when coalesce(auth.role(), '') = 'service_role' then r.source else 'manual' end, r.id, p_now, force);
  if why is not null then
    raise exception using message = why, errcode = 'RSV01';
  end if;
  update public.reservations x set starts_at = change_reservation.starts_at, party = change_reservation.party
  where x.id = r.id;
end
$$;

-- Muda a situação. Voltar para uma situação ativa verifica a reserva de novo (como 'manual', sem force):
-- qualquer razão (fora_da_janela, bloqueado, lotado) barra.
create function public.set_reservation_status(id uuid, status text) returns void
language plpgsql security definer set search_path = '' as $$
declare
  r public.reservations;
  why text;
begin
  if status is null or status not in ('confirmada', 'chegou', 'nao_veio', 'cancelada') then
    raise exception 'situação inválida' using errcode = '22023';
  end if;
  select * into r from public.reservations x where x.id = set_reservation_status.id for update;
  if not found then
    raise exception 'reserva não encontrada' using errcode = 'P0002';
  end if;
  perform public.reservation_gate(r.restaurant_id, 'manual');
  if status in ('confirmada', 'chegou') and r.status not in ('confirmada', 'chegou') then
    perform public.reservation_lock(r.restaurant_id, r.starts_at);
    why := public.reservation_check_core(r.restaurant_id, r.starts_at, r.party, 'manual', r.id, now(), false);
    if why is not null then
      raise exception using message = why, errcode = 'RSV01';
    end if;
  end if;
  update public.reservations x set status = set_reservation_status.status where x.id = r.id;
end
$$;

create function public.cancel_reservation(id uuid) returns void
language plpgsql security definer set search_path = '' as $$
begin
  perform public.set_reservation_status(cancel_reservation.id, 'cancelada');
end
$$;

-- Horários livres para o grupo no mesmo dia local, mais próximos de starts_at primeiro (empate: o mais cedo).
-- A service role verifica como o bot; a equipe, como 'manual'.
create function public.free_slots_near(
  rid uuid, starts_at timestamptz, party int, max int default 3, p_now timestamptz default now()
) returns setof timestamptz
language plpgsql security definer set search_path = '' as $$
declare
  src text := case when coalesce(auth.role(), '') = 'service_role' then 'bot' else 'manual' end;
  tz text;
  loc timestamp;
  s public.reservation_settings;
begin
  perform public.reservation_gate(rid, src);
  select r.timezone into tz from public.restaurants r where r.id = rid;
  s := public.reservation_settings_of(rid);
  loc := free_slots_near.starts_at at time zone tz;
  return query
  select g.slot from (
    select ((loc::date + w.starts) at time zone tz) + make_interval(mins => i * s.slot_minutes) as slot
    from public.reservation_windows w
    cross join lateral generate_series(0, floor(extract(epoch from (w.ends - w.starts)) / 60 / s.slot_minutes)::int) i
    where w.restaurant_id = rid and w.weekday = extract(dow from loc)
  ) g
  where public.reservation_check_core(rid, g.slot, party, src, null, p_now, false) is null
  order by abs(extract(epoch from (g.slot - free_slots_near.starts_at))), g.slot
  limit greatest(coalesce(max, 3), 0);
end
$$;

-- Lugares ocupados por faixa: todas as faixas das janelas do dia local e as faixas de sobra ocupadas
-- pelas reservas ativas que começam nesse dia. Sem janela nem reserva no dia, nada.
create function public.reserved_seats_by_slot(rid uuid, day date)
returns table (slot timestamptz, seats int)
language plpgsql security definer set search_path = '' as $$
declare
  tz text;
  s public.reservation_settings;
  dur interval;
  step interval;
begin
  perform public.reservation_gate(rid, 'manual');
  select r.timezone into tz from public.restaurants r where r.id = rid;
  s := public.reservation_settings_of(rid);
  dur := make_interval(mins => s.table_minutes);
  step := make_interval(mins => s.slot_minutes);
  return query
  with slots as (
    select ((day + w.starts) at time zone tz) + i * step as g
    from public.reservation_windows w
    cross join lateral generate_series(0, floor(extract(epoch from (w.ends - w.starts)) / 60 / s.slot_minutes)::int) i
    where w.restaurant_id = rid and w.weekday = extract(dow from day)
    union
    select x
    from public.reservations r
    cross join lateral generate_series(r.starts_at, r.starts_at + dur - interval '1 microsecond', step) x
    where r.restaurant_id = rid and r.status in ('confirmada', 'chegou')
      and (r.starts_at at time zone tz)::date = day
  )
  select sl.g, (
    select coalesce(sum(r.party), 0)::int from public.reservations r
    where r.restaurant_id = rid and r.status in ('confirmada', 'chegou')
      and r.starts_at <= sl.g and sl.g < r.starts_at + dur
  )
  from slots sl
  order by sl.g;
end
$$;

revoke execute on function public.check_reservation(uuid, timestamptz, int, text, uuid, timestamptz) from public, anon;
revoke execute on function public.book_reservation(uuid, timestamptz, int, text, text, text, text, uuid, boolean, timestamptz) from public, anon;
revoke execute on function public.change_reservation(uuid, timestamptz, int, boolean, timestamptz) from public, anon;
revoke execute on function public.set_reservation_status(uuid, text) from public, anon;
revoke execute on function public.cancel_reservation(uuid) from public, anon;
revoke execute on function public.free_slots_near(uuid, timestamptz, int, int, timestamptz) from public, anon;
revoke execute on function public.reserved_seats_by_slot(uuid, date) from public, anon;
grant execute on function public.check_reservation(uuid, timestamptz, int, text, uuid, timestamptz) to authenticated, service_role;
grant execute on function public.book_reservation(uuid, timestamptz, int, text, text, text, text, uuid, boolean, timestamptz) to authenticated, service_role;
grant execute on function public.change_reservation(uuid, timestamptz, int, boolean, timestamptz) to authenticated, service_role;
grant execute on function public.set_reservation_status(uuid, text) to authenticated, service_role;
grant execute on function public.cancel_reservation(uuid) to authenticated, service_role;
grant execute on function public.free_slots_near(uuid, timestamptz, int, int, timestamptz) to authenticated, service_role;
grant execute on function public.reserved_seats_by_slot(uuid, date) to authenticated, service_role;

-- ---------------------------------------------------------------------------------------------
-- bot_metrics: bot_reservations passa a contar as reservas feitas pelo bot no período.
create or replace function public.bot_metrics(rid uuid, since timestamptz)
returns table (replies int, avg_reply_seconds numeric, after_hours int, handoffs int, bot_reservations int)
language plpgsql stable security definer set search_path = '' as $$
declare
  tz text;
begin
  if not public.has_role(rid, array['dona', 'gerente', 'atendente', 'suporte']) then
    raise exception 'sem permissão' using errcode = '42501';
  end if;
  select r.timezone into tz from public.restaurants r where r.id = rid;

  return query
  with msgs as (
    select m.id, m.conversation_id, m.direction, m.created_at
    from public.messages m
    join public.conversations c on c.id = m.conversation_id
    where c.restaurant_id = rid and m.created_at >= since
  ),
  client as (
    select m.*, (m.created_at at time zone tz) as local_ts from msgs m where m.direction = 'client'
  ),
  paired as (
    select extract(epoch from (b.created_at - c.created_at)) as secs
    from client c
    cross join lateral (
      select x.created_at from public.messages x
      where x.conversation_id = c.conversation_id and x.direction = 'bot' and x.created_at > c.created_at
      order by x.created_at limit 1
    ) b
  ),
  after_h as (
    select count(*)::int as n from client c
    where exists (select 1 from public.opening_hours o where o.restaurant_id = rid)
      and not exists (
        select 1 from public.opening_hours o
        where o.restaurant_id = rid and (
          case when o.closes > o.opens then
            o.weekday = extract(dow from c.local_ts) and c.local_ts::time >= o.opens and c.local_ts::time < o.closes
          else
            (o.weekday = extract(dow from c.local_ts) and c.local_ts::time >= o.opens)
            or (o.weekday = (extract(dow from c.local_ts)::int + 6) % 7 and c.local_ts::time < o.closes)
          end
        )
      )
  )
  select
    (select count(*)::int from msgs where direction = 'bot'),
    (select round(avg(secs)::numeric, 1) from paired),
    (select n from after_h),
    (select count(*)::int from public.handoffs h where h.restaurant_id = rid and h.created_at >= since),
    (select count(*)::int from public.reservations r where r.restaurant_id = rid and r.source = 'bot' and r.created_at >= since);
end
$$;
