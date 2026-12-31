-- Ringing a teammate into a video call.
create table if not exists public.video_rings (
  id uuid primary key default gen_random_uuid(),
  room_id uuid not null references public.video_rooms(id) on delete cascade,
  room_name text not null,
  from_user uuid not null references auth.users(id) on delete cascade,
  from_name text not null,
  to_user uuid not null references auth.users(id) on delete cascade,
  status text not null default 'ringing' check (status in ('ringing','answered','declined','cancelled')),
  created_at timestamptz not null default now()
);
create index if not exists video_rings_to on public.video_rings (to_user, created_at desc);
alter table public.video_rings enable row level security;
revoke all on public.video_rings from anon, authenticated;
-- Signed-in people can only read rings they made or received. All changes go through the server.
grant select on public.video_rings to authenticated;
grant all on public.video_rings to service_role;
drop policy if exists video_rings_mine on public.video_rings;
create policy video_rings_mine on public.video_rings for select to authenticated
  using (auth.uid() = to_user or auth.uid() = from_user);
do $$ begin
  if not exists (select 1 from pg_publication_tables where pubname = 'supabase_realtime' and tablename = 'video_rings') then
    alter publication supabase_realtime add table public.video_rings;
  end if;
end $$;

-- Who can be rung: active staff who have Video Calls. Only the server may ask.
create or replace function public.video_ring_staff()
returns table (user_id uuid, full_name text)
language sql security definer set search_path = '' stable as $$
  select p.user_id, p.full_name from public.staff_profiles p
  where p.active and (p.is_admin or exists (
    select 1 from public.staff_apps a where a.user_id = p.user_id and a.app_key = 'video'))
  order by p.full_name
$$;
revoke all on function public.video_ring_staff() from public, anon, authenticated;
grant execute on function public.video_ring_staff() to service_role;
