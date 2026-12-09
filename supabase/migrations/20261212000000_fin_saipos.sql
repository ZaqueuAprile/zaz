-- Hub da Aprile, leitores das planilhas do Saipos (banco): pedidos por dia e origem (arquivo "Vendas por
-- período") com a taxa de serviço do mês, apelidos de pratos e os novos tipos de importação.
-- Tudo só para dona/suporte (fin_can_admin). As tabelas novas são lidas pelo app e gravadas só pelas funções.
-- Erros das funções de importação: raise exception '<codigo>' using errcode = 'P0001', detail = <json>.

-- ---------------------------------------------------------------------------------------------
-- Tipos de importação

alter table public.fin_imports drop constraint fin_imports_kind_check;
alter table public.fin_imports add constraint fin_imports_kind_check check (kind in (
  'vendas', 'historico', 'cardapio', 'saipos_pagamentos', 'saipos_periodo', 'saipos_itens'));

-- ---------------------------------------------------------------------------------------------
-- Nome normalizado (casamento de pratos): sem acento, minúsculo, espaços simples, sem espaço nas pontas.

create function public.fin_norm_nome(s text) returns text
language sql immutable security definer set search_path = '' as $$
  select btrim(regexp_replace(lower(translate(s,
    'áàâãäéèêëíìîïóòôõöúùûüçÁÀÂÃÄÉÈÊËÍÌÎÏÓÒÔÕÖÚÙÛÜÇ',
    'aaaaaeeeeiiiiooooouuuucAAAAAEEEEIIIIOOOOOUUUUC')), '\s+', ' ', 'g'))
$$;
revoke execute on function public.fin_norm_nome(text) from public, anon;
grant execute on function public.fin_norm_nome(text) to authenticated;

-- ---------------------------------------------------------------------------------------------
-- Tabelas

-- Pedidos não cancelados do arquivo "Vendas por período", somados por dia de venda e origem.
-- Alimenta a taxa de serviço, o número de pedidos (fin_sales_days) e a repartição das vendas por origem.
create table public.fin_saipos_pedidos (
  restaurant_id uuid not null references public.restaurants (id) on delete cascade,
  day date not null,
  channel text not null check (channel in ('salao', 'delivery', 'eventos', 'dark_kitchen', 'couvert', 'lojinha', 'nao_informado')),
  total_cents bigint not null check (total_cents >= 0),
  taxa_cents bigint not null check (taxa_cents >= 0),
  pedidos int not null check (pedidos >= 0),
  import_id uuid,
  primary key (restaurant_id, day, channel),
  foreign key (restaurant_id, import_id) references public.fin_imports (restaurant_id, id) on delete set null (import_id)
);
create index fin_saipos_pedidos_import on public.fin_saipos_pedidos (import_id);

-- Apelido de prato: nome normalizado (fin_norm_nome) do Saipos → prato do cardápio.
create table public.menu_aliases (
  restaurant_id uuid not null references public.restaurants (id) on delete cascade,
  name_norm text not null check (btrim(name_norm) <> ''),
  item_id uuid not null,
  primary key (restaurant_id, name_norm),
  foreign key (restaurant_id, item_id) references public.menu_items (restaurant_id, id) on delete cascade
);
create index menu_aliases_item on public.menu_aliases (restaurant_id, item_id);

-- RLS: leitura só dona/suporte; escrita só pelas funções (security definer).
alter table public.fin_saipos_pedidos enable row level security;
alter table public.menu_aliases enable row level security;

revoke all on public.fin_saipos_pedidos, public.menu_aliases from anon, authenticated;
grant select on public.fin_saipos_pedidos, public.menu_aliases to authenticated;

create policy fin_saipos_pedidos_select on public.fin_saipos_pedidos for select to authenticated
  using (public.fin_can_admin(restaurant_id));
create policy menu_aliases_select on public.menu_aliases for select to authenticated
  using (public.fin_can_admin(restaurant_id));

-- ---------------------------------------------------------------------------------------------
-- Leitura do payload (internas): nulo quando o valor não serve.

-- Data 'aaaa-mm-dd' válida.
create function public.fin_saipos_data(v jsonb) returns date
language plpgsql immutable security definer set search_path = '' as $$
begin
  if jsonb_typeof(v) is distinct from 'string' or (v #>> '{}') !~ '^\d{4}-\d{2}-\d{2}$' then
    return null;
  end if;
  return (v #>> '{}')::date;
exception when invalid_datetime_format or datetime_field_overflow then
  return null;
end
$$;
revoke execute on function public.fin_saipos_data(jsonb) from public, anon, authenticated;

-- Número inteiro não negativo.
create function public.fin_saipos_inteiro(v jsonb) returns bigint
language sql immutable security definer set search_path = '' as $$
  select case when jsonb_typeof(v) = 'number' and (v #>> '{}')::numeric >= 0
    and (v #>> '{}')::numeric = trunc((v #>> '{}')::numeric)
    and (v #>> '{}')::numeric <= 9223372036854775807
    then (v #>> '{}')::numeric::bigint end
$$;
revoke execute on function public.fin_saipos_inteiro(jsonb) from public, anon, authenticated;

-- ---------------------------------------------------------------------------------------------
-- Taxa de serviço do mês (interna): um lançamento 'saida' na folha "Serviço 10%", identificado por folha +
-- origem 'importacao' + descrição "Taxa de serviço — Saipos" + competência no mês. Valor = soma de
-- taxa_cents do mês inteiro em fin_saipos_pedidos; competência no último dia do mês, vencimento no dia 5 do
-- mês seguinte. Soma 0 apaga o lançamento; lançamento já pago só muda valor e importação. Devolve a soma.
create function public.fin_saipos_refazer_taxa(rid uuid, mes date, import uuid) returns bigint
language plpgsql security definer set search_path = '' as $$
declare
  ini date := date_trunc('month', mes)::date;
  ult date := (date_trunc('month', mes) + interval '1 month - 1 day')::date;
  total bigint;
  conta uuid;
  e public.fin_entries;
begin
  select coalesce(sum(s.taxa_cents), 0)::bigint into total
  from public.fin_saipos_pedidos s
  where s.restaurant_id = rid and s.day between ini and ult;

  select a.id into conta
  from public.fin_accounts a
  where a.restaurant_id = rid and a.level = 'folha' and a.name = 'Serviço 10%'
  order by a.active desc, a.sort, a.id
  limit 1;
  if conta is null then
    raise exception 'conta_servico_ausente' using errcode = 'P0001', detail = '{}';
  end if;

  select * into e
  from public.fin_entries x
  where x.restaurant_id = rid and x.account_id = conta and x.origin = 'importacao'
    and x.description = 'Taxa de serviço — Saipos' and x.competence_on between ini and ult
  order by x.created_at, x.id
  limit 1
  for update;

  if total = 0 then
    if e.id is not null then
      delete from public.fin_entries x where x.id = e.id;
    end if;
  elsif e.id is null then
    insert into public.fin_entries (restaurant_id, kind, amount_cents, description, account_id, competence_on, due_on,
      paid_on, status, origin, import_id)
    values (rid, 'saida', total, 'Taxa de serviço — Saipos', conta, ult, ult + 5, null, 'confirmado', 'importacao', import);
  elsif e.paid_on is not null then
    update public.fin_entries x set amount_cents = total, import_id = import where x.id = e.id;
  else
    update public.fin_entries x set amount_cents = total, import_id = import, competence_on = ult, due_on = ult + 5
    where x.id = e.id;
  end if;
  return total;
end
$$;
revoke execute on function public.fin_saipos_refazer_taxa(uuid, date, uuid) from public, anon, authenticated;

-- ---------------------------------------------------------------------------------------------
-- Arquivo "Vendas por período".
-- p = {arquivo, inicio, fim, linhas_lidas, dias: [{dia, channel, total_cents, taxa_cents, pedidos}]}.
-- Substitui os pedidos de inicio..fim e refaz a taxa de cada mês de inicio..fim.
-- Devolve {import_id, dias (dias distintos gravados), taxa: [{mes: 'aaaa-mm-01', cents}]}.
create function public.fin_saipos_periodo(rid uuid, p jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  inicio date;
  fim date;
  lidas bigint;
  d jsonb;
  dia date;
  fechados text[];
  imp uuid;
  mes date;
  taxa jsonb := '[]'::jsonb;
begin
  -- 1. Acesso.
  if not public.fin_can_admin(rid) then
    raise exception 'sem acesso' using errcode = '42501';
  end if;

  -- 2. Payload.
  if jsonb_typeof(p) is distinct from 'object'
     or jsonb_typeof(p->'arquivo') is distinct from 'string' or btrim(p->>'arquivo') = ''
     or jsonb_typeof(p->'dias') is distinct from 'array' then
    raise exception 'formato_invalido' using errcode = 'P0001', detail = jsonb_build_object('motivo', 'cabecalho')::text;
  end if;
  inicio := public.fin_saipos_data(p->'inicio');
  fim := public.fin_saipos_data(p->'fim');
  lidas := public.fin_saipos_inteiro(p->'linhas_lidas');
  if inicio is null or fim is null or fim < inicio or lidas is null or lidas > 2147483647 then
    raise exception 'formato_invalido' using errcode = 'P0001', detail = jsonb_build_object('motivo', 'periodo')::text;
  end if;
  for d in select x from jsonb_array_elements(p->'dias') x loop
    dia := public.fin_saipos_data(d->'dia');
    if jsonb_typeof(d) is distinct from 'object' or dia is null or dia not between inicio and fim
       or coalesce(d->>'channel', '') not in ('salao', 'delivery', 'eventos', 'dark_kitchen', 'couvert', 'lojinha', 'nao_informado')
       or public.fin_saipos_inteiro(d->'total_cents') is null
       or public.fin_saipos_inteiro(d->'taxa_cents') is null
       or public.fin_saipos_inteiro(d->'pedidos') is null or public.fin_saipos_inteiro(d->'pedidos') > 2147483647 then
      raise exception 'formato_invalido' using errcode = 'P0001', detail = jsonb_build_object('motivo', 'dia', 'linha', d)::text;
    end if;
  end loop;
  if exists (
    select 1 from jsonb_array_elements(p->'dias') x
    group by (x->>'dia')::date, x->>'channel' having count(*) > 1
  ) then
    raise exception 'formato_invalido' using errcode = 'P0001', detail = jsonb_build_object('motivo', 'dia_repetido')::text;
  end if;

  -- Uma importação do Saipos por vez em cada restaurante (a taxa do mês é lida e regravada).
  perform pg_advisory_xact_lock(hashtext('fin_saipos:' || rid::text));

  -- 3. Mês fechado em qualquer mês de inicio..fim recusa tudo.
  select array_agg(to_char(m, 'YYYY-MM-DD') order by m) into fechados
  from generate_series(date_trunc('month', inicio), date_trunc('month', fim), interval '1 month') m
  where public.fin_month_closed(rid, m::date);
  if fechados is not null then
    raise exception 'mes_fechado' using errcode = 'P0001', detail = jsonb_build_object('meses', fechados)::text;
  end if;

  -- 4. Importação.
  insert into public.fin_imports (restaurant_id, kind, file_name, period_start, period_end, rows_read, rows_written)
  values (rid, 'saipos_periodo', p->>'arquivo', inicio, fim, lidas, jsonb_array_length(p->'dias'))
  returning id into imp;

  -- 5 e 6. Pedidos do período.
  delete from public.fin_saipos_pedidos s where s.restaurant_id = rid and s.day between inicio and fim;
  insert into public.fin_saipos_pedidos (restaurant_id, day, channel, total_cents, taxa_cents, pedidos, import_id)
  select rid, (x->>'dia')::date, x->>'channel', (x->>'total_cents')::bigint, (x->>'taxa_cents')::bigint,
    (x->>'pedidos')::int, imp
  from jsonb_array_elements(p->'dias') x;

  -- 7. Taxa de cada mês do período.
  for mes in select m::date from generate_series(date_trunc('month', inicio), date_trunc('month', fim), interval '1 month') m loop
    taxa := taxa || jsonb_build_object('mes', to_char(mes, 'YYYY-MM-DD'), 'cents', public.fin_saipos_refazer_taxa(rid, mes, imp));
  end loop;

  return jsonb_build_object(
    'import_id', imp,
    'dias', (select count(distinct x->>'dia') from jsonb_array_elements(p->'dias') x),
    'taxa', taxa);
end
$$;
revoke execute on function public.fin_saipos_periodo(uuid, jsonb) from public, anon;
grant execute on function public.fin_saipos_periodo(uuid, jsonb) to authenticated;

-- ---------------------------------------------------------------------------------------------
-- Vendas por dia (DRE e painel): passa a somar os pedidos do Saipos no dia e na origem, numa linha de
-- 0 centavos com forma 'nao_informado', reagrupada com as vendas.
create or replace function public.fin_sales_days(rid uuid, p_from date, p_to date)
returns table (day date, payment_method text, channel text, cents bigint, orders int)
language plpgsql stable security definer set search_path = '' as $$
begin
  if not public.fin_can_see(rid) then
    raise exception 'sem acesso' using errcode = '42501';
  end if;
  return query
  select x.day, x.payment_method, x.channel, sum(x.cents)::bigint, coalesce(sum(x.orders), 0)::int
  from (
    select s.day, s.payment_method, s.channel, s.amount_cents as cents, s.orders
    from public.fin_sales_daily s
    where s.restaurant_id = rid and s.day between p_from and p_to
    union all
    select sp.day, 'nao_informado', sp.channel, 0::bigint, sp.pedidos
    from public.fin_saipos_pedidos sp
    where sp.restaurant_id = rid and sp.day between p_from and p_to
  ) x
  group by x.day, x.payment_method, x.channel;
end
$$;
