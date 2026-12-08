-- Falha de PIN registrada de forma atômica: palpites em paralelo não perdem incrementos.
-- Grava a tentativa no restaurante (limite por restaurante) e soma 1 em pin_failures do membro
-- daquele restaurante, devolvendo a nova contagem (0 se o membro não é desse restaurante).
-- Só a service role (Edge Function) chama.
create function public.record_pin_failure(rid uuid, member_id uuid) returns int
language plpgsql volatile security definer set search_path = '' as $$
declare
  n int;
begin
  insert into public.pin_attempts (restaurant_id) values (rid);
  update public.members m set pin_failures = m.pin_failures + 1
    where m.id = record_pin_failure.member_id and m.restaurant_id = rid
    returning m.pin_failures into n;
  return coalesce(n, 0);
end
$$;

revoke execute on function public.record_pin_failure(uuid, uuid) from public, anon, authenticated;
