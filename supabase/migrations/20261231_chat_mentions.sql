-- @tags. The server works out who was tagged, and only people who can see the chat count.
alter table public.chat_messages add column if not exists mentions uuid[] not null default '{}';

create or replace function private.chat_set_mentions() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  with aud as (
    select p.user_id, btrim(p.full_name) as full_name, split_part(btrim(p.full_name), ' ', 1) as first_name
    from public.staff_profiles p
    where p.active and case when new.room_id is not null then private.in_room(new.room_id, p.user_id)
                            when new.recipient is not null then p.user_id = new.recipient else true end
  )
  select coalesce(array_agg(a.user_id), '{}') into new.mentions from aud a
  where a.user_id <> new.sender and exists (
    -- A first name alone counts only when one person in the chat has it.
    select 1 from unnest(array[a.full_name,
      case when (select count(*) from aud b where lower(b.first_name) = lower(a.first_name)) = 1 then a.first_name end]) as t(n)
    where t.n <> '' and new.body ~* ('(^|[^[:alnum:]])@' || regexp_replace(t.n, '([^[:alnum:] ])', '\\\1', 'g') || '($|[^[:alnum:]])'));
  return new;
end $$;
drop trigger if exists chat_set_mentions on public.chat_messages;
create trigger chat_set_mentions before insert on public.chat_messages for each row execute function private.chat_set_mentions();

-- Who is in a room, for the @ list. Only for people who can see that room.
create or replace function public.chat_room_people(p_room uuid) returns table (user_id uuid)
language sql stable security definer set search_path = '' as $$
  select p.user_id from public.staff_profiles p where private.can_see_room(p_room) and private.in_room(p_room, p.user_id)
$$;
revoke all on function public.chat_room_people(uuid) from public, anon;
grant execute on function public.chat_room_people(uuid) to authenticated;

-- Unread counts now also say how many were direct messages or tags.
drop function if exists public.chat_unread();
create function public.chat_unread() returns table (thread text, n bigint, hits bigint)
language sql stable security definer set search_path = '' as $$
  select t.thread, count(*), count(*) filter (where t.hit) from (
    select m.id, case when m.room_id is not null then 'r:' || m.room_id::text
                      when m.recipient is null then 'all' else m.sender::text end as thread,
           coalesce(m.recipient = auth.uid(), false) or auth.uid() = any(m.mentions) as hit
    from public.chat_messages m
    where m.sender <> auth.uid() and case when m.room_id is not null then private.can_see_room(m.room_id)
          else m.recipient is null or m.recipient = auth.uid() end
  ) t
  left join public.chat_reads r on r.user_id = auth.uid() and r.thread = t.thread
  where private.is_active_staff() and t.id > coalesce(r.last_id, 0)
  group by t.thread
$$;
revoke all on function public.chat_unread() from public, anon;
grant execute on function public.chat_unread() to authenticated;
