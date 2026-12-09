-- Hub da Aprile, financeiro (base): configuração, plano de contas (grupo do DRE → conta → folha), sócios,
-- lançamentos, vendas diárias, apelidos, recorrências, meses, auditoria, importações e cardápio; funções de
-- acesso, RLS e o plano-padrão semeado em cada restaurante.
--
-- Quem vê: dona e suporte tudo; gerente só com fin_settings.gerente_liberada e, mesmo assim, nunca folha de
-- sócio (partner_kind, na folha ou na conta acima dela) e nunca altera plano, metas, configuração ou mês;
-- atendente e cozinha nada. Dinheiro sempre em centavos (bigint).

-- ---------------------------------------------------------------------------------------------
-- Tabelas

create table public.fin_settings (
  restaurant_id uuid primary key references public.restaurants (id) on delete cascade,
  gerente_liberada boolean not null default false,
  metas jsonb not null default '{"cmv":[28,32],"cmo":[22,27],"aluguel":[5,8],"utilidades":[3,5],"marketing":[1,5],"administrativas":[1,5],"manutencao":[1,3],"impostos":[null,9],"tarifas":[null,3.5],"lucro":[10,15]}'::jsonb,
  opening_balance_cents bigint not null default 0,
  opening_balance_on date
);

create table public.fin_accounts (
  id uuid primary key default gen_random_uuid(),
  restaurant_id uuid not null references public.restaurants (id) on delete cascade,
  parent_id uuid,
  level text not null check (level in ('conta', 'folha')),
  name text not null check (btrim(name) <> ''),
  dre_group text not null check (dre_group in (
    'receita', 'deducoes', 'cmv_comida', 'cmv_bebidas', 'cmv_embalagens', 'cmo_eventual', 'tarifas', 'impostos',
    'ocupacao', 'utilidades', 'administrativas', 'marketing', 'manutencao', 'terceirizados', 'pessoal', 'retirada',
    'financeiras', 'nao_operacional', 'so_caixa')),
  partner_kind text check (partner_kind in (
    'aporte', 'emprestimo_socio', 'devolucao', 'consumo_socio', 'pro_labore', 'distribuicao')),
  affects_cash boolean not null default true,
  sort int not null default 0,
  active boolean not null default true,
  unique (restaurant_id, id),
  -- Conta fica na raiz (dentro do grupo); folha fica sempre dentro de uma conta do mesmo restaurante.
  check ((level = 'conta') = (parent_id is null)),
  foreign key (restaurant_id, parent_id) references public.fin_accounts (restaurant_id, id)
);
create index fin_accounts_restaurant on public.fin_accounts (restaurant_id, level, sort);
create index fin_accounts_parent on public.fin_accounts (parent_id);

create table public.fin_partners (
  id uuid primary key default gen_random_uuid(),
  restaurant_id uuid not null references public.restaurants (id) on delete cascade,
  name text not null check (btrim(name) <> ''),
  active boolean not null default true,
  unique (restaurant_id, id)
);

create table public.fin_imports (
  id uuid primary key default gen_random_uuid(),
  restaurant_id uuid not null references public.restaurants (id) on delete cascade,
  kind text not null check (kind in ('vendas', 'historico', 'cardapio')),
  file_name text not null,
  period_start date,
  period_end date,
  rows_read int not null default 0,
  rows_written int not null default 0,
  rows_pending int not null default 0,
  created_by uuid default auth.uid() references auth.users (id) on delete set null,
  created_at timestamptz not null default now(),
  unique (restaurant_id, id)
);
create index fin_imports_restaurant on public.fin_imports (restaurant_id, created_at desc);

create table public.fin_recurring (
  id uuid primary key default gen_random_uuid(),
  restaurant_id uuid not null references public.restaurants (id) on delete cascade,
  description text not null check (btrim(description) <> ''),
  supplier text,
  account_id uuid not null references public.fin_accounts (id),
  amount_cents bigint not null check (amount_cents > 0),
  due_day int not null check (due_day between 1 and 28),
  payment_method text check (payment_method in ('pix', 'dinheiro', 'boleto', 'cartao_pj', 'debito', 'transferencia')),
  active boolean not null default true,
  starts_on date not null,
  unique (restaurant_id, id)
);
create index fin_recurring_restaurant on public.fin_recurring (restaurant_id);

create table public.fin_entries (
  id uuid primary key default gen_random_uuid(),
  restaurant_id uuid not null references public.restaurants (id) on delete cascade,
  kind text not null check (kind in ('entrada', 'saida')),
  amount_cents bigint not null check (amount_cents > 0),
  description text not null default '',
  supplier text,
  account_id uuid not null references public.fin_accounts (id),
  partner_id uuid,
  competence_on date not null,
  due_on date,
  paid_on date,
  payment_method text check (payment_method in ('pix', 'dinheiro', 'boleto', 'cartao_pj', 'debito', 'transferencia')),
  status text not null default 'confirmado' check (status in ('a_conferir', 'confirmado', 'descartado')),
  origin text not null default 'manual' check (origin in ('manual', 'importacao', 'bot', 'sefaz', 'recorrencia')),
  receipt_path text,
  recurring_id uuid,
  import_id uuid,
  created_by uuid default auth.uid() references auth.users (id) on delete set null,
  reviewed_by uuid references auth.users (id) on delete set null,
  reviewed_at timestamptz,
  created_at timestamptz not null default now(),
  -- Sócio, recorrência e importação sempre do mesmo restaurante do lançamento.
  foreign key (restaurant_id, partner_id) references public.fin_partners (restaurant_id, id),
  foreign key (restaurant_id, recurring_id) references public.fin_recurring (restaurant_id, id) on delete set null (recurring_id),
  foreign key (restaurant_id, import_id) references public.fin_imports (restaurant_id, id) on delete set null (import_id)
);
create index fin_entries_competence on public.fin_entries (restaurant_id, competence_on);
create index fin_entries_paid on public.fin_entries (restaurant_id, paid_on);
create index fin_entries_due on public.fin_entries (restaurant_id, due_on) where paid_on is null;
create index fin_entries_account on public.fin_entries (account_id);
create index fin_entries_import on public.fin_entries (import_id);

create table public.fin_sales_daily (
  id uuid primary key default gen_random_uuid(),
  restaurant_id uuid not null references public.restaurants (id) on delete cascade,
  day date not null,
  payment_method text not null check (payment_method in ('dinheiro', 'pix', 'debito', 'credito', 'externa', 'fiado', 'nao_informado')),
  channel text not null check (channel in ('salao', 'delivery', 'eventos', 'dark_kitchen', 'couvert', 'lojinha', 'nao_informado')),
  amount_cents bigint not null,
  orders int check (orders >= 0),
  import_id uuid,
  unique (restaurant_id, day, payment_method, channel),
  foreign key (restaurant_id, import_id) references public.fin_imports (restaurant_id, id) on delete set null (import_id)
);

create table public.fin_aliases (
  restaurant_id uuid not null references public.restaurants (id) on delete cascade,
  text_norm text not null check (btrim(text_norm) <> ''),
  account_id uuid not null references public.fin_accounts (id) on delete cascade,
  primary key (restaurant_id, text_norm)
);

-- Mês = dia 1.
create table public.fin_months (
  restaurant_id uuid not null references public.restaurants (id) on delete cascade,
  month date not null check (extract(day from month) = 1),
  staff_count int check (staff_count >= 0),
  ticket_salao_cents bigint check (ticket_salao_cents >= 0),
  ticket_delivery_cents bigint check (ticket_delivery_cents >= 0),
  orders int check (orders >= 0),
  closed_at timestamptz,
  closed_by uuid references auth.users (id) on delete set null,
  primary key (restaurant_id, month)
);

create table public.fin_month_reopenings (
  id uuid primary key default gen_random_uuid(),
  restaurant_id uuid not null references public.restaurants (id) on delete cascade,
  month date not null check (extract(day from month) = 1),
  reason text not null check (btrim(reason) <> ''),
  by uuid references auth.users (id) on delete set null,
  at timestamptz not null default now()
);
create index fin_month_reopenings_restaurant on public.fin_month_reopenings (restaurant_id, month);

-- Sem chave para fin_entries: a auditoria fica mesmo depois de o lançamento ser excluído.
create table public.fin_audit (
  id uuid primary key default gen_random_uuid(),
  restaurant_id uuid not null references public.restaurants (id) on delete cascade,
  entry_id uuid not null,
  action text not null check (action in ('update', 'delete')),
  before jsonb not null,
  after jsonb,
  by uuid references auth.users (id) on delete set null,
  at timestamptz not null default now()
);
create index fin_audit_entry on public.fin_audit (restaurant_id, entry_id);

create table public.menu_items (
  id uuid primary key default gen_random_uuid(),
  restaurant_id uuid not null references public.restaurants (id) on delete cascade,
  name text not null check (btrim(name) <> ''),
  category text not null,
  saipos_code text,
  active boolean not null default true,
  unique (restaurant_id, id)
);

create table public.menu_item_prices (
  item_id uuid not null references public.menu_items (id) on delete cascade,
  since date not null,
  price_cents bigint not null check (price_cents >= 0),
  cost_cents bigint check (cost_cents >= 0),
  primary key (item_id, since)
);

create table public.menu_sales (
  id uuid primary key default gen_random_uuid(),
  restaurant_id uuid not null references public.restaurants (id) on delete cascade,
  item_id uuid not null,
  period_start date not null,
  period_end date not null,
  quantity int not null check (quantity >= 0),
  amount_cents bigint not null,
  import_id uuid,
  check (period_end >= period_start),
  unique (item_id, period_start, period_end),
  foreign key (restaurant_id, item_id) references public.menu_items (restaurant_id, id) on delete cascade,
  foreign key (restaurant_id, import_id) references public.fin_imports (restaurant_id, id) on delete set null (import_id)
);

-- ---------------------------------------------------------------------------------------------
-- Travas do plano de contas

-- Folha dentro de conta do mesmo grupo; grupo e nível não mudam depois de criados.
create function public.fin_accounts_check() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  p public.fin_accounts;
begin
  if tg_op = 'UPDATE' and (new.dre_group <> old.dre_group or new.level <> old.level or new.restaurant_id <> old.restaurant_id) then
    raise exception 'grupo, nível e restaurante da conta não mudam' using errcode = '23514';
  end if;
  if new.level = 'folha' then
    select * into p from public.fin_accounts a where a.id = new.parent_id;
    if p.id is null or p.level <> 'conta' or p.restaurant_id <> new.restaurant_id or p.dre_group <> new.dre_group then
      raise exception 'folha precisa ficar numa conta do mesmo grupo' using errcode = '23514';
    end if;
  end if;
  return new;
end
$$;
create trigger fin_accounts_check before insert or update on public.fin_accounts
  for each row execute function public.fin_accounts_check();

-- Lançamento, recorrência e apelido apontam para uma folha do mesmo restaurante.
create function public.fin_check_folha() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if not exists (
    select 1 from public.fin_accounts a
    where a.id = new.account_id and a.restaurant_id = new.restaurant_id and a.level = 'folha'
  ) then
    raise exception 'escolha uma folha do plano de contas deste restaurante' using errcode = '23514';
  end if;
  return new;
end
$$;
create trigger fin_entries_check_folha before insert or update on public.fin_entries
  for each row execute function public.fin_check_folha();
create trigger fin_recurring_check_folha before insert or update on public.fin_recurring
  for each row execute function public.fin_check_folha();
create trigger fin_aliases_check_folha before insert or update on public.fin_aliases
  for each row execute function public.fin_check_folha();

revoke execute on function public.fin_accounts_check() from public, anon, authenticated, service_role;
revoke execute on function public.fin_check_folha() from public, anon, authenticated, service_role;

-- ---------------------------------------------------------------------------------------------
-- Acesso

create function public.fin_can_admin(rid uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select public.has_role(rid, array['dona', 'suporte'])
$$;

create function public.fin_can_see(rid uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select public.fin_can_admin(rid)
    or (public.has_role(rid, array['gerente'])
        and coalesce((select s.gerente_liberada from public.fin_settings s where s.restaurant_id = rid), false))
$$;

create function public.fin_can_see_partners(rid uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select public.fin_can_admin(rid)
$$;

-- Folha (ou conta) de sócio: partner_kind nela ou na conta acima. Lê sem RLS, para a política da gerente não
-- tomar uma folha que ela não vê por folha comum.
create function public.fin_is_partner_account(aid uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (
    select 1 from public.fin_accounts a
    left join public.fin_accounts p on p.id = a.parent_id
    where a.id = aid and (a.partner_kind is not null or p.partner_kind is not null)
  )
$$;

-- Comprovante no bucket fin-comprovantes (caminho <restaurante>/...): quem vê o financeiro do restaurante,
-- menos o comprovante de um lançamento de sócio para quem não vê sócios.
create function public.fin_can_see_receipt(path text) returns boolean
language plpgsql stable security definer set search_path = '' as $$
declare
  seg text := split_part(path, '/', 1);
  rid uuid;
begin
  if seg !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
    return false;
  end if;
  rid := seg::uuid;
  if not public.fin_can_see(rid) then
    return false;
  end if;
  return public.fin_can_see_partners(rid) or not exists (
    select 1 from public.fin_entries e
    where e.restaurant_id = rid and e.receipt_path = path and public.fin_is_partner_account(e.account_id)
  );
end
$$;

revoke execute on function public.fin_can_admin(uuid) from public, anon;
revoke execute on function public.fin_can_see(uuid) from public, anon;
revoke execute on function public.fin_can_see_partners(uuid) from public, anon;
revoke execute on function public.fin_is_partner_account(uuid) from public, anon;
revoke execute on function public.fin_can_see_receipt(text) from public, anon;
grant execute on function public.fin_can_admin(uuid) to authenticated;
grant execute on function public.fin_can_see(uuid) to authenticated;
grant execute on function public.fin_can_see_partners(uuid) to authenticated;
grant execute on function public.fin_is_partner_account(uuid) to authenticated;
grant execute on function public.fin_can_see_receipt(text) to authenticated;

-- ---------------------------------------------------------------------------------------------
-- RLS

alter table public.fin_settings enable row level security;
alter table public.fin_accounts enable row level security;
alter table public.fin_partners enable row level security;
alter table public.fin_imports enable row level security;
alter table public.fin_recurring enable row level security;
alter table public.fin_entries enable row level security;
alter table public.fin_sales_daily enable row level security;
alter table public.fin_aliases enable row level security;
alter table public.fin_months enable row level security;
alter table public.fin_month_reopenings enable row level security;
alter table public.fin_audit enable row level security;
alter table public.menu_items enable row level security;
alter table public.menu_item_prices enable row level security;
alter table public.menu_sales enable row level security;

revoke all on public.fin_settings, public.fin_accounts, public.fin_partners, public.fin_imports, public.fin_recurring,
  public.fin_entries, public.fin_sales_daily, public.fin_aliases, public.fin_months, public.fin_month_reopenings,
  public.fin_audit, public.menu_items, public.menu_item_prices, public.menu_sales
  from anon, authenticated;
grant select, insert, update on public.fin_settings, public.fin_months to authenticated;
grant select, insert, update, delete on public.fin_accounts, public.fin_partners, public.fin_recurring, public.fin_entries,
  public.fin_sales_daily, public.fin_aliases, public.menu_items, public.menu_item_prices, public.menu_sales to authenticated;
-- Escritos só pelo servidor (importador, funções e gatilhos do financeiro).
grant select on public.fin_imports, public.fin_month_reopenings, public.fin_audit to authenticated;

-- Configuração e meses: leitura de quem vê; gravação só da dona/suporte.
create policy fin_settings_select on public.fin_settings for select to authenticated
  using (public.fin_can_see(restaurant_id));
create policy fin_settings_insert on public.fin_settings for insert to authenticated
  with check (public.fin_can_admin(restaurant_id));
create policy fin_settings_update on public.fin_settings for update to authenticated
  using (public.fin_can_admin(restaurant_id)) with check (public.fin_can_admin(restaurant_id));

create policy fin_months_select on public.fin_months for select to authenticated
  using (public.fin_can_see(restaurant_id));
create policy fin_months_insert on public.fin_months for insert to authenticated
  with check (public.fin_can_admin(restaurant_id));
create policy fin_months_update on public.fin_months for update to authenticated
  using (public.fin_can_admin(restaurant_id)) with check (public.fin_can_admin(restaurant_id));

-- Plano de contas: a gerente liberada vê as folhas comuns; folha e conta de sócio só quem vê sócios.
create policy fin_accounts_select on public.fin_accounts for select to authenticated
  using (public.fin_can_see(restaurant_id)
    and (public.fin_can_see_partners(restaurant_id) or not public.fin_is_partner_account(id)));
create policy fin_accounts_insert on public.fin_accounts for insert to authenticated
  with check (public.fin_can_admin(restaurant_id));
create policy fin_accounts_update on public.fin_accounts for update to authenticated
  using (public.fin_can_admin(restaurant_id)) with check (public.fin_can_admin(restaurant_id));
create policy fin_accounts_delete on public.fin_accounts for delete to authenticated
  using (public.fin_can_admin(restaurant_id));

create policy fin_partners_all on public.fin_partners for all to authenticated
  using (public.fin_can_see_partners(restaurant_id)) with check (public.fin_can_admin(restaurant_id));

-- Recorrências: gravação só da dona/suporte; leitura sem as de sócio para quem não vê sócios.
create policy fin_recurring_select on public.fin_recurring for select to authenticated
  using (public.fin_can_see(restaurant_id)
    and (public.fin_can_see_partners(restaurant_id) or not public.fin_is_partner_account(account_id)));
create policy fin_recurring_insert on public.fin_recurring for insert to authenticated
  with check (public.fin_can_admin(restaurant_id));
create policy fin_recurring_update on public.fin_recurring for update to authenticated
  using (public.fin_can_admin(restaurant_id)) with check (public.fin_can_admin(restaurant_id));
create policy fin_recurring_delete on public.fin_recurring for delete to authenticated
  using (public.fin_can_admin(restaurant_id));

-- Lançamentos e apelidos: quem vê lê e grava, fora das folhas de sócio para quem não vê sócios.
create policy fin_entries_all on public.fin_entries for all to authenticated
  using (public.fin_can_see(restaurant_id)
    and (public.fin_can_see_partners(restaurant_id) or not public.fin_is_partner_account(account_id)))
  with check (public.fin_can_see(restaurant_id)
    and (public.fin_can_see_partners(restaurant_id) or not public.fin_is_partner_account(account_id)));

create policy fin_aliases_all on public.fin_aliases for all to authenticated
  using (public.fin_can_see(restaurant_id)
    and (public.fin_can_see_partners(restaurant_id) or not public.fin_is_partner_account(account_id)))
  with check (public.fin_can_see(restaurant_id)
    and (public.fin_can_see_partners(restaurant_id) or not public.fin_is_partner_account(account_id)));

create policy fin_sales_daily_all on public.fin_sales_daily for all to authenticated
  using (public.fin_can_see(restaurant_id)) with check (public.fin_can_see(restaurant_id));

-- Só leitura, da dona/suporte.
create policy fin_imports_select on public.fin_imports for select to authenticated
  using (public.fin_can_admin(restaurant_id));
create policy fin_month_reopenings_select on public.fin_month_reopenings for select to authenticated
  using (public.fin_can_admin(restaurant_id));
create policy fin_audit_select on public.fin_audit for select to authenticated
  using (public.fin_can_admin(restaurant_id));

-- Cardápio: quem vê lê; pratos e preços só a dona/suporte gravam; vendas por período, quem vê.
create policy menu_items_select on public.menu_items for select to authenticated
  using (public.fin_can_see(restaurant_id));
create policy menu_items_insert on public.menu_items for insert to authenticated
  with check (public.fin_can_admin(restaurant_id));
create policy menu_items_update on public.menu_items for update to authenticated
  using (public.fin_can_admin(restaurant_id)) with check (public.fin_can_admin(restaurant_id));
create policy menu_items_delete on public.menu_items for delete to authenticated
  using (public.fin_can_admin(restaurant_id));

create policy menu_item_prices_select on public.menu_item_prices for select to authenticated
  using (exists (select 1 from public.menu_items i where i.id = item_id and public.fin_can_see(i.restaurant_id)));
create policy menu_item_prices_insert on public.menu_item_prices for insert to authenticated
  with check (exists (select 1 from public.menu_items i where i.id = item_id and public.fin_can_admin(i.restaurant_id)));
create policy menu_item_prices_update on public.menu_item_prices for update to authenticated
  using (exists (select 1 from public.menu_items i where i.id = item_id and public.fin_can_admin(i.restaurant_id)))
  with check (exists (select 1 from public.menu_items i where i.id = item_id and public.fin_can_admin(i.restaurant_id)));
create policy menu_item_prices_delete on public.menu_item_prices for delete to authenticated
  using (exists (select 1 from public.menu_items i where i.id = item_id and public.fin_can_admin(i.restaurant_id)));

create policy menu_sales_all on public.menu_sales for all to authenticated
  using (public.fin_can_see(restaurant_id)) with check (public.fin_can_see(restaurant_id));

-- ---------------------------------------------------------------------------------------------
-- Plano-padrão (união das planilhas) e configuração inicial. Só o servidor chama; não duplica.

create function public.fin_seed_default_plan(rid uuid) returns void
language plpgsql security definer set search_path = '' as $$
begin
  insert into public.fin_settings (restaurant_id) values (rid) on conflict (restaurant_id) do nothing;

  if exists (select 1 from public.fin_accounts a where a.restaurant_id = rid) then
    return;
  end if;

  insert into public.fin_accounts (restaurant_id, level, name, dre_group, partner_kind, sort)
  select rid, 'conta', c.name, c.grp, c.pk, c.ord
  from (values
    (10, 'Vendas', 'receita', null::text),
    (20, 'Deduções', 'deducoes', null),
    (30, 'CMV comida', 'cmv_comida', null),
    (40, 'CMV bebidas', 'cmv_bebidas', null),
    (50, 'Embalagens de venda', 'cmv_embalagens', null),
    (60, 'CMO eventual', 'cmo_eventual', null),
    (70, 'Tarifas de cartão', 'tarifas', null),
    (80, 'Impostos sobre venda', 'impostos', null),
    (90, 'Ocupação', 'ocupacao', null),
    (100, 'Utilidades', 'utilidades', null),
    (110, 'Administrativas', 'administrativas', null),
    (120, 'Marketing', 'marketing', null),
    (130, 'Manutenção', 'manutencao', null),
    (140, 'Terceirizados', 'terceirizados', null),
    (150, 'Pessoal', 'pessoal', null),
    (160, 'Pró-labore', 'retirada', 'pro_labore'),
    (170, 'Despesas financeiras', 'financeiras', null),
    (180, 'Investimentos', 'nao_operacional', null),
    (190, 'Empréstimos', 'nao_operacional', null),
    (200, 'Sócios', 'nao_operacional', null),
    (210, 'Parcelamento de impostos', 'nao_operacional', null),
    (220, 'Movimentos só de caixa', 'so_caixa', null)
  ) as c (ord, name, grp, pk);

  insert into public.fin_accounts (restaurant_id, parent_id, level, name, dre_group, partner_kind, affects_cash, sort)
  select rid, p.id, 'folha', f.name, p.dre_group, f.pk, f.cash, f.ord
  from (values
    ('Vendas', 1, 'Vendas em dinheiro', null::text, true),
    ('Vendas', 2, 'Vendas em Pix/transferência', null, true),
    ('Vendas', 3, 'Vendas no débito', null, true),
    ('Vendas', 4, 'Vendas no crédito', null, true),
    ('Vendas', 5, 'Vendas externas (eventos)', null, true),
    ('Vendas', 6, 'Vendas do fiado', null, true),
    ('Deduções', 1, 'Serviço 10%', null, true),
    ('Deduções', 2, 'Cortesias', null, true),
    ('Deduções', 3, 'Consumo dos sócios', 'consumo_socio', false),
    ('Deduções', 4, 'Permuta', null, true),
    ('CMV comida', 1, 'Carnes e frango', null, true),
    ('CMV comida', 2, 'Peixes e frutos do mar', null, true),
    ('CMV comida', 3, 'Hortifruti cozinha', null, true),
    ('CMV comida', 4, 'Estoque refrigerado', null, true),
    ('CMV comida', 5, 'Estoque seco', null, true),
    ('CMV comida', 6, 'Insumos', null, true),
    ('CMV comida', 7, 'Lojinha', null, true),
    ('CMV bebidas', 1, 'Alcoólicas', null, true),
    ('CMV bebidas', 2, 'Não alcoólicas', null, true),
    ('CMV bebidas', 3, 'Hortifruti bar', null, true),
    ('CMV bebidas', 4, 'Gelo', null, true),
    ('Embalagens de venda', 1, 'Embalagens', null, true),
    ('Embalagens de venda', 2, 'Descartáveis de venda', null, true),
    ('CMO eventual', 1, 'Diaristas', null, true),
    ('CMO eventual', 2, 'Couvert e bandas', null, true),
    ('CMO eventual', 3, 'Refeições das bandas', null, true),
    ('CMO eventual', 4, 'Entregadores', null, true),
    ('Tarifas de cartão', 1, 'Taxa de crédito', null, true),
    ('Tarifas de cartão', 2, 'Taxa de débito', null, true),
    ('Tarifas de cartão', 3, 'Taxa de Pix', null, true),
    ('Tarifas de cartão', 4, 'Antecipação', null, true),
    ('Impostos sobre venda', 1, 'Simples Nacional', null, true),
    ('Impostos sobre venda', 2, 'ICMS', null, true),
    ('Ocupação', 1, 'Aluguel', null, true),
    ('Ocupação', 2, 'IPTU', null, true),
    ('Ocupação', 3, 'Outros impostos e taxas', null, true),
    ('Utilidades', 1, 'Luz', null, true),
    ('Utilidades', 2, 'Água', null, true),
    ('Utilidades', 3, 'Telefone', null, true),
    ('Utilidades', 4, 'Gás', null, true),
    ('Administrativas', 1, 'Escritório', null, true),
    ('Administrativas', 2, 'Sistema (Saipos)', null, true),
    ('Administrativas', 3, 'Internet', null, true),
    ('Administrativas', 4, 'Seguro', null, true),
    ('Administrativas', 5, 'Viagens', null, true),
    ('Administrativas', 6, 'Aluguel de equipamentos', null, true),
    ('Administrativas', 7, 'Fretes', null, true),
    ('Administrativas', 8, 'Assinaturas', null, true),
    ('Administrativas', 9, 'Veículos', null, true),
    ('Administrativas', 10, 'Limpeza', null, true),
    ('Administrativas', 11, 'Alvarás', null, true),
    ('Administrativas', 12, 'Descartáveis gerais', null, true),
    ('Administrativas', 13, 'Outras despesas administrativas', null, true),
    ('Marketing', 1, 'Agência e anúncios', null, true),
    ('Marketing', 2, 'Cortesia de marketing', null, true),
    ('Marketing', 3, 'Impressões', null, true),
    ('Marketing', 4, 'Comissões', null, true),
    ('Manutenção', 1, 'Utensílios', null, true),
    ('Manutenção', 2, 'Manutenção de equipamentos', null, true),
    ('Manutenção', 3, 'Manutenção preventiva e prédio', null, true),
    ('Terceirizados', 1, 'Contabilidade', null, true),
    ('Terceirizados', 2, 'Consultoria', null, true),
    ('Terceirizados', 3, 'Lavanderia', null, true),
    ('Terceirizados', 4, 'Segurança', null, true),
    ('Terceirizados', 5, 'Lixo', null, true),
    ('Terceirizados', 6, 'Dedetização', null, true),
    ('Terceirizados', 7, 'Advocacia', null, true),
    ('Terceirizados', 8, 'Nutricionista', null, true),
    ('Pessoal', 1, 'Salários', null, true),
    ('Pessoal', 2, 'Vale-transporte', null, true),
    ('Pessoal', 3, 'DARF', null, true),
    ('Pessoal', 4, 'FGTS', null, true),
    ('Pessoal', 5, 'Salário-família', null, true),
    ('Pessoal', 6, 'Extras (A.N., H.E., DST)', null, true),
    ('Pessoal', 7, 'Férias', null, true),
    ('Pessoal', 8, '13º', null, true),
    ('Pessoal', 9, 'Provisão de 13º e férias', null, true),
    ('Pessoal', 10, 'Admissão e demissão', null, true),
    ('Pessoal', 11, 'Rescisão', null, true),
    ('Pessoal', 12, 'Medicina do trabalho', null, true),
    ('Pessoal', 13, 'Refeição dos funcionários', null, true),
    ('Pessoal', 14, 'Gratificação', null, true),
    ('Pessoal', 15, 'Retenções', null, true),
    ('Pessoal', 16, 'Alimentação de diretores', null, true),
    ('Pessoal', 17, 'Cursos', null, true),
    ('Pessoal', 18, 'Uniformes', null, true),
    ('Pró-labore', 1, 'Pró-labore', 'pro_labore', true),
    ('Despesas financeiras', 1, 'Juros', null, true),
    ('Despesas financeiras', 2, 'IOF', null, true),
    ('Despesas financeiras', 3, 'Tarifas e anuidades', null, true),
    ('Investimentos', 1, 'Mobiliário e louças', null, true),
    ('Investimentos', 2, 'Eletrônicos', null, true),
    ('Investimentos', 3, 'Consultoria e treinamento', null, true),
    ('Investimentos', 4, 'Obras', null, true),
    ('Investimentos', 5, 'Equipamentos', null, true),
    ('Empréstimos', 1, 'Entrada de empréstimo', null, true),
    ('Empréstimos', 2, 'Pagamento de empréstimo', null, true),
    ('Sócios', 1, 'Aporte', 'aporte', true),
    ('Sócios', 2, 'Empréstimo do sócio', 'emprestimo_socio', true),
    ('Sócios', 3, 'Devolução ao sócio', 'devolucao', true),
    ('Sócios', 4, 'Distribuição de lucro', 'distribuicao', true),
    ('Parcelamento de impostos', 1, 'Parcelamento de impostos', null, true),
    ('Movimentos só de caixa', 1, 'Recebimento de fiado', null, true)
  ) as f (conta, ord, name, pk, cash)
  join public.fin_accounts p on p.restaurant_id = rid and p.level = 'conta' and p.name = f.conta;
end
$$;

revoke execute on function public.fin_seed_default_plan(uuid) from public, anon, authenticated;
grant execute on function public.fin_seed_default_plan(uuid) to service_role;

create function public.fin_restaurants_seed() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  perform public.fin_seed_default_plan(new.id);
  return new;
end
$$;
revoke execute on function public.fin_restaurants_seed() from public, anon, authenticated, service_role;

create trigger fin_restaurants_seed after insert on public.restaurants
  for each row execute function public.fin_restaurants_seed();

select public.fin_seed_default_plan(r.id) from public.restaurants r;
