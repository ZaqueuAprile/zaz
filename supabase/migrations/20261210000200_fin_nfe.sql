-- Hub da Aprile, notas de compra da SEFAZ (banco): notas, itens, ligação com os lançamentos, estado da busca
-- e certificados A1 cifrados. Tudo é escrito só pelo servidor (service role); o app lê (dona/suporte) e
-- chama funções. Lançamento 'sefaz' e arquivo em <restaurante>/nfe/ seguem a regra do bot.

-- ---------------------------------------------------------------------------------------------
-- UF do restaurante (cUFAutor da consulta) e CNPJ editável só pelo suporte
alter table public.fin_settings add column uf text not null default 'BA'
  check (uf in ('AC','AL','AP','AM','BA','CE','DF','ES','GO','MA','MT','MS','MG','PA','PB','PR','PE','PI','RJ','RN','RS','RO','RR','SC','SP','SE','TO'));

create function public.fin_set_cnpj(rid uuid, p_cnpj text, p_uf text) returns void
language plpgsql security definer set search_path = '' as $$
declare
  digitos text := regexp_replace(coalesce(p_cnpj, ''), '\D', '', 'g');
  sigla text := upper(btrim(coalesce(p_uf, '')));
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
  update public.restaurants set cnpj = digitos where id = rid;
  insert into public.fin_settings (restaurant_id, uf) values (rid, sigla)
    on conflict (restaurant_id) do update set uf = excluded.uf;
end
$$;
revoke execute on function public.fin_set_cnpj(uuid, text, text) from public, anon;
grant execute on function public.fin_set_cnpj(uuid, text, text) to authenticated;

-- ---------------------------------------------------------------------------------------------
-- Tabelas
create table public.fin_nfe (
  id uuid primary key default gen_random_uuid(),
  restaurant_id uuid not null references public.restaurants (id) on delete cascade,
  chave text not null check (chave ~ '^[0-9]{44}$'),
  numero text,
  serie text,
  emitida_em date,
  emitente_cnpj text,
  emitente_nome text,
  valor_cents bigint,
  situacao text not null check (situacao in ('resumo', 'lancada', 'cancelada', 'recusada')),
  motivo text,
  origem text not null check (origem in ('xml', 'sefaz')),
  xml_path text,
  alerta_dispensado boolean not null default false,
  -- Reserva curta da importação (evita duas importações da mesma nota ao mesmo tempo); nula = livre.
  processando_ate timestamptz,
  created_at timestamptz not null default now(),
  cancelada_em timestamptz,
  unique (restaurant_id, chave)
);

create table public.fin_nfe_itens (
  id uuid primary key default gen_random_uuid(),
  nfe_id uuid not null references public.fin_nfe (id) on delete cascade,
  n int not null,
  codigo text,
  descricao text,
  ncm text,
  cfop text,
  unidade text,
  quantidade numeric,
  valor_unit_cents bigint,
  valor_cents bigint,
  unique (nfe_id, n)
);

create table public.fin_nfe_lancamentos (
  nfe_id uuid not null references public.fin_nfe (id) on delete cascade,
  entry_id uuid not null references public.fin_entries (id) on delete cascade,
  parcela int not null,
  duplicate_of uuid references public.fin_entries (id) on delete set null,
  primary key (nfe_id, parcela)
);
create index fin_nfe_lancamentos_entry on public.fin_nfe_lancamentos (entry_id);
create index fin_nfe_lancamentos_duplicate on public.fin_nfe_lancamentos (duplicate_of);

create table public.fin_nfe_sync (
  restaurant_id uuid primary key references public.restaurants (id) on delete cascade,
  ult_nsu text not null default '000000000000000',
  max_nsu text not null default '000000000000000',
  ultima_em timestamptz,
  proxima_em timestamptz,
  ultimo_status text,
  ultimo_erro text,
  notas_ultima int not null default 0
);

create table public.fin_nfe_certificados (
  restaurant_id uuid primary key references public.restaurants (id) on delete cascade,
  pfx_cifrado text not null,
  senha_cifrada text not null,
  cnpj text not null,
  titular text not null,
  valido_ate date not null,
  created_at timestamptz not null default now()
);

create index fin_nfe_mes on public.fin_nfe (restaurant_id, emitida_em);

-- ---------------------------------------------------------------------------------------------
-- RLS: leitura só da dona/suporte; nenhuma escrita do app; certificados sem acesso algum do app.
alter table public.fin_nfe enable row level security;
alter table public.fin_nfe_itens enable row level security;
alter table public.fin_nfe_lancamentos enable row level security;
alter table public.fin_nfe_sync enable row level security;
alter table public.fin_nfe_certificados enable row level security;

revoke all on public.fin_nfe, public.fin_nfe_itens, public.fin_nfe_lancamentos, public.fin_nfe_sync,
  public.fin_nfe_certificados from anon, authenticated;
grant select on public.fin_nfe, public.fin_nfe_itens, public.fin_nfe_lancamentos, public.fin_nfe_sync to authenticated;

create policy fin_nfe_select on public.fin_nfe for select to authenticated
  using (public.fin_can_admin(restaurant_id));
create policy fin_nfe_itens_select on public.fin_nfe_itens for select to authenticated
  using (exists (select 1 from public.fin_nfe n where n.id = nfe_id and public.fin_can_admin(n.restaurant_id)));
create policy fin_nfe_lancamentos_select on public.fin_nfe_lancamentos for select to authenticated
  using (exists (select 1 from public.fin_nfe n where n.id = nfe_id and public.fin_can_admin(n.restaurant_id)));
create policy fin_nfe_sync_select on public.fin_nfe_sync for select to authenticated
  using (public.fin_can_admin(restaurant_id));

-- ---------------------------------------------------------------------------------------------
-- Funções
create function public.fin_nfe_dismiss_alert(p_id uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare
  rid uuid;
begin
  select n.restaurant_id into rid from public.fin_nfe n where n.id = p_id for update;
  if not found or not public.fin_can_admin(rid) then
    raise exception 'sem acesso' using errcode = '42501';
  end if;
  update public.fin_nfe set alerta_dispensado = true where id = p_id;
end
$$;
revoke execute on function public.fin_nfe_dismiss_alert(uuid) from public, anon;
grant execute on function public.fin_nfe_dismiss_alert(uuid) to authenticated;

-- Campos públicos do certificado e da última busca (nunca o .pfx nem a senha). Vazio para quem não é dona/suporte.
create function public.fin_nfe_cert_status(rid uuid) returns table (
  cnpj text, titular text, valido_ate date, ultima_em timestamptz, proxima_em timestamptz,
  ultimo_status text, ultimo_erro text, notas_ultima int)
language sql stable security definer set search_path = '' as $$
  select c.cnpj, c.titular, c.valido_ate, s.ultima_em, s.proxima_em, s.ultimo_status, s.ultimo_erro, coalesce(s.notas_ultima, 0)
  from (select 1) x
  left join public.fin_nfe_certificados c on c.restaurant_id = rid
  left join public.fin_nfe_sync s on s.restaurant_id = rid
  where public.fin_can_admin(rid)
$$;
revoke execute on function public.fin_nfe_cert_status(uuid) from public, anon;
grant execute on function public.fin_nfe_cert_status(uuid) to authenticated;

-- ---------------------------------------------------------------------------------------------
-- Arquivos em <restaurante>/nfe/ seguem a regra de bot/: lê a dona/suporte, ou quem vê um lançamento
-- confirmado com aquele arquivo; ninguém do app grava.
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
        and (public.fin_can_see_partners(rid) or not public.fin_is_partner_account(e.account_id))
    );
  end if;
  return public.fin_can_see_partners(rid) or not exists (
    select 1 from public.fin_entries e
    where e.restaurant_id = rid and e.receipt_path = path and public.fin_is_partner_account(e.account_id)
  );
end
$$;

create or replace function public.fin_can_write_receipt(path text) returns boolean
language sql stable security definer set search_path = '' as $$
  select split_part(path, '/', 2) not in ('bot', 'nfe') and public.fin_can_see_receipt(path)
$$;

-- Lançamento do bot ou da SEFAZ ainda não confirmado (a conferir ou descartado): só a dona/suporte.
alter policy fin_entries_all on public.fin_entries
  using (public.fin_can_see(restaurant_id)
    and (public.fin_can_see_partners(restaurant_id) or not public.fin_is_partner_account(account_id))
    and (origin not in ('bot', 'sefaz') or status = 'confirmado' or public.fin_can_admin(restaurant_id)))
  with check (public.fin_can_see(restaurant_id)
    and (public.fin_can_see_partners(restaurant_id) or not public.fin_is_partner_account(account_id))
    and (origin not in ('bot', 'sefaz') or status = 'confirmado' or public.fin_can_admin(restaurant_id)));
