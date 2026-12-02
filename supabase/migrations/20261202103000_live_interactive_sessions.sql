begin;

create table if not exists public.live_broadcast_invites (
  id uuid primary key default gen_random_uuid(),
  broadcast_id uuid not null references public.live_broadcasts(id) on delete cascade,
  host_id uuid not null references public.profiles(id) on delete cascade,
  invitee_id uuid not null references public.profiles(id) on delete cascade,
  status text not null default 'pending' check (status in ('pending','accepted','denied','left','revoked','expired')),
  created_at timestamptz not null default now(), expires_at timestamptz not null default now()+interval '10 minutes',
  responded_at timestamptz, accepted_at timestamptz,
  check (host_id <> invitee_id)
);
create index if not exists live_invites_inbox on public.live_broadcast_invites(invitee_id,created_at desc);
create unique index if not exists one_live_cohost on public.live_broadcast_invites(broadcast_id) where status='accepted';
create unique index if not exists one_pending_live_invite on public.live_broadcast_invites(broadcast_id,invitee_id) where status='pending';

create table if not exists public.live_broadcast_comments (
  id uuid primary key default gen_random_uuid(), broadcast_id uuid not null references public.live_broadcasts(id) on delete cascade,
  author_id uuid not null references public.profiles(id) on delete cascade, author_username text not null,
  body text not null check (char_length(body) between 1 and 500),
  created_at timestamptz not null default now()
);
create index if not exists live_comments_recent on public.live_broadcast_comments(broadcast_id,created_at desc);

create table if not exists public.live_broadcast_likes (
  id uuid primary key default gen_random_uuid(), broadcast_id uuid not null references public.live_broadcasts(id) on delete cascade,
  created_at timestamptz not null default now()
);
create index if not exists live_likes_recent on public.live_broadcast_likes(broadcast_id,created_at desc);
create table if not exists app_private.live_like_throttle (
  broadcast_id uuid not null references public.live_broadcasts(id) on delete cascade,
  sender_id uuid not null references public.profiles(id) on delete cascade, last_sent_at timestamptz not null default now(),
  primary key(broadcast_id,sender_id)
);

alter table public.live_broadcast_invites enable row level security;
alter table public.live_broadcast_comments enable row level security;
alter table public.live_broadcast_likes enable row level security;
revoke all on public.live_broadcast_invites,public.live_broadcast_comments,public.live_broadcast_likes from anon,authenticated;
grant select on public.live_broadcast_invites,public.live_broadcast_comments,public.live_broadcast_likes to authenticated;
drop policy if exists live_invite_participant_read on public.live_broadcast_invites;
create policy live_invite_participant_read on public.live_broadcast_invites for select to authenticated
  using (host_id=auth.uid() or invitee_id=auth.uid());
drop policy if exists live_comment_watch_read on public.live_broadcast_comments;
create policy live_comment_watch_read on public.live_broadcast_comments for select to authenticated
  using (app_private.can_watch_live(broadcast_id));
drop policy if exists live_like_host_read on public.live_broadcast_likes;
create policy live_like_host_read on public.live_broadcast_likes for select to authenticated
  using (exists(select 1 from public.live_broadcasts b where b.id=broadcast_id and b.host_id=auth.uid() and b.status='live'));

create or replace function public.live_broadcast_role(target uuid)
returns text language sql stable security invoker set search_path='' as $$
 select case when b.host_id=auth.uid() then 'host'
   when exists(select 1 from public.live_broadcast_invites i where i.broadcast_id=b.id and i.invitee_id=auth.uid() and i.status='accepted') then 'cohost'
   when app_private.can_watch_live(b.id) then 'viewer' else null end
 from public.live_broadcasts b where b.id=target and b.status='live' and b.expires_at>now()
 and not app_private.account_is_blocked(b.host_id)
 and (b.host_id=auth.uid() or not (select is_private from public.profiles where id=b.host_id)
      or exists(select 1 from public.account_follows f where f.follower_id=auth.uid() and f.followed_id=b.host_id and f.status='accepted'));
$$;

create or replace function public.live_broadcast_followers(target uuid)
returns table(id uuid,username text,display_name text,avatar_path text)
language sql stable security invoker set search_path='' as $$
 select p.id,p.username,p.display_name,p.avatar_path from public.live_broadcasts b
 join public.account_follows f on f.followed_id=b.host_id and f.status='accepted'
 join public.profiles p on p.id=f.follower_id
 where b.id=target and b.host_id=auth.uid() and b.status='live'
 and not app_private.account_is_blocked(p.id) order by p.username;
$$;

create or replace function app_private.send_live_cohost_invite(target uuid, invited uuid)
returns uuid language plpgsql security definer set search_path='' as $$
declare b public.live_broadcasts%rowtype; i uuid; conversation uuid; a uuid; z uuid;
begin
 if auth.uid() is null then raise exception 'Login required' using errcode='42501'; end if;
 select * into b from public.live_broadcasts where id=target for update;
 if not found or b.host_id<>auth.uid() or b.status<>'live' or b.expires_at<=now() then raise exception 'Live unavailable' using errcode='42501'; end if;
 if invited=auth.uid() or app_private.account_is_blocked(invited) or not exists(select 1 from public.profiles where id=invited)
   or not exists(select 1 from public.account_follows where follower_id=invited and followed_id=auth.uid() and status='accepted') then
   raise exception 'Invite an accepted follower only' using errcode='42501'; end if;
 if exists(select 1 from public.live_broadcast_invites where broadcast_id=target and status='accepted') then raise exception 'A co-host is already live' using errcode='23505'; end if;
 insert into public.live_broadcast_invites(broadcast_id,host_id,invitee_id) values(target,auth.uid(),invited) returning id into i;
 a:=least(auth.uid(),invited); z:=greatest(auth.uid(),invited);
 insert into public.conversations(participant_a,participant_b) values(a,z)
 on conflict(participant_a,participant_b) do update set participant_a=excluded.participant_a returning id into conversation;
 insert into public.messages(conversation_id,sender_id,kind,body,metadata)
 values(conversation,auth.uid(),'text','Invited you to join a live as co-host',jsonb_build_object('live_invite_id',i,'broadcast_id',target,'live_invite',true));
 insert into public.app_notifications(recipient_id,kind,payload)
 values(invited,'live_cohost_invite',jsonb_build_object('invite_id',i,'broadcast_id',target,'host_id',auth.uid()));
 return i;
end; $$;

create or replace function public.invite_live_cohost(target uuid, invited uuid)
returns uuid language plpgsql security definer set search_path='' as $$ begin return app_private.send_live_cohost_invite(target,invited); end $$;

create or replace function public.respond_live_cohost_invite(target uuid, accept boolean)
returns text language plpgsql security definer set search_path='' as $$
declare i public.live_broadcast_invites%rowtype; b public.live_broadcasts%rowtype;
begin
 if auth.uid() is null then raise exception 'Login required' using errcode='42501'; end if;
 select * into i from public.live_broadcast_invites where id=target and invitee_id=auth.uid() for update;
 if not found or i.status<>'pending' then return 'unavailable'; end if;
 select * into b from public.live_broadcasts where id=i.broadcast_id for update;
 if not found or b.status<>'live' or b.expires_at<=now() or i.expires_at<=now() then
   update public.live_broadcast_invites set status='expired',responded_at=now() where id=i.id; return 'expired'; end if;
 if app_private.account_is_blocked(i.host_id) or not exists(select 1 from public.account_follows f where f.follower_id=auth.uid() and f.followed_id=i.host_id and f.status='accepted') then
   update public.live_broadcast_invites set status='revoked',responded_at=now() where id=i.id; return 'revoked'; end if;
 if accept and exists(select 1 from public.live_broadcast_invites where broadcast_id=i.broadcast_id and status='accepted') then return 'slot_taken'; end if;
 update public.live_broadcast_invites set status=case when accept then 'accepted' else 'denied' end,
   responded_at=now(),accepted_at=case when accept then now() else null end where id=i.id;
 return case when accept then 'accepted' else 'denied' end;
end; $$;

create or replace function public.leave_live_cohost(target uuid)
returns void language plpgsql security definer set search_path='' as $$
begin update public.live_broadcast_invites set status='left',responded_at=now() where broadcast_id=target and invitee_id=auth.uid() and status='accepted'; end; $$;

create or replace function public.revoke_live_cohost(target uuid)
returns uuid language plpgsql security definer set search_path='' as $$
declare invited uuid;
begin
 update public.live_broadcast_invites set status='revoked',responded_at=now() where broadcast_id=target and host_id=auth.uid() and status in ('pending','accepted') returning invitee_id into invited;
 if invited is null then raise exception 'Invite unavailable' using errcode='42501'; end if;
 return invited;
end; $$;

create or replace function public.post_live_broadcast_comment(target uuid, comment text)
returns uuid language plpgsql security definer set search_path='' as $$
declare created uuid;
begin
 if auth.uid() is null or char_length(btrim(comment)) not between 1 and 500 then raise exception 'Invalid comment' using errcode='22023'; end if;
 if public.live_broadcast_role(target) not in ('host','cohost','viewer') then raise exception 'Live access denied' using errcode='42501'; end if;
 insert into public.live_broadcast_comments(broadcast_id,author_id,author_username,body)
 select target,auth.uid(),p.username,btrim(comment) from public.profiles p where p.id=auth.uid() returning id into created;
 delete from public.live_broadcast_comments where broadcast_id=target and created_at<now()-interval '24 hours';
 return created;
end; $$;

create or replace function public.send_live_broadcast_like(target uuid)
returns uuid language plpgsql security definer set search_path='' as $$
declare event_id uuid;
begin
 if auth.uid() is null or public.live_broadcast_role(target) not in ('host','cohost','viewer') then raise exception 'Live access denied' using errcode='42501'; end if;
 insert into app_private.live_like_throttle(broadcast_id,sender_id,last_sent_at) values(target,auth.uid(),now())
 on conflict(broadcast_id,sender_id) do update set last_sent_at=excluded.last_sent_at
 where app_private.live_like_throttle.last_sent_at<now()-interval '250 milliseconds';
 if not found then raise exception 'Please wait before sending another like' using errcode='42900'; end if;
 insert into public.live_broadcast_likes(broadcast_id) values(target) returning id into event_id;
 delete from public.live_broadcast_likes where broadcast_id=target and created_at<now()-interval '1 hour';
 return event_id;
end; $$;

revoke all on function public.live_broadcast_role(uuid),public.live_broadcast_followers(uuid),public.invite_live_cohost(uuid,uuid),public.respond_live_cohost_invite(uuid,boolean),public.leave_live_cohost(uuid),public.revoke_live_cohost(uuid),public.post_live_broadcast_comment(uuid,text),public.send_live_broadcast_like(uuid) from public,anon;
revoke all on function app_private.send_live_cohost_invite(uuid,uuid) from public,anon;
grant execute on function public.live_broadcast_role(uuid),public.live_broadcast_followers(uuid),public.invite_live_cohost(uuid,uuid),public.respond_live_cohost_invite(uuid,boolean),public.leave_live_cohost(uuid),public.revoke_live_cohost(uuid),public.post_live_broadcast_comment(uuid,text),public.send_live_broadcast_like(uuid) to authenticated;

do $$ begin
 if not exists(select 1 from pg_publication_tables where pubname='supabase_realtime' and schemaname='public' and tablename='live_broadcast_invites') then alter publication supabase_realtime add table public.live_broadcast_invites; end if;
 if not exists(select 1 from pg_publication_tables where pubname='supabase_realtime' and schemaname='public' and tablename='live_broadcast_comments') then alter publication supabase_realtime add table public.live_broadcast_comments; end if;
 if not exists(select 1 from pg_publication_tables where pubname='supabase_realtime' and schemaname='public' and tablename='live_broadcast_likes') then alter publication supabase_realtime add table public.live_broadcast_likes; end if;
end $$;
commit;
