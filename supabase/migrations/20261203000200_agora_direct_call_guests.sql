begin;
create table if not exists app_private.agora_call_guests (
  call_id uuid primary key references public.direct_calls(id) on delete cascade,
  guest uuid not null references public.profiles(id) on delete cascade,
  invited_by uuid not null references public.profiles(id) on delete cascade,
  expires_at timestamptz not null,
  joined boolean not null default false
);
alter table app_private.agora_call_guests enable row level security;

create or replace function public.invite_agora_call_guest(target uuid, contact_chat uuid)
returns boolean language plpgsql security definer set search_path='' as $$
declare
  me uuid := auth.uid();
  person uuid;
  room public.direct_calls%rowtype;
begin
  select * into room from public.direct_calls where id=target and transport='agora'
    and status='accepted' and expires_at>now() and me in (caller_id,recipient_id) for update;
  if not found or not public.connected_chat_can_send(contact_chat) or not public.connected_chat_can_send(room.conversation_id) then return false; end if;
  select case when participant_a=me then participant_b else participant_a end into person
    from public.conversations where id=contact_chat and group_name is null and me in (participant_a,participant_b);
  if person is null or person in (room.caller_id,room.recipient_id) or exists (
    select 1 from public.account_blocks b where (b.blocker_id=person and b.blocked_id in (room.caller_id,room.recipient_id))
      or (b.blocked_id=person and b.blocker_id in (room.caller_id,room.recipient_id))
  ) then return false; end if;
  insert into app_private.agora_call_guests values(target,person,me,now()+interval '45 seconds',false)
    on conflict (call_id) do update set guest=excluded.guest,invited_by=excluded.invited_by,expires_at=excluded.expires_at
    where not agora_call_guests.joined and agora_call_guests.expires_at<=now();
  return found;
end $$;

create or replace function public.agora_call_guest_status(target uuid default null)
returns jsonb language sql stable security definer set search_path='' as $$
  select jsonb_build_object('id',c.id,'kind',c.kind,'expires_at',case when g.joined then c.expires_at else g.expires_at end,
    'name',coalesce(p.display_name,p.username),'joined',g.joined)
  from app_private.agora_call_guests g join public.direct_calls c on c.id=g.call_id
  join public.profiles p on p.id=g.invited_by
  where g.guest=auth.uid() and c.transport='agora' and c.status='accepted' and c.expires_at>now()
    and not app_private.account_is_blocked(c.caller_id) and not app_private.account_is_blocked(c.recipient_id)
    and ((target is null and not g.joined and g.expires_at>now()) or c.id=target)
  order by g.expires_at limit 1
$$;

create or replace function public.respond_agora_call_guest(target uuid, action text)
returns boolean language plpgsql security definer set search_path='' as $$
begin
  if action='accept' then
    if public.agora_call_guest_status(target) is null then return false; end if;
    update app_private.agora_call_guests set joined=true
      where call_id=target and guest=auth.uid() and not joined and expires_at>now();
  elsif action in ('decline','end') then
    delete from app_private.agora_call_guests where call_id=target and guest=auth.uid();
  else return false;
  end if;
  return found;
end $$;

revoke all on function public.invite_agora_call_guest(uuid,uuid),public.agora_call_guest_status(uuid),public.respond_agora_call_guest(uuid,text) from public,anon;
grant execute on function public.invite_agora_call_guest(uuid,uuid),public.agora_call_guest_status(uuid),public.respond_agora_call_guest(uuid,text) to authenticated;
commit;
