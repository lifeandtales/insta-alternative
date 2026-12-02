begin;
create or replace function public.send_live_broadcast_like(target uuid)
returns uuid language plpgsql security definer set search_path='' as $$
declare event_id uuid;
begin
 if auth.uid() is null or coalesce(public.live_broadcast_role(target),'denied') not in ('host','cohost','viewer') then raise exception 'Live access denied' using errcode='42501'; end if;
 insert into app_private.live_like_throttle(broadcast_id,sender_id,last_sent_at) values(target,auth.uid(),now())
 on conflict(broadcast_id,sender_id) do update set last_sent_at=excluded.last_sent_at
 where app_private.live_like_throttle.last_sent_at<now()-interval '50 milliseconds';
 if not found then raise exception 'Please wait before sending another like' using errcode='42900'; end if;
 insert into public.live_broadcast_likes(broadcast_id) values(target) returning id into event_id;
 delete from public.live_broadcast_likes where broadcast_id=target and created_at<now()-interval '1 hour';
 return event_id;
end; $$;
revoke all on function public.send_live_broadcast_like(uuid) from public,anon;
grant execute on function public.send_live_broadcast_like(uuid) to authenticated;
revoke all on function app_private.sync_live_cohost_invite_status() from public,anon,authenticated;
create or replace function public.post_live_broadcast_comment(target uuid, comment text)
returns uuid language plpgsql security definer set search_path='' as $$
declare created uuid;
begin
 if auth.uid() is null or char_length(btrim(comment)) not between 1 and 500 then raise exception 'Invalid comment' using errcode='22023'; end if;
 if coalesce(public.live_broadcast_role(target),'denied') not in ('host','cohost','viewer') then raise exception 'Live access denied' using errcode='42501'; end if;
 insert into app_private.live_comment_throttle(broadcast_id,sender_id,last_sent_at) values(target,auth.uid(),now())
 on conflict(broadcast_id,sender_id) do update set last_sent_at=excluded.last_sent_at
 where app_private.live_comment_throttle.last_sent_at<now()-interval '900 milliseconds';
 if not found then raise exception 'Please wait before sending another comment' using errcode='42900'; end if;
 insert into public.live_broadcast_comments(broadcast_id,author_id,author_username,body)
 select target,auth.uid(),p.username,btrim(comment) from public.profiles p where p.id=auth.uid() returning id into created;
 delete from public.live_broadcast_comments where broadcast_id=target and created_at<now()-interval '24 hours';
 return created;
end; $$;


commit;
