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
  constraint fin_receita_linhas_preparo_fk foreign key (restaurant_id, preparo_id) references public.fin_preparos (restaurant_id, id) on delete cascade,
  foreign key (restaurant_id, insumo_id) references public.fin_insumos (restaurant_id, id) on delete restrict,
  constraint fin_receita_linhas_componente_fk foreign key (restaurant_id, componente_preparo_id) references public.fin_preparos (restaurant_id, id) on delete restrict
);
create index fin_receita_linhas_prato on public.fin_receita_linhas (restaurant_id, menu_item_id);
create index fin_receita_linhas_preparo on public.fin_receita_linhas (restaurant_id, preparo_id);
create index fin_receita_linhas_preparo_id on public.fin_receita_linhas (preparo_id) where preparo_id is not null;
create index fin_receita_linhas_insumo on public.fin_receita_linhas (restaurant_id, insumo_id);
create index fin_receita_linhas_componente on public.fin_receita_linhas (restaurant_id, componente_preparo_id);

-- Ligação por fornecedor + código + unidade da nota (uCom): o mesmo produto pode vir em "CX" numa nota e
-- em "UN" noutra, e cada unidade tem o seu fator. `unidade_nota` é guardada já normalizada
-- (upper(btrim(..)); '' quando a nota não traz unidade), para servir de chave.
create table public.fin_insumo_ligacoes (
  restaurant_id uuid not null references public.restaurants (id) on delete cascade,
  emitente_cnpj text not null,
  codigo text not null,
  unidade_nota text not null default '' check (unidade_nota = upper(btrim(unidade_nota))),
  insumo_id uuid,
  fator numeric,
  primary key (restaurant_id, emitente_cnpj, codigo, unidade_nota),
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

-- Preço, quantidade nas receitas e fator das ligações são relativos à unidade do insumo: com qualquer
-- um deles, a unidade não muda (erro 'unidade_em_uso'); sem uso, pode mudar.
create function public.fin_insumo_unidade_fixa() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if new.unidade <> old.unidade and (
    exists (select 1 from public.fin_insumo_precos p where p.insumo_id = old.id)
    or exists (select 1 from public.fin_receita_linhas l where l.restaurant_id = old.restaurant_id and l.insumo_id = old.id)
    or exists (select 1 from public.fin_insumo_ligacoes g where g.restaurant_id = old.restaurant_id and g.insumo_id = old.id)
  ) then
    raise exception 'unidade_em_uso' using errcode = '55006';
  end if;
  return new;
end
$$;
revoke execute on function public.fin_insumo_unidade_fixa() from public, anon, authenticated;

create trigger fin_insumo_unidade_fixa before update of unidade on public.fin_insumos
  for each row execute function public.fin_insumo_unidade_fixa();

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

-- ---------------------------------------------------------------------------------------------
-- Custo das fichas. Preço vigente = maior `desde`; no mesmo dia, 'manual' ganha de 'nota'.
-- Cada linha é aberta até os insumos (CTE recursiva), levando o multiplicador do caminho:
-- quantidade × fator_correcao ÷ rendimento de cada preparo atravessado. Insumo kg/L custa preço ÷ 1000
-- por g/mL; un, preço por un. Prato: centavos arredondados no fim; preparo: centavos por unidade do
-- rendimento, sem arredondar (nulo se o preparo não tem linhas). `faltando`: insumos sem preço (e
-- preparos sem linhas) alcançados. A cláusula `cycle` impede recursão infinita se um ciclo entrar nos dados
-- apesar do gatilho; o preparo que fecha o ciclo aparece em `faltando`. Vazio para quem não é dona/suporte.
create function public.fin_custo_fichas(rid uuid)
returns table (tipo text, id uuid, nome text, custo numeric, completo boolean, faltando text[])
language sql stable security definer set search_path = '' as $$
  with recursive
  precos as (
    select distinct on (p.insumo_id) p.insumo_id, p.preco_cents
    from public.fin_insumo_precos p
    where p.restaurant_id = rid
    order by p.insumo_id, p.desde desc, (p.origem = 'manual') desc
  ),
  linhas as (
    select l.menu_item_id, l.preparo_id, l.insumo_id, l.componente_preparo_id,
      l.quantidade * l.fator_correcao / coalesce(d.rendimento, 1) as mult
    from public.fin_receita_linhas l
    left join public.fin_preparos d on d.id = l.preparo_id
    where l.restaurant_id = rid and public.fin_can_admin(rid)
  ),
  arvore (tipo, raiz, insumo_id, componente_preparo_id, mult) as (
    select case when l.menu_item_id is not null then 'prato' else 'preparo' end,
      coalesce(l.menu_item_id, l.preparo_id), l.insumo_id, l.componente_preparo_id, l.mult
    from linhas l
    union all
    select a.tipo, a.raiz, l.insumo_id, l.componente_preparo_id, a.mult * l.mult
    from arvore a
    join linhas l on l.preparo_id = a.componente_preparo_id
  ) cycle componente_preparo_id set em_ciclo using caminho,
  folhas as (
    select a.tipo, a.raiz,
      a.mult * pc.preco_cents / case i.unidade when 'un' then 1 else 1000 end as valor,
      case
        when a.em_ciclo then c.nome
        when a.insumo_id is not null and pc.preco_cents is null then i.nome
        when a.componente_preparo_id is not null
          and not exists (select 1 from linhas x where x.preparo_id = a.componente_preparo_id) then c.nome
      end as falta
    from arvore a
    left join public.fin_insumos i on i.id = a.insumo_id
    left join precos pc on pc.insumo_id = a.insumo_id
    left join public.fin_preparos c on c.id = a.componente_preparo_id
  )
  select 'prato', m.id, m.name, round(coalesce(sum(f.valor), 0)), count(f.falta) = 0,
    coalesce(array_agg(distinct f.falta order by f.falta) filter (where f.falta is not null), '{}')
  from public.menu_items m
  join folhas f on f.tipo = 'prato' and f.raiz = m.id
  where m.restaurant_id = rid and public.fin_can_admin(rid)
  group by m.id, m.name
  union all
  select 'preparo', p.id, p.nome,
    case when count(f.raiz) > 0 then coalesce(sum(f.valor), 0) end,
    count(f.raiz) > 0 and count(f.falta) = 0,
    coalesce(array_agg(distinct f.falta order by f.falta) filter (where f.falta is not null), '{}')
  from public.fin_preparos p
  left join folhas f on f.tipo = 'preparo' and f.raiz = p.id
  where p.restaurant_id = rid and public.fin_can_admin(rid)
  group by p.id, p.nome
  order by 1, 3
$$;
revoke execute on function public.fin_custo_fichas(uuid) from public, anon;
grant execute on function public.fin_custo_fichas(uuid) to authenticated;

-- ---------------------------------------------------------------------------------------------
-- Preço dos insumos a partir de uma nota: cada item com ligação (fornecedor + código + unidade da nota) a
-- um insumo grava preço 'nota' em `emitida_em` = valor do item por unidade da nota ÷ fator, arredondado uma
-- vez só (valor_cents ÷ quantidade quando há quantidade; senão valor_unit_cents); mesmo dia → atualiza.
-- Se dois itens da nota caem no mesmo insumo, vale o de maior `n`. `p_codigo` e `p_unidade` (normalizada)
-- restringem a um produto/unidade.
create function public.fin_precos_da_nota(p_nfe_id uuid, p_codigo text, p_unidade text) returns int
language plpgsql security definer set search_path = '' as $$
declare
  gravados int;
begin
  insert into public.fin_insumo_precos (insumo_id, restaurant_id, desde, preco_cents, origem, nfe_item_id)
  select distinct on (lg.insumo_id)
    lg.insumo_id, n.restaurant_id, n.emitida_em,
    round(case when i.quantidade > 0 and i.valor_cents is not null then i.valor_cents / i.quantidade
      else i.valor_unit_cents end / lg.fator)::bigint,
    'nota', i.id
  from public.fin_nfe n
  join public.fin_nfe_itens i on i.nfe_id = n.id
  join public.fin_insumo_ligacoes lg
    on lg.restaurant_id = n.restaurant_id and lg.emitente_cnpj = n.emitente_cnpj and lg.codigo = i.codigo
      and lg.unidade_nota = upper(btrim(coalesce(i.unidade, '')))
  where n.id = p_nfe_id and n.emitida_em is not null and i.valor_unit_cents is not null
    and lg.insumo_id is not null and (p_codigo is null or i.codigo = p_codigo)
    and (p_unidade is null or lg.unidade_nota = p_unidade)
  order by lg.insumo_id, i.n desc
  on conflict (insumo_id, desde, origem) do update
    set preco_cents = excluded.preco_cents, nfe_item_id = excluded.nfe_item_id;
  get diagnostics gravados = row_count;
  return gravados;
end
$$;
revoke execute on function public.fin_precos_da_nota(uuid, text, text) from public, anon, authenticated;

-- Chamada pela importação (servidor) depois de gravar os itens; devolve quantos preços gravou.
create function public.fin_insumos_da_nota(p_nfe_id uuid) returns int
language sql security definer set search_path = '' as $$
  select public.fin_precos_da_nota(p_nfe_id, null, null)
$$;
revoke execute on function public.fin_insumos_da_nota(uuid) from public, anon, authenticated;
grant execute on function public.fin_insumos_da_nota(uuid) to service_role;

-- Produtos (fornecedor + código + unidade da nota, normalizada) das notas lançadas dos últimos 90 dias (no
-- fuso do restaurante) que ainda não têm ligação para aquela unidade (nem ignorada), com os dados da nota
-- mais recente. Itens sem valor unitário ficam de fora (não dariam preço; como em fin_ligar_item).
-- Vazio para quem não é dona/suporte.
create function public.fin_itens_sem_insumo(rid uuid)
returns table (emitente_cnpj text, emitente_nome text, codigo text, descricao text, unidade text,
  valor_unit_cents bigint, emitida_em date)
language sql stable security definer set search_path = '' as $$
  select x.emitente_cnpj, x.emitente_nome, x.codigo, x.descricao, x.unidade, x.valor_unit_cents, x.emitida_em
  from (
    select distinct on (n.emitente_cnpj, i.codigo, upper(btrim(coalesce(i.unidade, ''))))
      n.emitente_cnpj, n.emitente_nome, i.codigo, i.descricao, i.unidade, i.valor_unit_cents, n.emitida_em
    from public.fin_nfe n
    join public.fin_nfe_itens i on i.nfe_id = n.id
    where public.fin_can_admin(rid) and n.restaurant_id = rid and n.situacao = 'lancada'
      and n.emitente_cnpj is not null and i.codigo is not null and i.valor_unit_cents is not null
      and n.emitida_em >= (select (now() at time zone r.timezone)::date - 90 from public.restaurants r where r.id = rid)
      and not exists (
        select 1 from public.fin_insumo_ligacoes lg
        where lg.restaurant_id = rid and lg.emitente_cnpj = n.emitente_cnpj and lg.codigo = i.codigo
          and lg.unidade_nota = upper(btrim(coalesce(i.unidade, ''))))
    order by n.emitente_cnpj, i.codigo, upper(btrim(coalesce(i.unidade, ''))), n.emitida_em desc, n.created_at desc, i.n desc
  ) x
  order by x.emitente_nome, x.emitente_cnpj, x.descricao, x.codigo, x.unidade
$$;
revoke execute on function public.fin_itens_sem_insumo(uuid) from public, anon;
grant execute on function public.fin_itens_sem_insumo(uuid) to authenticated;

-- Liga um produto da nota (fornecedor + código + unidade da nota) a um insumo, com o fator (quantas unidades
-- do insumo, kg/L/un, vêm em 1 unidade da nota); `p_insumo` nulo = ignorar (não é ingrediente) só aquela
-- unidade. A unidade é normalizada (upper(btrim(..))). Com insumo, já grava o preço do item com essa unidade
-- na nota lançada mais recente daquele produto.
create function public.fin_ligar_item(rid uuid, p_cnpj text, p_codigo text, p_unidade text, p_insumo uuid, p_fator numeric)
returns void
language plpgsql security definer set search_path = '' as $$
declare
  un text := upper(btrim(coalesce(p_unidade, '')));
  ultima uuid;
begin
  if not public.fin_can_admin(rid) then
    raise exception 'sem acesso' using errcode = '42501';
  end if;
  insert into public.fin_insumo_ligacoes (restaurant_id, emitente_cnpj, codigo, unidade_nota, insumo_id, fator)
  values (rid, p_cnpj, p_codigo, un, p_insumo, case when p_insumo is not null then p_fator end)
  on conflict (restaurant_id, emitente_cnpj, codigo, unidade_nota) do update
    set insumo_id = excluded.insumo_id, fator = excluded.fator;
  if p_insumo is null then
    return;
  end if;
  select n.id into ultima
  from public.fin_nfe n
  where n.restaurant_id = rid and n.emitente_cnpj = p_cnpj and n.situacao = 'lancada' and n.emitida_em is not null
    and exists (select 1 from public.fin_nfe_itens i
      where i.nfe_id = n.id and i.codigo = p_codigo and upper(btrim(coalesce(i.unidade, ''))) = un
        and i.valor_unit_cents is not null)
  order by n.emitida_em desc, n.created_at desc
  limit 1;
  if ultima is not null then
    perform public.fin_precos_da_nota(ultima, p_codigo, un);
  end if;
end
$$;
revoke execute on function public.fin_ligar_item(uuid, text, text, text, uuid, numeric) from public, anon;
grant execute on function public.fin_ligar_item(uuid, text, text, text, uuid, numeric) to authenticated;

-- Ligações já feitas (para ver, trocar o fator ou desligar), com o fornecedor e a descrição do item da
-- nota mais recente daquele produto/unidade (nulos se a nota não existe mais). Vazio para quem não é
-- dona/suporte. Desligar = apagar a linha de fin_insumo_ligacoes (RLS); os preços já gravados ficam.
create function public.fin_ligacoes(rid uuid)
returns table (emitente_cnpj text, emitente_nome text, codigo text, unidade_nota text, descricao text,
  insumo_id uuid, insumo_nome text, fator numeric)
language sql stable security definer set search_path = '' as $$
  select lg.emitente_cnpj, ult.emitente_nome, lg.codigo, lg.unidade_nota, ult.descricao, lg.insumo_id, ins.nome, lg.fator
  from public.fin_insumo_ligacoes lg
  left join public.fin_insumos ins on ins.id = lg.insumo_id
  left join lateral (
    select n.emitente_nome, i.descricao
    from public.fin_nfe n
    join public.fin_nfe_itens i on i.nfe_id = n.id
    where n.restaurant_id = rid and n.emitente_cnpj = lg.emitente_cnpj and i.codigo = lg.codigo
      and upper(btrim(coalesce(i.unidade, ''))) = lg.unidade_nota
    order by n.emitida_em desc nulls last, n.created_at desc, i.n desc
    limit 1
  ) ult on true
  where lg.restaurant_id = rid and public.fin_can_admin(rid)
  order by coalesce(ult.emitente_nome, lg.emitente_cnpj), lg.emitente_cnpj, coalesce(ult.descricao, lg.codigo), lg.codigo, lg.unidade_nota
$$;
revoke execute on function public.fin_ligacoes(uuid) from public, anon;
grant execute on function public.fin_ligacoes(uuid) to authenticated;

-- ---------------------------------------------------------------------------------------------
-- Troca as linhas da receita de um prato (p_menu_item) ou de um preparo (p_preparo) numa transação só:
-- se qualquer linha falhar (ex.: 'ciclo_preparo'), a receita antiga continua como estava.
-- p_linhas: [{insumo_id, componente_preparo_id, quantidade, fator_correcao, ordem}, ...]
create function public.fin_salvar_receita(rid uuid, p_menu_item uuid, p_preparo uuid, p_linhas jsonb)
returns void
language plpgsql security definer set search_path = '' as $$
begin
  if not public.fin_can_admin(rid) then
    raise exception 'sem acesso' using errcode = '42501';
  end if;
  if num_nonnulls(p_menu_item, p_preparo) <> 1 then
    raise exception 'informe o prato ou o preparo' using errcode = '22023';
  end if;
  if p_menu_item is not null and not exists (select 1 from public.menu_items where id = p_menu_item and restaurant_id = rid) then
    raise exception 'prato de outro restaurante' using errcode = '42501';
  end if;
  if p_preparo is not null and not exists (select 1 from public.fin_preparos where id = p_preparo and restaurant_id = rid) then
    raise exception 'preparo de outro restaurante' using errcode = '42501';
  end if;
  delete from public.fin_receita_linhas
  where restaurant_id = rid and menu_item_id is not distinct from p_menu_item and preparo_id is not distinct from p_preparo;
  insert into public.fin_receita_linhas (restaurant_id, menu_item_id, preparo_id, insumo_id, componente_preparo_id, quantidade, fator_correcao, ordem)
  select rid, p_menu_item, p_preparo, l.insumo_id, l.componente_preparo_id, l.quantidade, coalesce(l.fator_correcao, 1), coalesce(l.ordem, 0)
  from jsonb_to_recordset(coalesce(p_linhas, '[]'::jsonb))
    as l(insumo_id uuid, componente_preparo_id uuid, quantidade numeric, fator_correcao numeric, ordem int);
end
$$;
revoke execute on function public.fin_salvar_receita(uuid, uuid, uuid, jsonb) from public, anon;
grant execute on function public.fin_salvar_receita(uuid, uuid, uuid, jsonb) to authenticated;
