-- Hub da Aprile, bot de comprovantes (banco): grupos e mensagens do WhatsApp, lançamento sem conta até a
-- aprovação e aprovação só da dona/suporte. Os dados do bot são escritos só pelo servidor (service role).

-- ---------------------------------------------------------------------------------------------
-- Lançamento do bot nasce 'a_conferir' sem conta; só confirmado exige conta.
alter table public.fin_entries alter column account_id drop not null;
alter table public.fin_entries add constraint fin_entries_confirmado_com_conta
  check (status <> 'confirmado' or account_id is not null);

-- Sem conta não há o que conferir contra o plano: a checagem de folha vale só quando há conta
-- (recorrência e apelido seguem com account_id obrigatório pela coluna).
create or replace function public.fin_check_folha() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if new.account_id is null then
    return new;
  end if;
  if not exists (
    select 1 from public.fin_accounts a
    where a.id = new.account_id and a.restaurant_id = new.restaurant_id and a.level = 'folha'
  ) then
    raise exception 'escolha uma folha do plano de contas deste restaurante' using errcode = '23514';
  end if;
  return new;
end
$$;
revoke execute on function public.fin_check_folha() from public, anon, authenticated, service_role;

-- Aprovar (qualquer status -> confirmado, inclusive voltar de descartado) só dona/suporte. Sem usuário (service role, importador) não se aplica.
-- Mês fechado continua barrado pelo FIN01 (fin_month_guard).
create function public.fin_entries_approval() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if old.status <> 'confirmado' and new.status = 'confirmado'
     and auth.uid() is not null and not public.fin_can_admin(new.restaurant_id) then
    raise exception 'so_dona_aprova' using errcode = 'FINB2';
  end if;
  return new;
end
$$;
revoke execute on function public.fin_entries_approval() from public, anon, authenticated, service_role;

create trigger fin_entries_approval before update on public.fin_entries
  for each row execute function public.fin_entries_approval();

-- ---------------------------------------------------------------------------------------------
-- Tabelas do bot
create table public.fin_bot_groups (
  group_jid text primary key,
  name text not null default '',
  restaurant_id uuid references public.restaurants (id) on delete set null,
  active boolean not null default true,
  created_at timestamptz not null default now(),
  linked_at timestamptz
);
create index fin_bot_groups_restaurant on public.fin_bot_groups (restaurant_id);

create table public.fin_bot_messages (
  id uuid primary key default gen_random_uuid(),
  external_id text not null unique,
  group_jid text not null references public.fin_bot_groups (group_jid),
  restaurant_id uuid not null references public.restaurants (id) on delete cascade,
  sender_phone text not null default '',
  sender_name text not null default '',
  kind text not null check (kind in ('imagem', 'pdf', 'texto')),
  text text not null default '',
  media_path text,
  status text not null default 'recebida' check (status in ('recebida', 'lancada', 'ignorada', 'erro')),
  error text,
  entry_id uuid references public.fin_entries (id) on delete set null,
  duplicate_of uuid references public.fin_entries (id) on delete set null,
  created_at timestamptz not null default now(),
  processed_at timestamptz
);
create index fin_bot_messages_status on public.fin_bot_messages (restaurant_id, status, created_at);
create index fin_bot_messages_group on public.fin_bot_messages (group_jid);
create index fin_bot_messages_entry on public.fin_bot_messages (entry_id);
create index fin_bot_messages_duplicate on public.fin_bot_messages (duplicate_of);

-- O usuário é suporte (ativo) em algum restaurante: vê os grupos ainda sem restaurante.
-- Security definer porque members tem RLS.
create function public.fin_bot_is_support() returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (
    select 1 from public.members m
    where m.user_id = auth.uid() and m.role = 'suporte' and m.active
  )
$$;
revoke execute on function public.fin_bot_is_support() from public, anon;
grant execute on function public.fin_bot_is_support() to authenticated;

alter table public.fin_bot_groups enable row level security;
alter table public.fin_bot_messages enable row level security;
revoke all on public.fin_bot_groups, public.fin_bot_messages from anon, authenticated;
grant select on public.fin_bot_groups, public.fin_bot_messages to authenticated;

create policy fin_bot_groups_select on public.fin_bot_groups for select to authenticated
  using (public.has_role(restaurant_id, array['suporte'])
    or (restaurant_id is null and public.fin_bot_is_support()));
create policy fin_bot_messages_select on public.fin_bot_messages for select to authenticated
  using (public.fin_can_admin(restaurant_id));

-- ---------------------------------------------------------------------------------------------
-- Funções (única porta de escrita do app)
create function public.fin_bot_link_group(p_group_jid text, rid uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare
  cur uuid;
begin
  if not public.has_role(rid, array['suporte']) then
    raise exception 'sem acesso' using errcode = '42501';
  end if;
  select g.restaurant_id into cur from public.fin_bot_groups g where g.group_jid = p_group_jid for update;
  if not found then
    raise exception 'grupo_inexistente' using errcode = 'P0002';
  end if;
  if cur is not null and cur <> rid then
    raise exception 'grupo_de_outro_restaurante' using errcode = 'FINB1';
  end if;
  update public.fin_bot_groups
  set restaurant_id = rid, linked_at = coalesce(case when cur = rid then linked_at end, now()), active = true
  where group_jid = p_group_jid;
end
$$;

create function public.fin_bot_unlink_group(p_group_jid text) returns void
language plpgsql security definer set search_path = '' as $$
declare
  cur uuid;
begin
  select g.restaurant_id into cur from public.fin_bot_groups g where g.group_jid = p_group_jid for update;
  if not found or cur is null or not public.has_role(cur, array['suporte']) then
    raise exception 'sem acesso' using errcode = '42501';
  end if;
  update public.fin_bot_groups set restaurant_id = null, linked_at = null where group_jid = p_group_jid;
end
$$;

create function public.fin_bot_dismiss(p_id uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare
  m public.fin_bot_messages;
begin
  select * into m from public.fin_bot_messages x where x.id = p_id for update;
  if not found or not public.fin_can_admin(m.restaurant_id) then
    raise exception 'sem acesso' using errcode = '42501';
  end if;
  if not (m.status = 'erro' or (m.status = 'recebida' and m.created_at < now() - interval '10 minutes')) then
    raise exception 'mensagem_nao_dispensavel' using errcode = '22023';
  end if;
  update public.fin_bot_messages set status = 'ignorada', processed_at = coalesce(processed_at, now()) where id = p_id;
end
$$;

revoke execute on function public.fin_bot_link_group(text, uuid) from public, anon;
revoke execute on function public.fin_bot_unlink_group(text) from public, anon;
revoke execute on function public.fin_bot_dismiss(uuid) from public, anon;
grant execute on function public.fin_bot_link_group(text, uuid) to authenticated;
grant execute on function public.fin_bot_unlink_group(text) to authenticated;
grant execute on function public.fin_bot_dismiss(uuid) to authenticated;
