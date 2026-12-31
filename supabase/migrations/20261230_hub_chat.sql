-- Team chat for the NAGeo hub. Safe to run more than once.
create schema if not exists private;

create or replace function private.is_active_staff() returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.staff_profiles where user_id = auth.uid() and active)
$$;
revoke all on function private.is_active_staff() from public;
grant execute on function private.is_active_staff() to authenticated;

-- kind 'room': open to all staff, or only picked people when restricted. kind 'group': only the people in it.
create table if not exists public.chat_rooms (
  id uuid primary key default gen_random_uuid(),
  name text not null check (char_length(btrim(name)) between 1 and 40),
  kind text not null check (kind in ('room','group')),
  created_by uuid not null references auth.users(id),
  created_at timestamptz not null default now(),
  restricted boolean not null default false,
  roles text[] not null default '{}',                 -- staff roles let into a restricted room
  closed boolean not null default false               -- closed rooms are hidden, not erased
);
create unique index if not exists chat_rooms_open_name on public.chat_rooms (lower(name)) where kind = 'room' and not closed;
create table if not exists public.chat_room_members (
  room_id uuid not null references public.chat_rooms(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  primary key (room_id, user_id)
);

create table if not exists public.chat_messages (
  id bigint generated always as identity primary key,
  sender uuid not null default auth.uid() references auth.users(id),
  recipient uuid references auth.users(id),          -- empty = everyone
  room_id uuid references public.chat_rooms(id),    -- set for room and group messages
  check (room_id is null or recipient is null),
  body text not null default '' check (char_length(body) <= 4000),
  photo text,                                        -- file name in the chat-photos bucket
  check (btrim(body) <> '' or photo is not null),
  created_at timestamptz not null default now(),
  pushed_at timestamptz
);
create index if not exists chat_messages_recipient on public.chat_messages (recipient, id);
create index if not exists chat_messages_room on public.chat_messages (room_id, id);

create table if not exists public.chat_reads (
  user_id uuid not null references auth.users(id) on delete cascade,
  thread text not null,                              -- 'all', 'r:<room id>' or the other person's id
  last_id bigint not null,
  primary key (user_id, thread)
);
create table if not exists public.chat_push_subs (
  endpoint text primary key,
  user_id uuid not null references auth.users(id) on delete cascade,
  p256dh text not null,
  auth text not null,
  updated_at timestamptz not null default now()
);

create or replace function private.in_room(p_room uuid, p_user uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (
    select 1 from public.chat_rooms r join public.staff_profiles p on p.user_id = p_user and p.active
    where r.id = p_room and not r.closed and (
      exists (select 1 from public.chat_room_members m where m.room_id = r.id and m.user_id = p_user)
      or (r.kind = 'room' and (not r.restricted or p.is_admin or p.categories && r.roles))))
$$;
revoke all on function private.in_room(uuid, uuid) from public;
create or replace function private.can_see_room(p_room uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select private.in_room(p_room, auth.uid())
$$;
revoke all on function private.can_see_room(uuid) from public;
grant execute on function private.can_see_room(uuid) to authenticated;

alter table public.chat_rooms enable row level security;
alter table public.chat_room_members enable row level security;
alter table public.chat_messages enable row level security;
alter table public.chat_reads enable row level security;
alter table public.chat_push_subs enable row level security;
revoke all on public.chat_rooms, public.chat_room_members, public.chat_messages, public.chat_reads, public.chat_push_subs from anon, authenticated;
grant select on public.chat_rooms, public.chat_room_members, public.chat_messages to authenticated;
grant insert (recipient, room_id, body, photo) on public.chat_messages to authenticated;
grant all on public.chat_rooms, public.chat_room_members, public.chat_messages, public.chat_reads, public.chat_push_subs to service_role;

-- Rooms and members are changed only through the functions below.
drop policy if exists "see my rooms" on public.chat_rooms;
create policy "see my rooms" on public.chat_rooms for select to authenticated using (private.can_see_room(id));
drop policy if exists "see my room members" on public.chat_room_members;
create policy "see my room members" on public.chat_room_members for select to authenticated using (private.can_see_room(room_id));
drop policy if exists "read team and own" on public.chat_messages;
create policy "read team and own" on public.chat_messages for select to authenticated
  using (private.is_active_staff() and case when room_id is not null then private.can_see_room(room_id)
    else recipient is null or recipient = auth.uid() or sender = auth.uid() end);
drop policy if exists "send as self" on public.chat_messages;
create policy "send as self" on public.chat_messages for insert to authenticated
  with check (private.is_active_staff() and sender = auth.uid() and (room_id is null or private.can_see_room(room_id))
    and (photo is null or starts_with(photo, auth.uid()::text || '/')));
-- chat_reads and chat_push_subs have no policies: only the functions below touch them.

create or replace function public.chat_people() returns table (user_id uuid, full_name text, is_admin boolean)
language sql stable security definer set search_path = '' as $$
  select p.user_id, p.full_name, p.is_admin from public.staff_profiles p
  where p.active and private.is_active_staff() order by p.full_name
$$;

create or replace function public.chat_unread() returns table (thread text, n bigint)
language sql stable security definer set search_path = '' as $$
  select t.thread, count(*) from (
    select m.id, case when m.room_id is not null then 'r:' || m.room_id::text
                      when m.recipient is null then 'all' else m.sender::text end as thread
    from public.chat_messages m
    where m.sender <> auth.uid() and case when m.room_id is not null then private.can_see_room(m.room_id)
          else m.recipient is null or m.recipient = auth.uid() end
  ) t
  left join public.chat_reads r on r.user_id = auth.uid() and r.thread = t.thread
  where private.is_active_staff() and t.id > coalesce(r.last_id, 0)
  group by t.thread
$$;

create or replace function public.chat_create(p_name text, p_kind text, p_members uuid[] default '{}', p_restricted boolean default false, p_roles text[] default '{}') returns uuid
language plpgsql security definer set search_path = '' as $$
declare v_id uuid;
begin
  if not private.is_active_staff() then raise exception 'Not allowed'; end if;
  insert into public.chat_rooms (name, kind, created_by, restricted, roles)
  values (btrim(p_name), p_kind, auth.uid(), p_kind = 'room' and p_restricted,
          case when p_kind = 'room' and p_restricted then p_roles else '{}' end) returning id into v_id;
  if p_kind = 'group' or p_restricted then
    insert into public.chat_room_members (room_id, user_id)
    select v_id, p.user_id from public.staff_profiles p where p.active and (p.user_id = auth.uid() or p.user_id = any(p_members));
  end if;
  return v_id;
end $$;

-- Anyone in a group can add people. New people can read what was said before.
create or replace function public.chat_add_members(p_room uuid, p_members uuid[]) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if not private.can_see_room(p_room) or not exists (select 1 from public.chat_rooms where id = p_room and kind = 'group') then
    raise exception 'Not allowed';
  end if;
  -- Older messages are readable but do not count as unread.
  insert into public.chat_reads (user_id, thread, last_id)
  select p.user_id, 'r:' || p_room::text, coalesce((select max(id) from public.chat_messages where room_id = p_room), 0)
  from public.staff_profiles p where p.active and p.user_id = any(p_members)
    and not exists (select 1 from public.chat_room_members m where m.room_id = p_room and m.user_id = p.user_id)
  on conflict (user_id, thread) do update set last_id = excluded.last_id;
  insert into public.chat_room_members (room_id, user_id)
  select p_room, p.user_id from public.staff_profiles p where p.active and p.user_id = any(p_members)
  on conflict do nothing;
end $$;

create or replace function public.chat_leave(p_room uuid) returns void
language sql security definer set search_path = '' as $$
  delete from public.chat_room_members where room_id = p_room and user_id = auth.uid()
$$;

-- Who sees a room or group is chosen by the person who made it, or by an admin.
-- (For a group, the admin has to be in it.)
drop function if exists public.chat_set_access(uuid, boolean, uuid[]);
create or replace function public.chat_set_access(p_room uuid, p_restricted boolean, p_members uuid[], p_roles text[] default '{}') returns void
language plpgsql security definer set search_path = '' as $$
declare v_maker uuid; v_kind text; v_limit boolean;
begin
  select r.created_by, r.kind into v_maker, v_kind from public.chat_rooms r
  where r.id = p_room and not r.closed and private.is_active_staff()
    and (r.kind = 'room' or private.can_see_room(r.id))
    and (r.created_by = auth.uid() or exists (select 1 from public.staff_profiles p where p.user_id = auth.uid() and p.is_admin));
  if not found then raise exception 'Not allowed'; end if;
  v_limit := v_kind = 'group' or p_restricted;
  -- People who gain access do not get the old messages counted as unread.
  insert into public.chat_reads (user_id, thread, last_id)
  select p.user_id, 'r:' || p_room::text, coalesce((select max(id) from public.chat_messages where room_id = p_room), 0)
  from public.staff_profiles p where p.active and (p.user_id = any(p_members) or p.categories && p_roles)
    and not private.in_room(p_room, p.user_id)
  on conflict (user_id, thread) do update set last_id = excluded.last_id;
  update public.chat_rooms set restricted = v_kind = 'room' and p_restricted,
    roles = case when v_kind = 'room' and p_restricted then p_roles else '{}' end where id = p_room;
  delete from public.chat_room_members where room_id = p_room;
  if v_limit then
    -- The person who made it stays in, unless they had already left a group.
    insert into public.chat_room_members (room_id, user_id)
    select p_room, p.user_id from public.staff_profiles p
    where p.active and (p.user_id = any(p_members) or p.user_id = auth.uid() and v_kind = 'group' or p.user_id = v_maker and v_kind = 'room');
  end if;
end $$;

-- Who should be alerted about a message in a room or group. Server only.
create or replace function public.chat_room_audience(p_room uuid) returns table (user_id uuid)
language sql stable security definer set search_path = '' as $$
  select p.user_id from public.staff_profiles p where private.in_room(p_room, p.user_id)
$$;
revoke all on function public.chat_room_audience(uuid) from public, anon, authenticated;
grant execute on function public.chat_room_audience(uuid) to service_role;

-- Only the person who made a room, or an admin, can close it.
create or replace function public.chat_close_room(p_room uuid) returns void
language plpgsql security definer set search_path = '' as $$
begin
  update public.chat_rooms r set closed = true
  where r.id = p_room and r.kind = 'room' and private.is_active_staff()
    and (r.created_by = auth.uid() or exists (select 1 from public.staff_profiles p where p.user_id = auth.uid() and p.is_admin));
  if not found then raise exception 'Not allowed'; end if;
end $$;

create or replace function public.chat_mark_read(p_thread text, p_id bigint) returns void
language sql security definer set search_path = '' as $$
  insert into public.chat_reads as r (user_id, thread, last_id)
  select auth.uid(), p_thread, p_id where private.is_active_staff()
  on conflict (user_id, thread) do update set last_id = greatest(r.last_id, excluded.last_id)
$$;

create or replace function public.chat_save_sub(p_endpoint text, p_p256dh text, p_auth text) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if not private.is_active_staff() then raise exception 'Not allowed'; end if;
  -- Only real browser push services, so the server can't be pointed anywhere else.
  if p_endpoint !~ '^https://(fcm\.googleapis\.com|updates\.push\.services\.mozilla\.com|[a-z0-9.-]+\.push\.apple\.com|[a-z0-9.-]+\.notify\.windows\.com)/' then
    raise exception 'Unknown push service';
  end if;
  insert into public.chat_push_subs (endpoint, user_id, p256dh, auth) values (p_endpoint, auth.uid(), p_p256dh, p_auth)
  on conflict (endpoint) do update set user_id = excluded.user_id, p256dh = excluded.p256dh, auth = excluded.auth, updated_at = now();
end $$;

create or replace function public.chat_drop_sub(p_endpoint text) returns void
language sql security definer set search_path = '' as $$
  delete from public.chat_push_subs where endpoint = p_endpoint and user_id = auth.uid()
$$;

revoke all on function public.chat_people(), public.chat_unread(), public.chat_mark_read(text,bigint),
  public.chat_save_sub(text,text,text), public.chat_drop_sub(text), public.chat_create(text,text,uuid[],boolean,text[]), public.chat_set_access(uuid,boolean,uuid[],text[]),
  public.chat_add_members(uuid,uuid[]), public.chat_leave(uuid), public.chat_close_room(uuid) from public, anon;
grant execute on function public.chat_people(), public.chat_unread(), public.chat_mark_read(text,bigint),
  public.chat_save_sub(text,text,text), public.chat_drop_sub(text), public.chat_create(text,text,uuid[],boolean,text[]), public.chat_set_access(uuid,boolean,uuid[],text[]),
  public.chat_add_members(uuid,uuid[]), public.chat_leave(uuid), public.chat_close_room(uuid) to authenticated;

-- Photos: a private bucket. A photo can be opened by its sender, and by anyone who can read the message it is in.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('chat-photos', 'chat-photos', false, 5242880, array['image/jpeg'])
on conflict (id) do nothing;
drop policy if exists "chat photos upload" on storage.objects;
create policy "chat photos upload" on storage.objects for insert to authenticated
  with check (bucket_id = 'chat-photos' and private.is_active_staff() and starts_with(name, auth.uid()::text || '/'));
drop policy if exists "chat photos view" on storage.objects;
create policy "chat photos view" on storage.objects for select to authenticated
  using (bucket_id = 'chat-photos' and private.is_active_staff() and (starts_with(name, auth.uid()::text || '/')
    or exists (select 1 from public.chat_messages m where m.photo = storage.objects.name)));
create index if not exists chat_messages_photo on public.chat_messages (photo) where photo is not null;

do $$ begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime')
     and not exists (select 1 from pg_publication_tables where pubname = 'supabase_realtime' and tablename = 'chat_messages') then
    alter publication supabase_realtime add table public.chat_messages;
  end if;
end $$;

-- "Save to Files": remembers who has already entered the NAGeo Files code, on any computer.
create table if not exists public.files_unlocks (
  user_id uuid primary key references auth.users(id) on delete cascade,
  unlocked_at timestamptz not null default now()
);
alter table public.files_unlocks enable row level security;
revoke all on public.files_unlocks from anon, authenticated;   -- only the functions below touch it

create or replace function public.files_status() returns json
language sql stable security definer set search_path = '' as $$
  select json_build_object('allowed', private.has_app('files'),
    'unlocked', private.has_app('files') and exists (select 1 from public.files_unlocks where user_id = auth.uid()))
$$;
create or replace function public.files_remember_unlock() returns void
language sql security definer set search_path = '' as $$
  insert into public.files_unlocks (user_id) select auth.uid() where private.has_app('files') on conflict (user_id) do nothing
$$;
revoke all on function public.files_status(), public.files_remember_unlock() from public, anon;
grant execute on function public.files_status(), public.files_remember_unlock() to authenticated;

-- Notification signing key. The chat-push function makes it on first use; only the server can read it.
create table if not exists public.chat_keys (
  id int primary key default 1 check (id = 1),
  pub text not null,
  priv text not null
);
alter table public.chat_keys enable row level security;
revoke all on public.chat_keys from anon, authenticated;
grant select, insert on public.chat_keys to service_role;
