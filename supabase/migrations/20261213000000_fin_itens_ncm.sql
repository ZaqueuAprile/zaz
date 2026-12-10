-- Itens de notas sem insumo passam a trazer o NCM: a tela de Insumos usa para sugerir a ligação
-- (comida/bebida → insumo; uniforme, limpeza, embalagem → ignorar). Mesmo corpo, uma coluna a mais.
drop function public.fin_itens_sem_insumo(uuid);

create function public.fin_itens_sem_insumo(rid uuid)
returns table (emitente_cnpj text, emitente_nome text, codigo text, descricao text, unidade text,
  valor_unit_cents bigint, emitida_em date, ncm text)
language sql stable security definer set search_path = '' as $$
  select x.emitente_cnpj, x.emitente_nome, x.codigo, x.descricao, x.unidade, x.valor_unit_cents, x.emitida_em, x.ncm
  from (
    select distinct on (n.emitente_cnpj, i.codigo, upper(btrim(coalesce(i.unidade, ''))))
      n.emitente_cnpj, n.emitente_nome, i.codigo, i.descricao, i.unidade, i.valor_unit_cents, n.emitida_em, i.ncm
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
