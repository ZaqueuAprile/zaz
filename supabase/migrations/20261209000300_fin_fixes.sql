-- Hub da Aprile, financeiro (correções da revisão final).

-- ---------------------------------------------------------------------------------------------
-- Mês fechado: pagar uma conta de mês fechado continua possível. Passa a alteração que só mexe no pagamento
-- (paid_on, payment_method, receipt_path), na revisão (reviewed_by, reviewed_at) e no status de
-- 'a_conferir' para 'confirmado'. Competência, valor, conta, tipo, sócio, descrição e todo o resto seguem
-- travados. A auditoria continua registrando a alteração (gatilho fin_entries_audit, sem mudança).
create function public.fin_payment_only(o jsonb, n jsonb) returns boolean
language sql immutable security definer set search_path = '' as $$
  select (o - 'paid_on' - 'payment_method' - 'receipt_path' - 'reviewed_by' - 'reviewed_at' - 'status')
       = (n - 'paid_on' - 'payment_method' - 'receipt_path' - 'reviewed_by' - 'reviewed_at' - 'status')
    and (n->'status' = o->'status' or (o->>'status' = 'a_conferir' and n->>'status' = 'confirmado'))
$$;
revoke execute on function public.fin_payment_only(jsonb, jsonb) from public, anon, authenticated, service_role;

create or replace function public.fin_month_guard() returns trigger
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
  if tg_op = 'UPDATE' and tg_table_name = 'fin_entries' and public.fin_payment_only(to_jsonb(old), to_jsonb(new)) then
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

-- ---------------------------------------------------------------------------------------------
-- Meses: o app grava só os dados do mês. Fechar e reabrir só por fin_close_month / fin_reopen_month
-- (com motivo e registro).
revoke insert, update on public.fin_months from authenticated;
grant insert (restaurant_id, month, staff_count, orders, ticket_salao_cents, ticket_delivery_cents)
  on public.fin_months to authenticated;
grant update (staff_count, orders, ticket_salao_cents, ticket_delivery_cents) on public.fin_months to authenticated;

-- Plano de contas: grupo do DRE e tipo de sócio não mudam pelo app (nem conta mãe, nível ou restaurante).
revoke update on public.fin_accounts from authenticated;
grant update (name, active, sort, affects_cash) on public.fin_accounts to authenticated;

-- Vendas do cardápio: quem vê lê; só a dona/suporte gravam.
drop policy menu_sales_all on public.menu_sales;
create policy menu_sales_select on public.menu_sales for select to authenticated
  using (public.fin_can_see(restaurant_id));
create policy menu_sales_insert on public.menu_sales for insert to authenticated
  with check (public.fin_can_admin(restaurant_id));
create policy menu_sales_update on public.menu_sales for update to authenticated
  using (public.fin_can_admin(restaurant_id)) with check (public.fin_can_admin(restaurant_id));
create policy menu_sales_delete on public.menu_sales for delete to authenticated
  using (public.fin_can_admin(restaurant_id));
