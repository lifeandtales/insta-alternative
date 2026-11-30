begin;

create or replace function public.explore_image_posts_page(
  before_time timestamptz default null, before_owner uuid default null, before_id bigint default null
)
returns setof jsonb language sql stable security invoker set search_path = '' as $$
  select jsonb_build_object(
    'owner_id', post.owner_id, 'client_id', post.client_id, 'caption', post.caption,
    'location', post.location, 'tags', post.tags, 'items', post.items,
    'cover_index', post.cover_index, 'is_public', post.is_public, 'created_at', post.created_at,
    'author', jsonb_build_object('username', p.username, 'display_name', p.display_name,
      'avatar_path', p.avatar_path, 'is_private', p.is_private),
    'cloud_comments', jsonb_build_array(jsonb_build_object('count', (
      select count(*) from public.image_post_comments c
      where (c.post_owner_id, c.post_client_id) = (post.owner_id, post.client_id)
    ))),
    'cloud_likes', jsonb_build_array(jsonb_build_object('count', (
      select count(*) from public.image_post_likes l
      where (l.post_owner_id, l.post_client_id) = (post.owner_id, post.client_id)
    ))),
    'viewer_like', coalesce((
      select jsonb_agg(jsonb_build_object('user_id', l.user_id)) from public.image_post_likes l
      where (l.post_owner_id, l.post_client_id, l.user_id) = (post.owner_id, post.client_id, auth.uid())
    ), '[]'::jsonb)
  )
  from public.image_posts post
  join public.profiles p on p.id = post.owner_id
  where post.is_public and not p.is_private and app_private.can_discover_account(post.owner_id)
    and ((select public.my_age_verification() ->> 'status') <> 'legacy'
      or post.owner_id = (select auth.uid()) or exists (
        select 1 from public.account_follows f where f.follower_id = (select auth.uid())
          and f.followed_id = post.owner_id and f.status = 'accepted'
      ))
    and (before_time is null or (post.created_at, post.owner_id, post.client_id)
      < (before_time, before_owner, before_id))
  order by post.created_at desc, post.owner_id desc, post.client_id desc
  limit 21;
$$;

revoke all on function public.explore_image_posts_page(timestamptz, uuid, bigint) from public, anon, authenticated;
grant execute on function public.explore_image_posts_page(timestamptz, uuid, bigint) to authenticated;

commit;
