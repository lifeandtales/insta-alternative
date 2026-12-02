begin;

create table if not exists app_private.live_comment_throttle (
  broadcast_id uuid not null references public.live_broadcasts(id) on delete cascade,
  sender_id uuid not null references public.profiles(id) on delete cascade,
  last_sent_at timestamptz not null default now(), primary key(broadcast_id,sender_id)
);


create or replace function public.live_broadcast_role(target uuid)
returns text language sql stable security invoker set search_path='' as $$
 select case when b.host_id=auth.uid() then 'host'
   when exists(select 1 from public.live_broadcast_invites i where i.broadcast_id=b.id and i.invitee_id=auth.uid() and i.status='accepted') then 'cohost'
   when app_private.can_watch_live(b.id) then 'viewer' else null end
 from public.live_broadcasts b where b.id=target and b.status='live' and b.expires_at>now()
 and not app_private.account_is_blocked(b.host_id)
 and (b.host_id=auth.uid() or not coalesce((select is_private from public.profiles where id=b.host_id),true)
      or exists(select 1 from public.account_follows f where f.follower_id=auth.uid() and f.followed_id=b.host_id and f.status='accepted'));
$$;

create or replace function public.post_live_broadcast_comment(target uuid, comment text)
returns uuid language plpgsql security definer set search_path='' as $$
declare created uuid;
begin
 if auth.uid() is null or char_length(btrim(comment)) not between 1 and 500 then raise exception 'Invalid comment' using errcode='22023'; end if;
 if public.live_broadcast_role(target) not in ('host','cohost','viewer') then raise exception 'Live access denied' using errcode='42501'; end if;
 insert into app_private.live_comment_throttle(broadcast_id,sender_id,last_sent_at) values(target,auth.uid(),now())
 on conflict(broadcast_id,sender_id) do update set last_sent_at=excluded.last_sent_at
 where app_private.live_comment_throttle.last_sent_at<now()-interval '900 milliseconds';
 if not found then raise exception 'Please wait before sending another comment' using errcode='42900'; end if;
 insert into public.live_broadcast_comments(broadcast_id,author_id,author_username,body)
 select target,auth.uid(),p.username,btrim(comment) from public.profiles p where p.id=auth.uid() returning id into created;
 delete from public.live_broadcast_comments where broadcast_id=target and created_at<now()-interval '24 hours';
 return created;
end; $$;

create or replace function public.revoke_live_cohost(target uuid)
returns uuid language plpgsql security definer set search_path='' as $$
declare invited uuid; invite_id uuid;
begin
 select id into invite_id from public.live_broadcast_invites where broadcast_id=target and host_id=auth.uid() and status in ('pending','accepted') order by (status='accepted') desc,created_at desc limit 1;
 if invite_id is null then raise exception 'Invite unavailable' using errcode='42501'; end if;
 update public.live_broadcast_invites set status='revoked',responded_at=now() where id=invite_id returning invitee_id into invited;
 return invited;
end; $$;

create or replace function public.end_live_broadcast(target uuid)
returns void language plpgsql security definer set search_path='' as $$
begin
 update public.live_broadcasts set status='ended',ended_at=coalesce(ended_at,now()),expires_at=now()
 where id=target and host_id=auth.uid();
 if not found then raise exception 'Broadcast unavailable' using errcode='42501'; end if;
 update public.live_broadcast_invites set status='revoked',responded_at=now()
 where broadcast_id=target and status in ('pending','accepted');
end; $$;

revoke all on function public.live_broadcast_role(uuid),public.post_live_broadcast_comment(uuid,text),public.revoke_live_cohost(uuid),public.end_live_broadcast(uuid) from public,anon;
grant execute on function public.live_broadcast_role(uuid),public.post_live_broadcast_comment(uuid,text),public.revoke_live_cohost(uuid),public.end_live_broadcast(uuid) to authenticated;
commit;
