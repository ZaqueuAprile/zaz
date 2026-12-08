-- Hub da Aprile, bot: horário estruturado, passagens registradas, volta para o bot e métricas.

-- Horário de funcionamento: várias faixas por dia; closes < opens passa da meia-noite.
create table public.opening_hours (
  id uuid primary key default gen_random_uuid(),
  restaurant_id uuid not null references public.restaurants (id) on delete cascade,
  weekday smallint not null check (weekday between 0 and 6), -- 0 = domingo
  opens time not null,
  closes time not null check (closes <> opens)
);
create index opening_hours_restaurant on public.opening_hours (restaurant_id, weekday);

-- Passagens para a equipe, uma linha por vez que o bot chamou uma pessoa.
create table public.handoffs (
  id uuid primary key default gen_random_uuid(),
  restaurant_id uuid not null references public.restaurants (id) on delete cascade,
  conversation_id uuid not null references public.conversations (id) on delete cascade,
  reason text not null,
  last_text text not null default '',
  created_at timestamptz not null default now(),
  seen_at timestamptz
);
create index handoffs_restaurant_created on public.handoffs (restaurant_id, created_at desc);

alter table public.opening_hours enable row level security;
alter table public.handoffs enable row level security;
revoke all on public.opening_hours, public.handoffs from anon, authenticated;
grant select on public.opening_hours to authenticated;
grant select on public.handoffs to authenticated;
grant update (seen_at) on public.handoffs to authenticated;

create policy opening_hours_select on public.opening_hours for select to authenticated
  using (public.my_role(restaurant_id) is not null);

-- Cozinha não vê dados do bot.
create policy handoffs_select on public.handoffs for select to authenticated
  using (public.has_role(restaurant_id, array['dona', 'gerente', 'atendente', 'suporte']));
create policy handoffs_update on public.handoffs for update to authenticated
  using (public.has_role(restaurant_id, array['dona', 'gerente', 'atendente', 'suporte']))
  with check (public.has_role(restaurant_id, array['dona', 'gerente', 'atendente', 'suporte']));

-- A equipe devolve a conversa ao bot: zera a pausa.
create function public.return_to_bot(conv uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare
  rid uuid;
begin
  select c.restaurant_id into rid from public.conversations c where c.id = conv;
  if rid is null or not public.has_role(rid, array['dona', 'gerente', 'atendente', 'suporte']) then
    raise exception 'sem permissão' using errcode = '42501';
  end if;
  update public.conversations set paused_until = null where id = conv;
end
$$;
revoke execute on function public.return_to_bot(uuid) from public, anon;
grant execute on function public.return_to_bot(uuid) to authenticated;

-- Métricas do bot no período. after_hours: mensagem de cliente fora das faixas de opening_hours,
-- no fuso do restaurante; a parte de uma faixa depois da meia-noite pertence ao dia anterior.
-- Sem nenhuma faixa cadastrada, after_hours = 0.
create function public.bot_metrics(rid uuid, since timestamptz)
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
    0;
end
$$;
revoke execute on function public.bot_metrics(uuid, timestamptz) from public, anon;
grant execute on function public.bot_metrics(uuid, timestamptz) to authenticated;
