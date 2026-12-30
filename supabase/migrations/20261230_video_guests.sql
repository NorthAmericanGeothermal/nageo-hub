alter table public.video_rooms add column if not exists invite text unique;
create table if not exists public.video_guests (
  id uuid primary key default gen_random_uuid(),
  room_id uuid not null references public.video_rooms(id) on delete cascade,
  name text not null,
  status text not null default 'waiting' check (status in ('waiting','admitted','joined','denied','removed')),
  share text not null default 'none' check (share in ('none','asked','allowed')),
  created_at timestamptz not null default now(),
  seen_at timestamptz not null default now()
);
alter table public.video_guests enable row level security;
grant select, insert, update, delete on public.video_guests to service_role;
