-- Hub da Aprile, financeiro: consultas dos painéis. Só lançamentos confirmados entram; folha de sócio
-- (fin_is_partner_account) some para quem não vê sócios. Quem não pode ver recebe 42501.

create function public.fin_month_totals(rid uuid, p_from date, p_to date)
returns table (month date, account_id uuid, cents bigint)
language plpgsql stable security definer set search_path = '' as $$
begin
  if not public.fin_can_see(rid) then
    raise exception 'sem acesso' using errcode = '42501';
  end if;
  return query
  select date_trunc('month', e.competence_on)::date, e.account_id,
    sum(case
      when a.dre_group in ('receita', 'so_caixa')
        then case e.kind when 'entrada' then e.amount_cents else -e.amount_cents end
      else case e.kind when 'saida' then e.amount_cents else -e.amount_cents end
    end)::bigint
  from public.fin_entries e
  join public.fin_accounts a on a.id = e.account_id
  where e.restaurant_id = rid and e.status = 'confirmado'
    and e.competence_on between p_from and p_to
    and (public.fin_can_see_partners(rid) or not public.fin_is_partner_account(e.account_id))
  group by 1, 2;
end
$$;

create function public.fin_sales_days(rid uuid, p_from date, p_to date)
returns table (day date, payment_method text, channel text, cents bigint, orders int)
language plpgsql stable security definer set search_path = '' as $$
begin
  if not public.fin_can_see(rid) then
    raise exception 'sem acesso' using errcode = '42501';
  end if;
  return query
  select s.day, s.payment_method, s.channel, sum(s.amount_cents)::bigint, coalesce(sum(s.orders), 0)::int
  from public.fin_sales_daily s
  where s.restaurant_id = rid and s.day between p_from and p_to
  group by s.day, s.payment_method, s.channel;
end
$$;

create function public.fin_cash_days(rid uuid, p_from date, p_to date)
returns table (day date, in_cents bigint, out_cents bigint)
language plpgsql stable security definer set search_path = '' as $$
begin
  if not public.fin_can_see(rid) then
    raise exception 'sem acesso' using errcode = '42501';
  end if;
  return query
  select m.d, coalesce(sum(m.i), 0)::bigint, coalesce(sum(m.o), 0)::bigint
  from (
    select e.paid_on as d,
      case when e.kind = 'entrada' then e.amount_cents else 0 end as i,
      case when e.kind = 'saida' then e.amount_cents else 0 end as o
    from public.fin_entries e
    join public.fin_accounts a on a.id = e.account_id
    where e.restaurant_id = rid and e.status = 'confirmado' and a.affects_cash
      and e.paid_on between p_from and p_to
      and (public.fin_can_see_partners(rid) or not public.fin_is_partner_account(e.account_id))
    union all
    select s.day, s.amount_cents, 0::bigint
    from public.fin_sales_daily s
    where s.restaurant_id = rid and s.payment_method <> 'fiado' and s.day between p_from and p_to
  ) m
  group by m.d
  order by m.d;
end
$$;

create function public.fin_cash_balance(rid uuid, p_until date)
returns bigint
language plpgsql stable security definer set search_path = '' as $$
declare
  st public.fin_settings;
  net bigint;
begin
  if not public.fin_can_see(rid) then
    raise exception 'sem acesso' using errcode = '42501';
  end if;
  select * into st from public.fin_settings s where s.restaurant_id = rid;
  select coalesce(sum(c.in_cents - c.out_cents), 0)::bigint into net
  from public.fin_cash_days(rid, coalesce(st.opening_balance_on, date '0001-01-01'), p_until) c;
  return coalesce(st.opening_balance_cents, 0) + net;
end
$$;

create function public.fin_open_payables(rid uuid)
returns table (id uuid, due_on date, cents bigint, description text, account_id uuid)
language plpgsql stable security definer set search_path = '' as $$
begin
  if not public.fin_can_see(rid) then
    raise exception 'sem acesso' using errcode = '42501';
  end if;
  return query
  select e.id, e.due_on, e.amount_cents, e.description, e.account_id
  from public.fin_entries e
  join public.fin_accounts a on a.id = e.account_id
  where e.restaurant_id = rid and e.kind = 'saida' and e.status = 'confirmado' and e.paid_on is null
    and a.affects_cash
    and (public.fin_can_see_partners(rid) or not public.fin_is_partner_account(e.account_id))
  order by e.due_on nulls last, e.created_at;
end
$$;

create function public.fin_partner_moves(rid uuid, p_from date, p_to date)
returns table (partner_id uuid, month date, partner_kind text, cents bigint)
language plpgsql stable security definer set search_path = '' as $$
begin
  if not public.fin_can_see_partners(rid) then
    raise exception 'sem acesso' using errcode = '42501';
  end if;
  return query
  select e.partner_id, date_trunc('month', e.competence_on)::date,
    coalesce(a.partner_kind, p.partner_kind), sum(e.amount_cents)::bigint
  from public.fin_entries e
  join public.fin_accounts a on a.id = e.account_id
  left join public.fin_accounts p on p.id = a.parent_id
  where e.restaurant_id = rid and e.status = 'confirmado'
    and e.competence_on between p_from and p_to
    and coalesce(a.partner_kind, p.partner_kind) is not null
  group by e.partner_id, 2, 3;
end
$$;

create function public.fin_access(rid uuid)
returns table (ver boolean, admin boolean, socios boolean)
language sql stable security definer set search_path = '' as $$
  select coalesce(public.fin_can_see(rid), false), coalesce(public.fin_can_admin(rid), false),
    coalesce(public.fin_can_see_partners(rid), false)
$$;

revoke execute on function public.fin_month_totals(uuid, date, date) from public, anon;
revoke execute on function public.fin_sales_days(uuid, date, date) from public, anon;
revoke execute on function public.fin_cash_days(uuid, date, date) from public, anon;
revoke execute on function public.fin_cash_balance(uuid, date) from public, anon;
revoke execute on function public.fin_open_payables(uuid) from public, anon;
revoke execute on function public.fin_partner_moves(uuid, date, date) from public, anon;
revoke execute on function public.fin_access(uuid) from public, anon;
grant execute on function public.fin_month_totals(uuid, date, date) to authenticated;
grant execute on function public.fin_sales_days(uuid, date, date) to authenticated;
grant execute on function public.fin_cash_days(uuid, date, date) to authenticated;
grant execute on function public.fin_cash_balance(uuid, date) to authenticated;
grant execute on function public.fin_open_payables(uuid) to authenticated;
grant execute on function public.fin_partner_moves(uuid, date, date) to authenticated;
grant execute on function public.fin_access(uuid) to authenticated;
