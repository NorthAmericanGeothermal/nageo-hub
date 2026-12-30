create table if not exists public.video_rooms (
  id uuid primary key default gen_random_uuid(),
  name text not null unique check (char_length(name) between 1 and 40),
  daily_name text not null unique,
  pw_salt text,
  pw_hash text,
  closed boolean not null default false,
  created_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now()
);
create table if not exists public.video_pw_fails (
  user_id uuid not null references auth.users(id) on delete cascade,
  room_id uuid not null references public.video_rooms(id) on delete cascade,
  fails int not null default 0,
  last_fail timestamptz not null default now(),
  primary key (user_id, room_id)
);
-- A room unlocked by one sign-in (one computer or phone) stays unlocked for that sign-in only.
create table if not exists public.video_unlocks (
  session_id uuid not null,
  room_id uuid not null references public.video_rooms(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  primary key (session_id, room_id)
);
-- One row per entry into a room, so a kick can also cancel the pass that was used.
create table if not exists public.video_tickets (
  ticket uuid primary key,
  room_id uuid not null references public.video_rooms(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  created_at timestamptz not null default now()
);
-- RLS on with no policies: only the server function can read or write these.
alter table public.video_rooms enable row level security;
alter table public.video_pw_fails enable row level security;
alter table public.video_unlocks enable row level security;
alter table public.video_tickets enable row level security;
-- Only the server function uses these tables.
grant select, insert, update, delete on public.video_rooms, public.video_pw_fails, public.video_unlocks, public.video_tickets to service_role;
