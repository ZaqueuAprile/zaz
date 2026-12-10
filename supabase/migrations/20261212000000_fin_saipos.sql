-- Hub da Aprile, leitores das planilhas do Saipos (banco): pedidos por dia e origem (arquivo "Vendas por
-- período") com a taxa de serviço do mês, vendas por forma de pagamento repartidas por origem (arquivo
-- "Vendas por forma de pagamento"), apelidos de pratos e os novos tipos de importação.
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
-- Lançamento da taxa do Saipos (internas, usadas pela importação e pela prévia).

-- Folha "Serviço 10%" do restaurante (a ativa primeiro); nula se não existe.
create function public.fin_saipos_conta_servico(rid uuid) returns uuid
language sql stable security definer set search_path = '' as $$
  select a.id
  from public.fin_accounts a
  where a.restaurant_id = rid and a.level = 'folha' and a.name = 'Serviço 10%'
  order by a.active desc, a.sort, a.id
  limit 1
$$;
revoke execute on function public.fin_saipos_conta_servico(uuid) from public, anon, authenticated;

-- Lançamento da taxa do Saipos no mês: folha "Serviço 10%" + origem 'importacao' + descrição
-- "Taxa de serviço — Saipos" + competência no mês. Nulo se não existe.
create function public.fin_saipos_taxa_do_mes(rid uuid, mes date) returns uuid
language sql stable security definer set search_path = '' as $$
  select x.id
  from public.fin_entries x
  where x.restaurant_id = rid and x.account_id = public.fin_saipos_conta_servico(rid) and x.origin = 'importacao'
    and x.description = 'Taxa de serviço — Saipos'
    and x.competence_on between date_trunc('month', mes)::date and (date_trunc('month', mes) + interval '1 month - 1 day')::date
  order by x.created_at, x.id
  limit 1
$$;
revoke execute on function public.fin_saipos_taxa_do_mes(uuid, date) from public, anon, authenticated;

-- Taxa de serviço do mês (interna): um lançamento 'saida' na folha "Serviço 10%" (fin_saipos_taxa_do_mes).
-- Valor = soma de taxa_cents do mês inteiro em fin_saipos_pedidos; competência no último dia do mês,
-- vencimento no dia 5 do mês seguinte. Soma 0 apaga o lançamento não pago (o já pago fica intacto);
-- lançamento já pago com soma > 0 só muda valor e importação. Devolve a soma.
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

  conta := public.fin_saipos_conta_servico(rid);
  if conta is null then
    raise exception 'conta_servico_ausente' using errcode = 'P0001', detail = '{}';
  end if;

  select * into e from public.fin_entries x where x.id = public.fin_saipos_taxa_do_mes(rid, mes) for update;

  if total = 0 then
    -- Lançamento já pago fica como está (valor, datas e importação).
    if e.id is not null and e.paid_on is null then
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
-- Arquivo "Vendas por forma de pagamento" → fin_sales_daily.
-- p = {arquivo, inicio, fim, linhas_lidas, vendas: [{dia, forma, cents}]}.
-- Apaga todas as vendas de inicio..fim (importadas, 'nao_informado' e, com substituir_digitadas, as digitadas)
-- e grava cada forma de cada dia repartida entre as origens na proporção de total_cents de fin_saipos_pedidos
-- em inicio..fim (sem pedidos, tudo em 'salao'). Arredondamento por maior resto (empate: origem em ordem
-- alfabética): o total de cada forma em cada dia fica exato. Partes zero não geram linha; orders fica nulo.
-- Devolve {import_id, dias (dias distintos do payload), linhas (linhas gravadas)}.
create function public.fin_saipos_pagamentos(rid uuid, p jsonb, substituir_digitadas boolean) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  inicio date;
  fim date;
  lidas bigint;
  v jsonb;
  dia date;
  fechados text[];
  digitadas text[];
  imp uuid;
  linhas int;
begin
  -- 1. Acesso.
  if not public.fin_can_admin(rid) then
    raise exception 'sem acesso' using errcode = '42501';
  end if;

  -- 2. Payload.
  if jsonb_typeof(p) is distinct from 'object'
     or jsonb_typeof(p->'arquivo') is distinct from 'string' or btrim(p->>'arquivo') = ''
     or jsonb_typeof(p->'vendas') is distinct from 'array' then
    raise exception 'formato_invalido' using errcode = 'P0001', detail = jsonb_build_object('motivo', 'cabecalho')::text;
  end if;
  inicio := public.fin_saipos_data(p->'inicio');
  fim := public.fin_saipos_data(p->'fim');
  lidas := public.fin_saipos_inteiro(p->'linhas_lidas');
  if inicio is null or fim is null or fim < inicio or lidas is null or lidas > 2147483647 then
    raise exception 'formato_invalido' using errcode = 'P0001', detail = jsonb_build_object('motivo', 'periodo')::text;
  end if;
  for v in select x from jsonb_array_elements(p->'vendas') x loop
    dia := public.fin_saipos_data(v->'dia');
    if jsonb_typeof(v) is distinct from 'object' or dia is null or dia not between inicio and fim
       or jsonb_typeof(v->'forma') is distinct from 'string'
       or v->>'forma' not in ('dinheiro', 'pix', 'debito', 'credito', 'externa', 'fiado')
       or public.fin_saipos_inteiro(v->'cents') is null then
      raise exception 'formato_invalido' using errcode = 'P0001', detail = jsonb_build_object('motivo', 'venda', 'linha', v)::text;
    end if;
  end loop;
  if exists (
    select 1 from jsonb_array_elements(p->'vendas') x
    group by (x->>'dia')::date, x->>'forma' having count(*) > 1
  ) then
    raise exception 'formato_invalido' using errcode = 'P0001', detail = jsonb_build_object('motivo', 'venda_repetida')::text;
  end if;

  -- Uma importação do Saipos por vez em cada restaurante (os pesos vêm de fin_saipos_pedidos).
  perform pg_advisory_xact_lock(hashtext('fin_saipos:' || rid::text));

  -- 3. Mês fechado em qualquer mês de inicio..fim recusa tudo.
  select array_agg(to_char(m, 'YYYY-MM-DD') order by m) into fechados
  from generate_series(date_trunc('month', inicio), date_trunc('month', fim), interval '1 month') m
  where public.fin_month_closed(rid, m::date);
  if fechados is not null then
    raise exception 'mes_fechado' using errcode = 'P0001', detail = jsonb_build_object('meses', fechados)::text;
  end if;

  -- 4. Vendas digitadas (import_id nulo) no período só saem com a caixa marcada.
  select array_agg(distinct to_char(s.day, 'YYYY-MM-DD') order by to_char(s.day, 'YYYY-MM-DD')) into digitadas
  from public.fin_sales_daily s
  where s.restaurant_id = rid and s.day between inicio and fim and s.import_id is null;
  if digitadas is not null and not coalesce(substituir_digitadas, false) then
    raise exception 'vendas_digitadas' using errcode = 'P0001', detail = jsonb_build_object('dias', digitadas)::text;
  end if;

  -- 5. Importação (rows_written acertado depois da gravação).
  insert into public.fin_imports (restaurant_id, kind, file_name, period_start, period_end, rows_read, rows_written)
  values (rid, 'saipos_pagamentos', p->>'arquivo', inicio, fim, lidas, 0)
  returning id into imp;

  -- 6. Apaga todas as vendas do período.
  delete from public.fin_sales_daily s where s.restaurant_id = rid and s.day between inicio and fim;

  -- 7. Grava as vendas repartidas por origem.
  insert into public.fin_sales_daily (restaurant_id, day, payment_method, channel, amount_cents, orders, import_id)
  with pesos as (
    select sp.channel, sum(sp.total_cents)::numeric as w
    from public.fin_saipos_pedidos sp
    where sp.restaurant_id = rid and sp.day between inicio and fim
    group by sp.channel
    having sum(sp.total_cents) > 0
  ),
  origens as (
    select pe.channel, pe.w, sum(pe.w) over () as total from pesos pe
    union all
    select 'salao', 1::numeric, 1::numeric where not exists (select 1 from pesos)
  ),
  vendas as (
    select (x->>'dia')::date as dia, x->>'forma' as forma, (x->>'cents')::numeric as cents
    from jsonb_array_elements(p->'vendas') x
  ),
  partes as (
    select vd.dia, vd.forma, vd.cents, o.channel,
      floor(vd.cents * o.w / o.total) as base,
      mod(vd.cents * o.w, o.total) as resto
    from vendas vd cross join origens o
  ),
  ordenadas as (
    select pt.*,
      pt.cents - sum(pt.base) over (partition by pt.dia, pt.forma) as falta,
      row_number() over (partition by pt.dia, pt.forma order by pt.resto desc, pt.channel) as pos
    from partes pt
  )
  select rid, od.dia, od.forma, od.channel, (od.base + case when od.pos <= od.falta then 1 else 0 end)::bigint, null, imp
  from ordenadas od
  where od.base + case when od.pos <= od.falta then 1 else 0 end > 0;
  get diagnostics linhas = row_count;

  update public.fin_imports i set rows_written = linhas where i.id = imp;

  return jsonb_build_object(
    'import_id', imp,
    'dias', (select count(distinct x->>'dia') from jsonb_array_elements(p->'vendas') x),
    'linhas', linhas);
end
$$;
revoke execute on function public.fin_saipos_pagamentos(uuid, jsonb, boolean) from public, anon;
grant execute on function public.fin_saipos_pagamentos(uuid, jsonb, boolean) to authenticated;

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

-- ---------------------------------------------------------------------------------------------
-- Conflitos de período dos itens vendidos (interna): períodos distintos das menu_sales do restaurante que
-- cruzam inicio..fim e não são de uma importação 'saipos_itens' contida em inicio..fim (essas são
-- substituídas). Devolve [{inicio, fim}] em ordem.
create function public.fin_saipos_conflitos_itens(rid uuid, inicio date, fim date) returns jsonb
language sql stable security definer set search_path = '' as $$
  select coalesce(jsonb_agg(jsonb_build_object('inicio', to_char(c.period_start, 'YYYY-MM-DD'),
    'fim', to_char(c.period_end, 'YYYY-MM-DD')) order by c.period_start, c.period_end), '[]'::jsonb)
  from (
    select distinct s.period_start, s.period_end
    from public.menu_sales s
    left join public.fin_imports i on i.id = s.import_id
    where s.restaurant_id = rid and s.period_start <= fim and s.period_end >= inicio
      and not (i.kind is not distinct from 'saipos_itens' and s.period_start >= inicio and s.period_end <= fim)
  ) c
$$;
revoke execute on function public.fin_saipos_conflitos_itens(uuid, date, date) from public, anon, authenticated;

-- ---------------------------------------------------------------------------------------------
-- Arquivo "Itens vendidos" → menu_sales.
-- p = {arquivo, inicio, fim, linhas_lidas, itens: [{nome, quantidade, cents, prato_id: uuid|null, criar: boolean}]}.
-- Cada item traz exatamente um de prato_id (prato do restaurante; grava o apelido fin_norm_nome(nome) → prato
-- quando o nome normalizado difere do do prato; quando é igual, apaga o apelido desse nome para outro prato)
-- ou criar = true (cria o prato com categoria 'Saipos' e preço round(cents / quantidade) desde inicio).
-- Lista vazia e nomes normalizados repetidos são recusados; itens do mesmo prato são somados. Substitui as menu_sales de importações 'saipos_itens' contidas em inicio..fim; qualquer outra
-- menu_sales que cruze o período recusa (periodo_em_conflito). Não depende de mês fechado.
-- Devolve {import_id, pratos (linhas de menu_sales gravadas), criados (pratos criados)}.
create function public.fin_saipos_itens(rid uuid, p jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  inicio date;
  fim date;
  lidas bigint;
  it jsonb;
  prato uuid;
  qtd bigint;
  cents bigint;
  conflitos jsonb;
  imp uuid;
  vendas jsonb := '[]'::jsonb;
  criados int := 0;
  linhas int;
begin
  -- 1. Acesso.
  if not public.fin_can_admin(rid) then
    raise exception 'sem acesso' using errcode = '42501';
  end if;

  -- 2. Payload.
  if jsonb_typeof(p) is distinct from 'object'
     or jsonb_typeof(p->'arquivo') is distinct from 'string' or btrim(p->>'arquivo') = ''
     or jsonb_typeof(p->'itens') is distinct from 'array' or jsonb_array_length(p->'itens') = 0 then
    raise exception 'formato_invalido' using errcode = 'P0001', detail = jsonb_build_object('motivo', 'cabecalho')::text;
  end if;
  inicio := public.fin_saipos_data(p->'inicio');
  fim := public.fin_saipos_data(p->'fim');
  lidas := public.fin_saipos_inteiro(p->'linhas_lidas');
  if inicio is null or fim is null or fim < inicio or lidas is null or lidas > 2147483647 then
    raise exception 'formato_invalido' using errcode = 'P0001', detail = jsonb_build_object('motivo', 'periodo')::text;
  end if;
  for it in select x from jsonb_array_elements(p->'itens') x loop
    if jsonb_typeof(it) is distinct from 'object'
       or jsonb_typeof(it->'nome') is distinct from 'string' or public.fin_norm_nome(it->>'nome') = ''
       or public.fin_saipos_inteiro(it->'quantidade') is null or public.fin_saipos_inteiro(it->'quantidade') > 2147483647
       or public.fin_saipos_inteiro(it->'cents') is null
       or coalesce(jsonb_typeof(it->'criar'), 'null') not in ('boolean', 'null')
       or coalesce(jsonb_typeof(it->'prato_id'), 'null') not in ('string', 'null')
       or (coalesce(jsonb_typeof(it->'prato_id'), 'null') = 'string') = coalesce((it->>'criar')::boolean, false)
       or (coalesce(jsonb_typeof(it->'prato_id'), 'null') = 'string' and not exists (
         select 1 from public.menu_items m
         where m.restaurant_id = rid and m.id::text = lower(it->>'prato_id'))) then
      raise exception 'formato_invalido' using errcode = 'P0001', detail = jsonb_build_object('motivo', 'item', 'linha', it)::text;
    end if;
  end loop;
  if exists (
    select 1 from jsonb_array_elements(p->'itens') x
    group by public.fin_norm_nome(x->>'nome') having count(*) > 1
  ) then
    raise exception 'formato_invalido' using errcode = 'P0001', detail = jsonb_build_object('motivo', 'item_repetido')::text;
  end if;

  -- Uma importação do Saipos por vez em cada restaurante.
  perform pg_advisory_xact_lock(hashtext('fin_saipos:' || rid::text));

  -- 3. Conflito de período.
  conflitos := public.fin_saipos_conflitos_itens(rid, inicio, fim);
  if jsonb_array_length(conflitos) > 0 then
    raise exception 'periodo_em_conflito' using errcode = 'P0001', detail = jsonb_build_object('periodos', conflitos)::text;
  end if;

  -- 4. Importação (rows_written acertado depois da gravação).
  insert into public.fin_imports (restaurant_id, kind, file_name, period_start, period_end, rows_read, rows_written)
  values (rid, 'saipos_itens', p->>'arquivo', inicio, fim, lidas, 0)
  returning id into imp;

  -- 5. Pratos novos e apelidos.
  for it in select x from jsonb_array_elements(p->'itens') x loop
    qtd := (it->>'quantidade')::bigint;
    cents := (it->>'cents')::bigint;
    if not coalesce((it->>'criar')::boolean, false) then
      prato := (it->>'prato_id')::uuid;
      if public.fin_norm_nome((select m.name from public.menu_items m where m.id = prato)) = public.fin_norm_nome(it->>'nome') then
        -- O nome já casa com o prato: um apelido antigo desse nome para outro prato deixa de valer.
        delete from public.menu_aliases al
        where al.restaurant_id = rid and al.name_norm = public.fin_norm_nome(it->>'nome') and al.item_id <> prato;
      else
        insert into public.menu_aliases (restaurant_id, name_norm, item_id)
        values (rid, public.fin_norm_nome(it->>'nome'), prato)
        on conflict (restaurant_id, name_norm) do update set item_id = excluded.item_id;
      end if;
    else
      insert into public.menu_items (restaurant_id, name, category)
      values (rid, btrim(it->>'nome'), 'Saipos')
      returning id into prato;
      insert into public.menu_item_prices (item_id, since, price_cents)
      values (prato, inicio, case when qtd = 0 then 0 else round(cents::numeric / qtd)::bigint end);
      criados := criados + 1;
    end if;
    vendas := vendas || jsonb_build_object('prato', prato, 'quantidade', qtd, 'cents', cents);
  end loop;

  -- 6. Vendas do período: as contidas (só 'saipos_itens', checado acima) saem; cada prato soma seus itens.
  delete from public.menu_sales s where s.restaurant_id = rid and s.period_start >= inicio and s.period_end <= fim;
  insert into public.menu_sales (restaurant_id, item_id, period_start, period_end, quantity, amount_cents, import_id)
  select rid, (v->>'prato')::uuid, inicio, fim, sum((v->>'quantidade')::bigint)::int, sum((v->>'cents')::bigint)::bigint, imp
  from jsonb_array_elements(vendas) v
  group by (v->>'prato')::uuid;
  get diagnostics linhas = row_count;

  update public.fin_imports i set rows_written = linhas where i.id = imp;

  return jsonb_build_object('import_id', imp, 'pratos', linhas, 'criados', criados);
end
$$;
revoke execute on function public.fin_saipos_itens(uuid, jsonb) from public, anon;
grant execute on function public.fin_saipos_itens(uuid, jsonb) to authenticated;

-- ---------------------------------------------------------------------------------------------
-- Prévia da importação (só leitura). p = {pagamentos?: {inicio, fim}, periodo?: {inicio, fim},
-- itens?: {inicio, fim, nomes: text[]}}. Devolve:
--   digitadas: dias com vendas digitadas (import_id nulo) no período de pagamentos;
--   meses_fechados: meses fechados entre os de pagamentos e os de período ('aaaa-mm-01');
--   servico_outros: por mês do período, soma dos lançamentos não descartados da folha "Serviço 10%" que
--     não são a taxa do Saipos;
--   taxa_paga: por mês do período, a taxa do Saipos já paga (valor atual);
--   conflitos_itens: fin_saipos_conflitos_itens do período de itens;
--   pratos: para cada nome, o prato pelo apelido, senão pelo nome normalizado único entre os ativos (ou nulo).
create function public.fin_saipos_previa(rid uuid, p jsonb) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  pag_ini date;
  pag_fim date;
  per_ini date;
  per_fim date;
  it_ini date;
  it_fim date;
  k text;
  conta uuid;
  r jsonb;
begin
  if not public.fin_can_admin(rid) then
    raise exception 'sem acesso' using errcode = '42501';
  end if;

  -- Payload: cada parte é opcional; presente, precisa de um intervalo válido.
  if jsonb_typeof(p) is distinct from 'object' then
    raise exception 'formato_invalido' using errcode = 'P0001', detail = jsonb_build_object('motivo', 'cabecalho')::text;
  end if;
  foreach k in array array['pagamentos', 'periodo', 'itens'] loop
    if coalesce(jsonb_typeof(p->k), 'null') <> 'null' and (
         jsonb_typeof(p->k) <> 'object'
         or public.fin_saipos_data(p->k->'inicio') is null or public.fin_saipos_data(p->k->'fim') is null
         or public.fin_saipos_data(p->k->'fim') < public.fin_saipos_data(p->k->'inicio')) then
      raise exception 'formato_invalido' using errcode = 'P0001', detail = jsonb_build_object('motivo', k)::text;
    end if;
  end loop;
  if coalesce(jsonb_typeof(p->'itens'), 'null') <> 'null' and (
       jsonb_typeof(p->'itens'->'nomes') is distinct from 'array'
       or exists (select 1 from jsonb_array_elements(p->'itens'->'nomes') n where jsonb_typeof(n) <> 'string')) then
    raise exception 'formato_invalido' using errcode = 'P0001', detail = jsonb_build_object('motivo', 'itens')::text;
  end if;
  pag_ini := public.fin_saipos_data(p->'pagamentos'->'inicio');
  pag_fim := public.fin_saipos_data(p->'pagamentos'->'fim');
  per_ini := public.fin_saipos_data(p->'periodo'->'inicio');
  per_fim := public.fin_saipos_data(p->'periodo'->'fim');
  it_ini := public.fin_saipos_data(p->'itens'->'inicio');
  it_fim := public.fin_saipos_data(p->'itens'->'fim');
  conta := public.fin_saipos_conta_servico(rid);

  with
  meses_per as (
    select m::date as mes
    from generate_series(date_trunc('month', per_ini), date_trunc('month', per_fim), interval '1 month') m
    where per_ini is not null
  ),
  meses_pag as (
    select m::date as mes
    from generate_series(date_trunc('month', pag_ini), date_trunc('month', pag_fim), interval '1 month') m
    where pag_ini is not null
  )
  select jsonb_build_object(
    'digitadas', (
      select coalesce(jsonb_agg(d order by d), '[]'::jsonb)
      from (select distinct to_char(s.day, 'YYYY-MM-DD') as d
            from public.fin_sales_daily s
            where s.restaurant_id = rid and s.day between pag_ini and pag_fim and s.import_id is null) x),
    'meses_fechados', (
      select coalesce(jsonb_agg(to_char(m.mes, 'YYYY-MM-DD') order by m.mes), '[]'::jsonb)
      from (select mes from meses_pag union select mes from meses_per) m
      where public.fin_month_closed(rid, m.mes)),
    'servico_outros', (
      select coalesce(jsonb_agg(jsonb_build_object('mes', to_char(o.mes, 'YYYY-MM-DD'), 'cents', o.cents) order by o.mes), '[]'::jsonb)
      from (
        select mp.mes, sum(e.amount_cents)::bigint as cents
        from meses_per mp
        join public.fin_entries e on e.restaurant_id = rid and e.account_id = conta and e.status <> 'descartado'
          and e.competence_on between mp.mes and (mp.mes + interval '1 month - 1 day')::date
        where e.id is distinct from public.fin_saipos_taxa_do_mes(rid, mp.mes)
        group by mp.mes
      ) o),
    'taxa_paga', (
      select coalesce(jsonb_agg(jsonb_build_object('mes', to_char(mp.mes, 'YYYY-MM-DD'), 'cents', e.amount_cents) order by mp.mes), '[]'::jsonb)
      from meses_per mp
      join public.fin_entries e on e.id = public.fin_saipos_taxa_do_mes(rid, mp.mes)
      where e.paid_on is not null),
    'conflitos_itens', case when it_ini is null then '[]'::jsonb else public.fin_saipos_conflitos_itens(rid, it_ini, it_fim) end,
    'pratos', (
      select coalesce(jsonb_agg(jsonb_build_object('nome', n.nome, 'prato_id', m.id, 'prato_nome', m.name) order by n.pos), '[]'::jsonb)
      from (
        select el.v #>> '{}' as nome, el.pos
        from jsonb_array_elements(coalesce(p->'itens'->'nomes', '[]'::jsonb)) with ordinality as el(v, pos)
      ) n
      left join lateral (
        select coalesce(
          (select al.item_id from public.menu_aliases al
           where al.restaurant_id = rid and al.name_norm = public.fin_norm_nome(n.nome)),
          (select min(mi.id::text)::uuid from public.menu_items mi
           where mi.restaurant_id = rid and mi.active and public.fin_norm_nome(mi.name) = public.fin_norm_nome(n.nome)
           having count(*) = 1)) as id
      ) c on true
      left join public.menu_items m on m.id = c.id)
  ) into r;
  return r;
end
$$;
revoke execute on function public.fin_saipos_previa(uuid, jsonb) from public, anon;
grant execute on function public.fin_saipos_previa(uuid, jsonb) to authenticated;
