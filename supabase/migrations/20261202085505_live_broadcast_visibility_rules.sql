begin;

-- A signed-in user may watch an active public-profile broadcast. Private
-- profiles still require an accepted follow, and blocks deny access both ways.
create or replace function app_private.can_watch_live(target uuid)
returns boolean
language sql stable security definer set search_path=''
as $$
  select auth.uid() is not null and exists (
    select 1
    from public.live_broadcasts b
    join public.profiles host on host.id=b.host_id
    where b.id=target
      and b.status='live'
      and b.expires_at>now()
      and not app_private.account_is_blocked(b.host_id)
      and (
        b.host_id=auth.uid()
        or not host.is_private
        or exists (
          select 1 from public.account_follows f
          where f.follower_id=auth.uid()
            and f.followed_id=b.host_id
            and f.status='accepted'
        )
      )
  );
$$;
revoke all on function app_private.can_watch_live(uuid) from public,anon;
grant execute on function app_private.can_watch_live(uuid) to authenticated;

-- Keep the Home stories row limited to the host and accepted followers.
-- Public non-followers discover a live from the host's profile instead.
create or replace function public.followed_live_broadcasts()
returns table(
  id uuid,host_id uuid,username text,display_name text,avatar_path text,
  started_at timestamptz,expires_at timestamptz
)
language sql stable security invoker set search_path=''
as $$
  select b.id,b.host_id,p.username,p.display_name,p.avatar_path,b.started_at,b.expires_at
  from public.live_broadcasts b
  join public.profiles p on p.id=b.host_id
  where auth.uid() is not null
    and b.status='live'
    and b.expires_at>now()
    and app_private.can_watch_live(b.id)
    and (
      b.host_id=auth.uid()
      or exists (
        select 1 from public.account_follows f
        where f.follower_id=auth.uid()
          and f.followed_id=b.host_id
          and f.status='accepted'
      )
    )
  order by b.started_at desc,b.id
  limit 100;
$$;
revoke all on function public.followed_live_broadcasts() from public,anon;
grant execute on function public.followed_live_broadcasts() to authenticated;

-- The table read policy is also the gate used by the Edge Function when it
-- loads a requested session before issuing a LiveKit token.
drop policy if exists live_broadcast_read on public.live_broadcasts;
create policy live_broadcast_read on public.live_broadcasts
for select to authenticated
using (host_id=auth.uid() or app_private.can_watch_live(id));
revoke all on public.live_broadcasts from anon,authenticated;
grant select on public.live_broadcasts to authenticated;

commit;
