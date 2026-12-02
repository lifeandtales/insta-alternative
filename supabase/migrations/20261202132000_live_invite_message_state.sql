begin;
create or replace function app_private.sync_live_cohost_invite_status()
returns trigger language plpgsql security definer set search_path='' as $$
begin
 if new.status is distinct from old.status then
   update public.messages set metadata=jsonb_set(metadata,'{live_invite_status}',to_jsonb(new.status),true)
   where metadata->>'live_invite_id'=new.id::text;
   update public.app_notifications set read_at=coalesce(read_at,now())
   where recipient_id=new.invitee_id and kind='live_cohost_invite' and payload->>'invite_id'=new.id::text;
 end if;
 return new;
end; $$;
drop trigger if exists sync_live_cohost_invite_status on public.live_broadcast_invites;
create trigger sync_live_cohost_invite_status after update of status on public.live_broadcast_invites
for each row execute function app_private.sync_live_cohost_invite_status();
revoke all on function app_private.sync_live_cohost_invite_status() from public,anon,authenticated;
commit;
