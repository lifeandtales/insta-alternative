begin;

-- Topic Stories use the existing verified room and attachment policies.
-- Leave historical rows intact and disallow new Stories in the common feed.
create policy community_topic_story_only on public.community_entries
  as restrictive for insert to authenticated
  with check(kind <> 'story' or community_slug <> 'community');

-- Expose only the approval badge, never a verified age or the proof.
create function public.profile_verification_badge(target uuid)
returns boolean language sql stable security definer set search_path='' as $$
  select auth.uid() is not null
    and not app_private.account_is_blocked(target)
    and exists (
      select 1 from app_private.age_verification v
      join public.profiles p on p.id=v.user_id
      where v.user_id=target and v.status='approved'
    );
$$;
revoke all on function public.profile_verification_badge(uuid) from public,anon,authenticated;
grant execute on function public.profile_verification_badge(uuid) to authenticated;

commit;
