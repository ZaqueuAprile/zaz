-- Busca automática das notas na SEFAZ: chama a Edge Function fin-nfe-sync a cada 15 minutos.
-- O endereço do projeto e o segredo (CRON_SECRET) ficam no cofre (vault), nunca no repositório:
--   select vault.create_secret('<https://<ref>.supabase.co>', 'fin_project_url');
--   select vault.create_secret('<mesmo valor de CRON_SECRET>', 'fin_cron_secret');
create extension if not exists pg_cron;
create extension if not exists pg_net;

create or replace function public.fin_nfe_sync_disparar()
returns bigint
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_url text;
  v_seg text;
begin
  select decrypted_secret into v_url from vault.decrypted_secrets where name = 'fin_project_url';
  select decrypted_secret into v_seg from vault.decrypted_secrets where name = 'fin_cron_secret';
  if v_url is null or v_seg is null then
    raise warning 'fin_nfe_sync_disparar: faltam fin_project_url/fin_cron_secret no vault';
    return null;
  end if;
  return net.http_post(
    url := v_url || '/functions/v1/fin-nfe-sync',
    headers := jsonb_build_object('Content-Type', 'application/json', 'x-cron-secret', v_seg),
    body := '{}'::jsonb,
    timeout_milliseconds := 120000
  );
end;
$$;

revoke all on function public.fin_nfe_sync_disparar() from public, anon, authenticated;

select cron.unschedule(jobid) from cron.job where jobname = 'fin-nfe-sync';
select cron.schedule('fin-nfe-sync', '*/15 * * * *', 'select public.fin_nfe_sync_disparar()');
