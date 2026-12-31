-- The alerts function cannot read staff_profiles directly, so it asks for active staff here.
create or replace function public.chat_push_staff() returns table (user_id uuid, full_name text)
language sql stable security definer set search_path = '' as $$
  select p.user_id, p.full_name from public.staff_profiles p where p.active
$$;
revoke all on function public.chat_push_staff() from public, anon, authenticated;
grant execute on function public.chat_push_staff() to service_role;
