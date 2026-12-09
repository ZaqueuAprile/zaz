-- Hub da Aprile, ficha técnica por ingrediente (banco): insumos e preços, preparos, linhas de receita
-- (de prato ou de preparo), ligação produto da nota -> insumo e trava contra ciclo entre preparos.
-- Tudo só para dona/suporte (fin_can_admin); a gerente não lê nem escreve nada.

create table public.fin_insumos (
  id uuid primary key default gen_random_uuid(),
  restaurant_id uuid not null references public.restaurants (id) on delete cascade,
  nome text not null check (btrim(nome) <> ''),
  unidade text not null check (unidade in ('kg', 'L', 'un')),
  ativo boolean not null default true,
  unique (restaurant_id, id)
);
create unique index fin_insumos_nome on public.fin_insumos (restaurant_id, lower(nome));

create table public.fin_insumo_precos (
  insumo_id uuid not null,
  restaurant_id uuid not null,
  desde date not null,
  preco_cents bigint not null check (preco_cents >= 0),
  origem text not null check (origem in ('manual', 'nota')),
  nfe_item_id uuid references public.fin_nfe_itens (id) on delete set null,
  primary key (insumo_id, desde, origem),
  foreign key (restaurant_id, insumo_id) references public.fin_insumos (restaurant_id, id) on delete cascade
);

create table public.fin_preparos (
  id uuid primary key default gen_random_uuid(),
  restaurant_id uuid not null references public.restaurants (id) on delete cascade,
  nome text not null check (btrim(nome) <> ''),
  rendimento numeric not null check (rendimento > 0),
  unidade_rendimento text not null check (unidade_rendimento in ('g', 'mL', 'un')),
  ativo boolean not null default true,
  unique (restaurant_id, id)
);
create unique index fin_preparos_nome on public.fin_preparos (restaurant_id, lower(nome));

create table public.fin_receita_linhas (
  id uuid primary key default gen_random_uuid(),
  restaurant_id uuid not null references public.restaurants (id) on delete cascade,
  menu_item_id uuid,
  preparo_id uuid,
  insumo_id uuid,
  componente_preparo_id uuid,
  quantidade numeric not null check (quantidade > 0),
  fator_correcao numeric not null default 1 check (fator_correcao >= 1),
  ordem int not null default 0,
  check (num_nonnulls(menu_item_id, preparo_id) = 1),
  check (num_nonnulls(insumo_id, componente_preparo_id) = 1),
  foreign key (restaurant_id, menu_item_id) references public.menu_items (restaurant_id, id) on delete cascade,
  foreign key (restaurant_id, preparo_id) references public.fin_preparos (restaurant_id, id) on delete cascade,
  foreign key (restaurant_id, insumo_id) references public.fin_insumos (restaurant_id, id) on delete restrict,
  foreign key (restaurant_id, componente_preparo_id) references public.fin_preparos (restaurant_id, id) on delete restrict
);
create index fin_receita_linhas_prato on public.fin_receita_linhas (restaurant_id, menu_item_id);
create index fin_receita_linhas_preparo on public.fin_receita_linhas (restaurant_id, preparo_id);
create index fin_receita_linhas_preparo_id on public.fin_receita_linhas (preparo_id) where preparo_id is not null;
create index fin_receita_linhas_insumo on public.fin_receita_linhas (restaurant_id, insumo_id);
create index fin_receita_linhas_componente on public.fin_receita_linhas (restaurant_id, componente_preparo_id);

create table public.fin_insumo_ligacoes (
  restaurant_id uuid not null references public.restaurants (id) on delete cascade,
  emitente_cnpj text not null,
  codigo text not null,
  insumo_id uuid,
  fator numeric,
  primary key (restaurant_id, emitente_cnpj, codigo),
  check ((insumo_id is null and fator is null) or (insumo_id is not null and fator is not null and fator > 0)),
  foreign key (restaurant_id, insumo_id) references public.fin_insumos (restaurant_id, id) on delete cascade
);

-- ---------------------------------------------------------------------------------------------
-- Um preparo não pode depender de si mesmo, direta ou indiretamente.
create function public.fin_receita_sem_ciclo() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  perform pg_advisory_xact_lock(hashtext(new.restaurant_id::text));
  if new.componente_preparo_id is null or new.preparo_id is null then
    return new;
  end if;
  if new.componente_preparo_id = new.preparo_id then
    raise exception 'ciclo_preparo';
  end if;
  if exists (
    with recursive descendentes (preparo_id) as (
      select new.componente_preparo_id
      union
      select l.componente_preparo_id
      from public.fin_receita_linhas l
      join descendentes d on l.preparo_id = d.preparo_id
      where l.componente_preparo_id is not null and l.id <> new.id
    )
    select 1 from descendentes where preparo_id = new.preparo_id
  ) then
    raise exception 'ciclo_preparo';
  end if;
  return new;
end
$$;
revoke execute on function public.fin_receita_sem_ciclo() from public, anon, authenticated;

create trigger fin_receita_sem_ciclo before insert or update on public.fin_receita_linhas
  for each row execute function public.fin_receita_sem_ciclo();

-- ---------------------------------------------------------------------------------------------
-- RLS: só dona/suporte.
alter table public.fin_insumos enable row level security;
alter table public.fin_insumo_precos enable row level security;
alter table public.fin_preparos enable row level security;
alter table public.fin_receita_linhas enable row level security;
alter table public.fin_insumo_ligacoes enable row level security;

revoke all on public.fin_insumos, public.fin_insumo_precos, public.fin_preparos, public.fin_receita_linhas,
  public.fin_insumo_ligacoes from anon, authenticated;
grant select, insert, update, delete on public.fin_insumos, public.fin_insumo_precos, public.fin_preparos,
  public.fin_receita_linhas, public.fin_insumo_ligacoes to authenticated;

create policy fin_insumos_select on public.fin_insumos for select to authenticated using (public.fin_can_admin(restaurant_id));
create policy fin_insumos_insert on public.fin_insumos for insert to authenticated with check (public.fin_can_admin(restaurant_id));
create policy fin_insumos_update on public.fin_insumos for update to authenticated
  using (public.fin_can_admin(restaurant_id)) with check (public.fin_can_admin(restaurant_id));
create policy fin_insumos_delete on public.fin_insumos for delete to authenticated using (public.fin_can_admin(restaurant_id));

create policy fin_insumo_precos_select on public.fin_insumo_precos for select to authenticated using (public.fin_can_admin(restaurant_id));
create policy fin_insumo_precos_insert on public.fin_insumo_precos for insert to authenticated with check (public.fin_can_admin(restaurant_id));
create policy fin_insumo_precos_update on public.fin_insumo_precos for update to authenticated
  using (public.fin_can_admin(restaurant_id)) with check (public.fin_can_admin(restaurant_id));
create policy fin_insumo_precos_delete on public.fin_insumo_precos for delete to authenticated using (public.fin_can_admin(restaurant_id));

create policy fin_preparos_select on public.fin_preparos for select to authenticated using (public.fin_can_admin(restaurant_id));
create policy fin_preparos_insert on public.fin_preparos for insert to authenticated with check (public.fin_can_admin(restaurant_id));
create policy fin_preparos_update on public.fin_preparos for update to authenticated
  using (public.fin_can_admin(restaurant_id)) with check (public.fin_can_admin(restaurant_id));
create policy fin_preparos_delete on public.fin_preparos for delete to authenticated using (public.fin_can_admin(restaurant_id));

create policy fin_receita_linhas_select on public.fin_receita_linhas for select to authenticated using (public.fin_can_admin(restaurant_id));
create policy fin_receita_linhas_insert on public.fin_receita_linhas for insert to authenticated with check (public.fin_can_admin(restaurant_id));
create policy fin_receita_linhas_update on public.fin_receita_linhas for update to authenticated
  using (public.fin_can_admin(restaurant_id)) with check (public.fin_can_admin(restaurant_id));
create policy fin_receita_linhas_delete on public.fin_receita_linhas for delete to authenticated using (public.fin_can_admin(restaurant_id));

create policy fin_insumo_ligacoes_select on public.fin_insumo_ligacoes for select to authenticated using (public.fin_can_admin(restaurant_id));
create policy fin_insumo_ligacoes_insert on public.fin_insumo_ligacoes for insert to authenticated with check (public.fin_can_admin(restaurant_id));
create policy fin_insumo_ligacoes_update on public.fin_insumo_ligacoes for update to authenticated
  using (public.fin_can_admin(restaurant_id)) with check (public.fin_can_admin(restaurant_id));
create policy fin_insumo_ligacoes_delete on public.fin_insumo_ligacoes for delete to authenticated using (public.fin_can_admin(restaurant_id));
