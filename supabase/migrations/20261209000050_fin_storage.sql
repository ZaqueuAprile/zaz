-- Hub da Aprile, financeiro: bucket privado dos comprovantes. Caminho: <restaurante>/<aaaa>/<mm>/<uuid>-<nome>.
-- Lê e grava quem vê o financeiro do restaurante do primeiro segmento; comprovante de lançamento de sócio só
-- quem vê sócios (public.fin_can_see_receipt). Sem o schema storage (PGlite nos testes), não faz nada.
do $$
begin
  if exists (select 1 from pg_namespace where nspname = 'storage') then
    insert into storage.buckets (id, name, public) values ('fin-comprovantes', 'fin-comprovantes', false)
      on conflict (id) do update set public = false;

    execute $p$
      create policy fin_comprovantes_select on storage.objects for select to authenticated
        using (bucket_id = 'fin-comprovantes' and public.fin_can_see_receipt(name))
    $p$;
    execute $p$
      create policy fin_comprovantes_insert on storage.objects for insert to authenticated
        with check (bucket_id = 'fin-comprovantes' and public.fin_can_see_receipt(name))
    $p$;
    execute $p$
      create policy fin_comprovantes_update on storage.objects for update to authenticated
        using (bucket_id = 'fin-comprovantes' and public.fin_can_see_receipt(name))
        with check (bucket_id = 'fin-comprovantes' and public.fin_can_see_receipt(name))
    $p$;
    execute $p$
      create policy fin_comprovantes_delete on storage.objects for delete to authenticated
        using (bucket_id = 'fin-comprovantes' and public.fin_can_see_receipt(name))
    $p$;
  end if;
end
$$;
