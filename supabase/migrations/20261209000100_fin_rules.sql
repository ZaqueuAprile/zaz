-- Hub da Aprile, financeiro (travas): mês fechado, auditoria de lançamentos, sócio obrigatório em folha de
-- sócio e lançamentos recorrentes. Sem exceção para a service role: mês fechado é fechado para todos.

-- ---------------------------------------------------------------------------------------------
-- Folha de sócio também é a do grupo "retirada", mesmo sem partner_kind (na folha ou na conta acima).
create or replace function public.fin_is_partner_account(aid uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (
    select 1 from public.fin_accounts a
    left join public.fin_accounts p on p.id = a.parent_id
    where a.id = aid
      and (a.partner_kind is not null or p.partner_kind is not null
           or a.dre_group = 'retirada' or p.dre_group = 'retirada')
  )
$$;

-- ---------------------------------------------------------------------------------------------
-- Índices das chaves para importação e apelido
create index fin_sales_daily_import on public.fin_sales_daily (import_id);
create index menu_sales_import on public.menu_sales (import_id);
create index fin_aliases_account on public.fin_aliases (account_id);

-- Recorrência de folha de sócio guarda o sócio (mesmas regras do lançamento).
alter table public.fin_recurring add column partner_id uuid;
alter table public.fin_recurring add foreign key (restaurant_id, partner_id) references public.fin_partners (restaurant_id, id);

-- Uma recorrência gera no máximo um lançamento por mês de competência.
create unique index fin_entries_recurring_month on public.fin_entries (recurring_id, competence_on);

-- ---------------------------------------------------------------------------------------------
-- Mês fechado: nada de inserir, editar nem excluir (data antiga ou nova dentro de mês fechado).
-- Passam só as ações de chave estrangeira: apagar o restaurante (cascata) e, em fin_entries, a coluna que
-- vira nula porque a linha apontada (usuário, importação, recorrência) deixou de existir. Zerar a coluna com a
-- linha ainda existindo é edição comum e segue travada e auditada. Em fin_sales_daily só vale a cascata do
-- restaurante: apagar uma importação cujas vendas caem em mês fechado dá FIN01, de propósito.
create function public.fin_fk_action(rest uuid, o jsonb, n jsonb) returns boolean
language sql stable security definer set search_path = '' as $$
  select case when n is null then not exists (select 1 from public.restaurants r where r.id = rest)
    else (o - 'created_by' - 'reviewed_by' - 'import_id' - 'recurring_id') = (n - 'created_by' - 'reviewed_by' - 'import_id' - 'recurring_id')
      and (n->'created_by' is not distinct from o->'created_by'
        or (n->'created_by' = 'null'::jsonb and o->>'created_by' is not null
            and not exists (select 1 from auth.users u where u.id = (o->>'created_by')::uuid)))
      and (n->'reviewed_by' is not distinct from o->'reviewed_by'
        or (n->'reviewed_by' = 'null'::jsonb and o->>'reviewed_by' is not null
            and not exists (select 1 from auth.users u where u.id = (o->>'reviewed_by')::uuid)))
      and (n->'import_id' is not distinct from o->'import_id'
        or (n->'import_id' = 'null'::jsonb and o->>'import_id' is not null
            and not exists (select 1 from public.fin_imports i where i.id = (o->>'import_id')::uuid)))
      and (n->'recurring_id' is not distinct from o->'recurring_id'
        or (n->'recurring_id' = 'null'::jsonb and o->>'recurring_id' is not null
            and not exists (select 1 from public.fin_recurring r where r.id = (o->>'recurring_id')::uuid)))
  end
$$;
revoke execute on function public.fin_fk_action(uuid, jsonb, jsonb) from public, anon, authenticated, service_role;

create function public.fin_month_closed(rid uuid, d date) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (
    select 1 from public.fin_months m
    where m.restaurant_id = rid and m.month = date_trunc('month', d)::date and m.closed_at is not null
  )
$$;
revoke execute on function public.fin_month_closed(uuid, date) from public, anon, authenticated, service_role;

create function public.fin_month_guard() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  old_day date;
  new_day date;
begin
  if tg_op = 'DELETE' and public.fin_fk_action(old.restaurant_id, to_jsonb(old), null) then
    return old;
  end if;
  if tg_op = 'UPDATE' and tg_table_name = 'fin_entries' and public.fin_fk_action(old.restaurant_id, to_jsonb(old), to_jsonb(new)) then
    return new;
  end if;
  if tg_table_name = 'fin_entries' then
    if tg_op <> 'INSERT' then old_day := old.competence_on; end if;
    if tg_op <> 'DELETE' then new_day := new.competence_on; end if;
  else
    if tg_op <> 'INSERT' then old_day := old.day; end if;
    if tg_op <> 'DELETE' then new_day := new.day; end if;
  end if;
  if (old_day is not null and public.fin_month_closed(old.restaurant_id, old_day))
     or (new_day is not null and public.fin_month_closed(new.restaurant_id, new_day)) then
    raise exception 'mes_fechado' using errcode = 'FIN01';
  end if;
  return case when tg_op = 'DELETE' then old else new end;
end
$$;
revoke execute on function public.fin_month_guard() from public, anon, authenticated, service_role;

create trigger fin_entries_month_guard before insert or update or delete on public.fin_entries
  for each row execute function public.fin_month_guard();
create trigger fin_sales_daily_month_guard before insert or update or delete on public.fin_sales_daily
  for each row execute function public.fin_month_guard();

-- ---------------------------------------------------------------------------------------------
-- Auditoria: antes e depois de cada alteração ou exclusão (by = auth.uid(); nulo na service role).
create function public.fin_entries_audit() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if tg_op = 'DELETE' and public.fin_fk_action(old.restaurant_id, to_jsonb(old), null) then
    return null;
  end if;
  if tg_op = 'UPDATE' then
    if to_jsonb(old) is distinct from to_jsonb(new) and not public.fin_fk_action(old.restaurant_id, to_jsonb(old), to_jsonb(new)) then
      insert into public.fin_audit (restaurant_id, entry_id, action, before, after, by)
      values (old.restaurant_id, old.id, 'update', to_jsonb(old), to_jsonb(new), auth.uid());
    end if;
  else
    insert into public.fin_audit (restaurant_id, entry_id, action, before, after, by)
    values (old.restaurant_id, old.id, 'delete', to_jsonb(old), null, auth.uid());
  end if;
  return null;
end
$$;
revoke execute on function public.fin_entries_audit() from public, anon, authenticated, service_role;

create trigger fin_entries_audit after update or delete on public.fin_entries
  for each row execute function public.fin_entries_audit();

-- ---------------------------------------------------------------------------------------------
-- Sócio: folha de sócio exige um sócio do mesmo restaurante (a chave composta já garante o restaurante);
-- folha comum não aceita sócio.
create function public.fin_entries_partner_check() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if public.fin_is_partner_account(new.account_id) then
    if new.partner_id is null then
      raise exception 'socio_obrigatorio' using errcode = 'FIN02';
    end if;
  elsif new.partner_id is not null then
    raise exception 'socio_indevido' using errcode = 'FIN02';
  end if;
  return new;
end
$$;
revoke execute on function public.fin_entries_partner_check() from public, anon, authenticated, service_role;

create trigger fin_entries_partner_check before insert or update on public.fin_entries
  for each row execute function public.fin_entries_partner_check();
create trigger fin_recurring_partner_check before insert or update on public.fin_recurring
  for each row execute function public.fin_entries_partner_check();

-- ---------------------------------------------------------------------------------------------
-- Fechar e reabrir mês (só dona/suporte)
create function public.fin_close_month(rid uuid, p_month date) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if not public.fin_can_admin(rid) then
    raise exception 'sem permissão para fechar o mês' using errcode = '42501';
  end if;
  insert into public.fin_months (restaurant_id, month, closed_at, closed_by)
  values (rid, date_trunc('month', p_month)::date, now(), auth.uid())
  on conflict (restaurant_id, month) do update set closed_at = now(), closed_by = auth.uid()
    where public.fin_months.closed_at is null;
end
$$;

create function public.fin_reopen_month(rid uuid, p_month date, p_reason text) returns void
language plpgsql security definer set search_path = '' as $$
declare
  m date := date_trunc('month', p_month)::date;
begin
  if not public.fin_can_admin(rid) then
    raise exception 'sem permissão para reabrir o mês' using errcode = '42501';
  end if;
  if p_reason is null or btrim(p_reason) = '' then
    raise exception 'diga o motivo para reabrir o mês' using errcode = '22023';
  end if;
  if not public.fin_month_closed(rid, m) then
    raise exception 'o mês não está fechado' using errcode = '22023';
  end if;
  update public.fin_months set closed_at = null, closed_by = null where restaurant_id = rid and month = m;
  insert into public.fin_month_reopenings (restaurant_id, month, reason, by)
  values (rid, m, btrim(p_reason), auth.uid());
end
$$;

-- ---------------------------------------------------------------------------------------------
-- Gera os lançamentos recorrentes do mês; devolve quantos criou. Pula mês fechado, recorrência parada,
-- ainda não iniciada.
create function public.fin_ensure_recurring(rid uuid, p_month date) returns int
language plpgsql security definer set search_path = '' as $$
declare
  m date := date_trunc('month', p_month)::date;
  n int;
begin
  if not public.fin_can_see(rid) then
    raise exception 'sem acesso ao financeiro' using errcode = '42501';
  end if;
  if public.fin_month_closed(rid, m) then
    return 0;
  end if;
  insert into public.fin_entries (restaurant_id, kind, amount_cents, description, supplier, account_id, partner_id,
    competence_on, due_on, payment_method, status, origin, recurring_id, created_by)
  select r.restaurant_id, 'saida', r.amount_cents, r.description, r.supplier, r.account_id, r.partner_id,
    m, m + (r.due_day - 1), r.payment_method, 'confirmado', 'recorrencia', r.id, null
  from public.fin_recurring r
  where r.restaurant_id = rid and r.active and r.starts_on < (m + interval '1 month')::date
  on conflict (recurring_id, competence_on) do nothing;
  get diagnostics n = row_count;
  return n;
end
$$;

revoke execute on function public.fin_close_month(uuid, date) from public, anon;
revoke execute on function public.fin_reopen_month(uuid, date, text) from public, anon;
revoke execute on function public.fin_ensure_recurring(uuid, date) from public, anon;
grant execute on function public.fin_close_month(uuid, date) to authenticated;
grant execute on function public.fin_reopen_month(uuid, date, text) to authenticated;
grant execute on function public.fin_ensure_recurring(uuid, date) to authenticated;
