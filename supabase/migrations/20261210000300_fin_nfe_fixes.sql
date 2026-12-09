-- Hub da Aprile, notas da SEFAZ (correções da revisão final):
-- 1. fin_nfe.ciencia_em: quando a Ciência da operação foi registrada (ou recusada de vez); nula = reenviar.
-- 2. fin_set_cnpj: trocar o CNPJ zera a busca (o NSU é do CNPJ antigo) e apaga o certificado de outra raiz.
-- 3. fin_can_see_receipt: arquivos em bot/ e nfe/ só abrem para a gerente por lançamento do bot ou da SEFAZ.
-- 4. fin_settings.uf: só o suporte (ou o servidor) muda a UF, como o CNPJ.

-- ---------------------------------------------------------------------------------------------
alter table public.fin_nfe add column ciencia_em timestamptz;
create index fin_nfe_sem_ciencia on public.fin_nfe (restaurant_id, created_at)
  where situacao = 'resumo' and origem = 'sefaz' and ciencia_em is null;

-- ---------------------------------------------------------------------------------------------
create or replace function public.fin_set_cnpj(rid uuid, p_cnpj text, p_uf text) returns void
language plpgsql security definer set search_path = '' as $$
declare
  digitos text := regexp_replace(coalesce(p_cnpj, ''), '\D', '', 'g');
  sigla text := upper(btrim(coalesce(p_uf, '')));
  anterior text;
begin
  if not public.has_role(rid, array['suporte']) then
    raise exception 'sem acesso' using errcode = '42501';
  end if;
  if length(digitos) <> 14 then
    raise exception 'cnpj_invalido' using errcode = '22023';
  end if;
  if sigla not in ('AC','AL','AP','AM','BA','CE','DF','ES','GO','MA','MT','MS','MG','PA','PB','PR','PE','PI','RJ','RN','RS','RO','RR','SC','SP','SE','TO') then
    raise exception 'uf_invalida' using errcode = '22023';
  end if;
  select regexp_replace(coalesce(r.cnpj, ''), '\D', '', 'g') into anterior from public.restaurants r where r.id = rid for update;
  update public.restaurants set cnpj = digitos where id = rid;
  insert into public.fin_settings (restaurant_id, uf) values (rid, sigla)
    on conflict (restaurant_id) do update set uf = excluded.uf;
  if anterior is distinct from digitos then
    -- O NSU guardado é do CNPJ antigo: a busca recomeça do zero para o novo.
    update public.fin_nfe_sync
      set ult_nsu = '000000000000000', max_nsu = '000000000000000', proxima_em = null, ultimo_erro = null
      where restaurant_id = rid;
    -- Certificado de outra raiz não serve para o CNPJ novo.
    delete from public.fin_nfe_certificados c where c.restaurant_id = rid and left(c.cnpj, 8) <> left(digitos, 8);
  end if;
end
$$;
revoke execute on function public.fin_set_cnpj(uuid, text, text) from public, anon;
grant execute on function public.fin_set_cnpj(uuid, text, text) to authenticated;

-- ---------------------------------------------------------------------------------------------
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
  if split_part(path, '/', 2) in ('bot', 'nfe') and not public.fin_can_admin(rid) then
    return exists (
      select 1 from public.fin_entries e
      where e.restaurant_id = rid and e.receipt_path = path and e.status = 'confirmado'
        and e.origin in ('bot', 'sefaz')
        and (public.fin_can_see_partners(rid) or not public.fin_is_partner_account(e.account_id))
    );
  end if;
  return public.fin_can_see_partners(rid) or not exists (
    select 1 from public.fin_entries e
    where e.restaurant_id = rid and e.receipt_path = path and public.fin_is_partner_account(e.account_id)
  );
end
$$;

-- ---------------------------------------------------------------------------------------------
create function public.fin_settings_uf_guard() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if auth.uid() is null or public.has_role(new.restaurant_id, array['suporte']) then
    return new;
  end if;
  if (tg_op = 'UPDATE' and new.uf is distinct from old.uf) or (tg_op = 'INSERT' and new.uf <> 'BA') then
    raise exception 'sem acesso' using errcode = '42501';
  end if;
  return new;
end
$$;
revoke execute on function public.fin_settings_uf_guard() from public, anon, authenticated;

create trigger fin_settings_uf_guard before insert or update of uf on public.fin_settings
  for each row execute function public.fin_settings_uf_guard();
