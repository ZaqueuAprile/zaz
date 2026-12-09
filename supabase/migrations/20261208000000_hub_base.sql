-- Hub da Aprile, base: código do restaurante, segredos só do servidor, membros (pessoa × restaurante × função) e RLS.
-- Depende de auth.users e auth.uid(), que o Supabase já tem.

-- Código do restaurante para o login por PIN: 6 caracteres sem 0/O/1/I/L.
-- Roda com os direitos de quem insere (a service role, que vê todos os restaurantes).
create function public.gen_restaurant_code() returns text
language plpgsql volatile set search_path = '' as $$
declare
  alphabet constant text := 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
  c text;
begin
  loop
    c := '';
    for i in 1..6 loop
      c := c || substr(alphabet, 1 + floor(random() * length(alphabet))::int, 1);
    end loop;
    exit when not exists (select 1 from public.restaurants r where r.code = c);
  end loop;
  return c;
end
$$;

alter table public.restaurants add column code text;
update public.restaurants set code = public.gen_restaurant_code() where code is null;
alter table public.restaurants
  alter column code set default public.gen_restaurant_code(),
  alter column code set not null,
  add constraint restaurants_code_key unique (code),
  add constraint restaurants_code_format check (code ~ '^[ABCDEFGHJKMNPQRSTUVWXYZ23456789]{6}$');

-- Token da uazapi: sai de restaurants (que o navegador passa a ler) e fica só no servidor.
create table public.restaurant_secrets (
  restaurant_id uuid primary key references public.restaurants (id) on delete cascade,
  instance_token text not null
);
insert into public.restaurant_secrets (restaurant_id, instance_token)
  select id, instance_token from public.restaurants;
alter table public.restaurants drop column instance_token;

-- Membros: uma linha por pessoa em cada restaurante.
create table public.members (
  id uuid primary key default gen_random_uuid(),
  restaurant_id uuid not null references public.restaurants (id) on delete cascade,
  user_id uuid references auth.users (id) on delete set null,
  role text not null check (role in ('dona', 'gerente', 'atendente', 'cozinha', 'suporte')),
  name text not null,
  phone text,
  email text,
  active boolean not null default true,
  pin_hash text,
  pin_failures int not null default 0,
  pin_locked_until timestamptz,
  created_at timestamptz not null default now(),
  unique (restaurant_id, user_id)
);
create index members_user on public.members (user_id);

-- Tentativas erradas de PIN, para o limite por restaurante (usado só pela Edge Function).
create table public.pin_attempts (
  id bigint generated always as identity primary key,
  restaurant_id uuid not null references public.restaurants (id) on delete cascade,
  at timestamptz not null default now()
);
create index pin_attempts_restaurant_at on public.pin_attempts (restaurant_id, at desc);

-- Função do usuário atual no restaurante (null se não é membro ou está desativado).
create function public.my_role(rid uuid) returns text
language sql stable security definer set search_path = '' as $$
  select m.role from public.members m
  where m.restaurant_id = rid and m.user_id = auth.uid() and m.active
$$;

create function public.has_role(rid uuid, roles text[]) returns boolean
language sql stable security definer set search_path = '' as $$
  select coalesce(public.my_role(rid) = any (roles), false)
$$;

revoke execute on function public.my_role(uuid) from public, anon;
revoke execute on function public.has_role(uuid, text[]) from public, anon;
grant execute on function public.my_role(uuid) to authenticated;
grant execute on function public.has_role(uuid, text[]) to authenticated;

-- Equipe visível para os membros ativos do mesmo restaurante, sem as colunas de PIN.
-- View com os direitos do dono (sem security_invoker): o filtro de acesso é o where.
create view public.members_public as
  select id, restaurant_id, user_id, role, name, phone, email, active, created_at
  from public.members
  where public.my_role(restaurant_id) is not null;

-- RLS. Tabelas só do servidor: ligado e sem política, e sem privilégios para anon/authenticated.
alter table public.restaurant_secrets enable row level security;
alter table public.members enable row level security;
alter table public.pin_attempts enable row level security;
revoke all on public.restaurant_secrets, public.members, public.pin_attempts from anon, authenticated;

revoke all on public.members_public from anon, authenticated;
grant select on public.members_public to authenticated;

grant select on public.restaurants, public.knowledge, public.conversations, public.messages to authenticated;

create policy restaurants_select on public.restaurants for select to authenticated
  using (public.my_role(id) is not null);

create policy knowledge_select on public.knowledge for select to authenticated
  using (public.my_role(restaurant_id) is not null);

-- Cozinha não lê conversas nem mensagens.
create policy conversations_select on public.conversations for select to authenticated
  using (public.has_role(restaurant_id, array['dona', 'gerente', 'atendente', 'suporte']));

create policy messages_select on public.messages for select to authenticated
  using (exists (
    select 1 from public.conversations c
    where c.id = conversation_id
      and public.has_role(c.restaurant_id, array['dona', 'gerente', 'atendente', 'suporte'])
  ));
