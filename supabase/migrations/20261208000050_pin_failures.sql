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
grant execute on function public.record_pin_failure(uuid, uuid) to service_role;

-- Id do usuário Auth com este e-mail (sem diferenciar maiúsculas), ou null.
-- Uma pessoa pode ser membro de vários restaurantes: o staff-admin liga o usuário existente em vez de convidar de novo.
-- Só a service role (Edge Function) chama.
create function public.auth_user_id_by_email(p_email text) returns uuid
language sql stable security definer set search_path = '' as $$
  select u.id from auth.users u where lower(u.email) = lower(p_email) limit 1
$$;

revoke execute on function public.auth_user_id_by_email(text) from public, anon, authenticated;
grant execute on function public.auth_user_id_by_email(text) to service_role;
