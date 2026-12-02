begin;

-- Keep existing WebRTC calls readable by older app versions while new calls use Agora.
alter table public.direct_calls add column if not exists transport text not null default 'webrtc';
alter table public.group_call_rooms add column if not exists transport text not null default 'webrtc';
alter table public.direct_calls drop constraint if exists direct_calls_transport_check;
alter table public.group_call_rooms drop constraint if exists group_call_rooms_transport_check;
alter table public.direct_calls add constraint direct_calls_transport_check check (transport in ('webrtc', 'agora'));
alter table public.group_call_rooms add constraint group_call_rooms_transport_check check (transport in ('webrtc', 'agora'));

create or replace function public.start_agora_direct_call(target uuid, call_kind text)
returns uuid language plpgsql security definer set search_path = '' as $$
declare
  caller uuid := auth.uid();
  peer uuid;
  call_id uuid;
begin
  if caller is null or call_kind is null or call_kind not in ('voice', 'video') or not public.connected_chat_can_send(target) then
    raise exception 'Calling is unavailable' using errcode = '42501';
  end if;
  select case when c.participant_a = caller then c.participant_b else c.participant_a end into peer
    from public.conversations c where c.id = target and caller in (participant_a, participant_b) for update;
  if peer is null or app_private.account_is_blocked(peer) then
    raise exception 'Calling is unavailable' using errcode = '42501';
  end if;
  update public.direct_calls set status = 'missed', offer = null, answer = null
    where conversation_id = target and status in ('ringing', 'accepted') and expires_at <= now();
  insert into public.direct_calls(conversation_id, caller_id, recipient_id, kind, transport)
    values (target, caller, peer, call_kind, 'agora') returning id into call_id;
  return call_id;
end;
$$;

create or replace function public.respond_agora_direct_call(target uuid, action text)
returns boolean language plpgsql security definer set search_path = '' as $$
declare viewer uuid := auth.uid();
begin
  if viewer is null then return false; end if;
  if action = 'accept' then
    update public.direct_calls set status = 'accepted', expires_at = now() + interval '4 hours'
      where id = target and recipient_id = viewer and transport = 'agora'
        and status = 'ringing' and expires_at > now()
        and not app_private.account_is_blocked(caller_id)
        and public.connected_chat_can_send(conversation_id);
  elsif action = 'decline' then
    update public.direct_calls set status = 'declined'
      where id = target and recipient_id = viewer and transport = 'agora' and status = 'ringing';
  elsif action = 'end' then
    update public.direct_calls set status = 'ended'
      where id = target and viewer in (caller_id, recipient_id) and transport = 'agora'
        and status in ('ringing', 'accepted');
  else
    return false;
  end if;
  return found;
end;
$$;

create or replace function public.start_agora_group_call(target uuid, call_kind text)
returns uuid language plpgsql security definer set search_path = '' as $$
declare room uuid;
begin
  room := public.start_group_call(target, call_kind);
  update public.group_call_rooms set transport = 'agora' where id = room and caller_id = auth.uid();
  return room;
end;
$$;

create or replace function public.incoming_agora_group_call()
returns uuid language sql stable security definer set search_path = '' as $$
  select r.id from public.group_call_attendees a join public.group_call_rooms r on r.id = a.room_id
  join public.group_members m on m.conversation_id = r.conversation_id and m.user_id = a.user_id
  join public.group_members caller on caller.conversation_id = r.conversation_id and caller.user_id = r.caller_id
  left join public.conversation_preferences p on p.conversation_id = r.conversation_id and p.user_id = a.user_id
  where a.user_id = auth.uid() and a.status = 'ringing' and r.ring_until > now()
    and r.ended_at is null and r.transport = 'agora'
    and not app_private.account_is_blocked(r.caller_id) and not coalesce(p.calls_muted, false)
  order by r.ring_until, r.id limit 1;
$$;

-- Older installations still poll this function and should only see their WebRTC rooms.
create or replace function public.incoming_group_call()
returns uuid language sql stable security definer set search_path = '' as $$
  select r.id from public.group_call_attendees a join public.group_call_rooms r on r.id = a.room_id
  join public.group_members m on m.conversation_id = r.conversation_id and m.user_id = a.user_id
  join public.group_members caller on caller.conversation_id = r.conversation_id and caller.user_id = r.caller_id
  left join public.conversation_preferences p on p.conversation_id = r.conversation_id and p.user_id = a.user_id
  where a.user_id = auth.uid() and a.status = 'ringing' and r.ring_until > now()
    and r.ended_at is null and r.transport = 'webrtc'
    and not app_private.account_is_blocked(r.caller_id) and not coalesce(p.calls_muted, false)
  order by r.ring_until, r.id limit 1;
$$;

create or replace function public.agora_group_call_allowed(target uuid)
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (
    select 1 from public.group_call_rooms r
    join public.group_call_attendees a on a.room_id = r.id and a.user_id = auth.uid() and a.status = 'joined'
    join public.group_members m on m.conversation_id = r.conversation_id and m.user_id = auth.uid()
    join public.group_members caller on caller.conversation_id = r.conversation_id and caller.user_id = r.caller_id
    where r.id = target and r.transport = 'agora' and r.ended_at is null and r.expires_at > now()
      and (r.caller_id = auth.uid() or not app_private.account_is_blocked(r.caller_id))
  );
$$;

revoke all on function public.start_agora_direct_call(uuid,text), public.respond_agora_direct_call(uuid,text),
  public.start_agora_group_call(uuid,text), public.incoming_agora_group_call(),
  public.agora_group_call_allowed(uuid) from public, anon, authenticated;
grant execute on function public.start_agora_direct_call(uuid,text), public.respond_agora_direct_call(uuid,text),
  public.start_agora_group_call(uuid,text), public.incoming_agora_group_call(),
  public.agora_group_call_allowed(uuid) to authenticated;

commit;
