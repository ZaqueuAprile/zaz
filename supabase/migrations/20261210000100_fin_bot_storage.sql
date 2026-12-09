-- Hub da Aprile, bot de comprovantes: comprovantes do bot (<restaurante>/bot/...) e lançamentos do bot a conferir.
-- Arquivo do bot: lê a dona/suporte, ou quem vê um lançamento confirmado com aquele comprovante; ninguém do app
-- grava, troca ou apaga (só o servidor, com a service role). Lançamento do bot que não está confirmado:
-- só a dona/suporte veem e mexem.

-- Leitura: as regras de antes; num caminho do bot, também a dona/suporte ou um lançamento confirmado que o
-- usuário vê (fora das folhas de sócio para quem não vê sócios).
create or replace function public.fin_can_see_receipt(path text) returns boolean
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
  if split_part(path, '/', 2) = 'bot' and not public.fin_can_admin(rid) then
    return exists (
      select 1 from public.fin_entries e
      where e.restaurant_id = rid and e.receipt_path = path and e.status = 'confirmado'
        and (public.fin_can_see_partners(rid) or not public.fin_is_partner_account(e.account_id))
    );
  end if;
  return public.fin_can_see_partners(rid) or not exists (
    select 1 from public.fin_entries e
    where e.restaurant_id = rid and e.receipt_path = path and public.fin_is_partner_account(e.account_id)
  );
end
$$;

-- Gravação (enviar, trocar, apagar): quem lê, fora dos caminhos do bot.
create function public.fin_can_write_receipt(path text) returns boolean
language sql stable security definer set search_path = '' as $$
  select split_part(path, '/', 2) <> 'bot' and public.fin_can_see_receipt(path)
$$;
revoke execute on function public.fin_can_write_receipt(text) from public, anon;
grant execute on function public.fin_can_write_receipt(text) to authenticated;

do $$
begin
  if exists (select 1 from pg_namespace where nspname = 'storage') then
    execute 'drop policy if exists fin_comprovantes_insert on storage.objects';
    execute 'drop policy if exists fin_comprovantes_update on storage.objects';
    execute 'drop policy if exists fin_comprovantes_delete on storage.objects';
    execute $p$
      create policy fin_comprovantes_insert on storage.objects for insert to authenticated
        with check (bucket_id = 'fin-comprovantes' and public.fin_can_write_receipt(name))
    $p$;
    execute $p$
      create policy fin_comprovantes_update on storage.objects for update to authenticated
        using (bucket_id = 'fin-comprovantes' and public.fin_can_write_receipt(name))
        with check (bucket_id = 'fin-comprovantes' and public.fin_can_write_receipt(name))
    $p$;
    execute $p$
      create policy fin_comprovantes_delete on storage.objects for delete to authenticated
        using (bucket_id = 'fin-comprovantes' and public.fin_can_write_receipt(name))
    $p$;
  end if;
end
$$;

-- Lançamento do bot ainda não confirmado (a conferir ou descartado): só a dona/suporte.
alter policy fin_entries_all on public.fin_entries
  using (public.fin_can_see(restaurant_id)
    and (public.fin_can_see_partners(restaurant_id) or not public.fin_is_partner_account(account_id))
    and (origin <> 'bot' or status = 'confirmado' or public.fin_can_admin(restaurant_id)))
  with check (public.fin_can_see(restaurant_id)
    and (public.fin_can_see_partners(restaurant_id) or not public.fin_is_partner_account(account_id))
    and (origin <> 'bot' or status = 'confirmado' or public.fin_can_admin(restaurant_id)));
