begin;

-- Keep the existing age rooms, account blocking and moderation boundaries.
-- A legacy or unreviewed account is not a verified Community member.
create or replace function app_private.current_community_scope()
returns text language sql stable security definer set search_path='' as $$
  select app_private.age_account_scope(auth.uid())
  where exists(select 1 from app_private.age_verification v
    where v.user_id=auth.uid() and v.status='approved' and v.verified_range in ('13_17','adult'));
$$;

insert into public.curated_communities(slug,name,icon,description,position)
values('community','Community','community','A shared space for ideas and conversations.',0);

alter table public.community_entries alter column object_path drop not null;
alter table public.community_entries alter column mime_type drop not null;
alter table public.community_entries add column media_namespace text not null default 'community-media'
  check(media_namespace in ('community-media','post-images'));
alter table public.community_entries add constraint community_post_has_content check (
  (object_path is null) = (mime_type is null)
  and (length(btrim(caption))>0 or object_path is not null)
  and (kind='post' or object_path is not null));
alter table public.community_comments add column parent_id uuid;
alter table public.community_comments add constraint community_comment_entry_id unique(entry_id,id);
alter table public.community_comments add constraint community_comment_parent
  foreign key(entry_id,parent_id) references public.community_comments(entry_id,id) on delete set null (parent_id);
create index community_comment_pages on public.community_comments(entry_id,parent_id,created_at desc,id desc);

create or replace function app_private.can_view_community_entry(target uuid)
returns boolean language sql stable security definer set search_path='' as $$
  select exists(select 1 from public.community_entries e where e.id=target
    and e.age_scope=(select app_private.current_community_scope())
    and (e.expires_at is null or e.expires_at>now())
    and not app_private.account_is_blocked(e.author_id)
    and app_private.moderation_allows('community_post',e.id::text,e.author_id));
$$;

create function app_private.community_comment_visible(target uuid)
returns boolean language sql stable security definer set search_path='' as $$
  with recursive chain as (
    select c.id,c.parent_id,c.entry_id,c.author_id,0 as depth from public.community_comments c where c.id=target
    union all
    select c.id,c.parent_id,c.entry_id,c.author_id,p.depth+1
      from public.community_comments c join chain p on c.id=p.parent_id where p.depth<12
  )
  select exists(select 1 from chain where parent_id is null)
    and not exists(select 1 from chain c where not app_private.can_view_community_entry(c.entry_id)
      or app_private.account_is_blocked(c.author_id)
      or not app_private.moderation_allows('community_comment',c.id::text,c.author_id));
$$;
revoke all on function app_private.community_comment_visible(uuid) from public,anon;
grant execute on function app_private.community_comment_visible(uuid) to authenticated;

create function app_private.stamp_community_comment()
returns trigger language plpgsql security definer set search_path='' as $$
declare parent_depth integer;
begin
  if new.parent_id is not null then
    if not app_private.community_comment_visible(new.parent_id) then
      raise exception 'This comment is unavailable' using errcode='42501';
    end if;
    with recursive chain as (
      select c.id,c.parent_id,1 as depth from public.community_comments c
        where c.id=new.parent_id and c.entry_id=new.entry_id
      union all select c.id,c.parent_id,p.depth+1 from public.community_comments c
        join chain p on c.id=p.parent_id where p.depth<12
    ) select max(depth) into parent_depth from chain;
    if parent_depth is null or parent_depth>=12 then
      raise exception 'Reply thread is unavailable or too deep' using errcode='22023';
    end if;
  end if;
  new.created_at:=now();
  return new;
end;
$$;
revoke all on function app_private.stamp_community_comment() from public,anon,authenticated;
create trigger stamp_community_comment before insert on public.community_comments
for each row execute function app_private.stamp_community_comment();
create policy community_comment_thread_visibility on public.community_comments as restrictive
for select to authenticated using(app_private.community_comment_visible(id));

-- Everyone verified can post in the common room; topics still require following.
drop policy community_entries_insert on public.community_entries;
create policy community_entries_insert on public.community_entries for insert to authenticated with check(
  author_id=auth.uid() and (select app_private.current_community_scope()) is not null
  and created_at between now()-interval '1 minute' and now()+interval '1 minute'
  and (community_slug='community' or exists(select 1 from public.community_subscriptions m
    where m.community_slug=community_entries.community_slug and m.user_id=auth.uid())));
create policy community_post_moderated_write on public.community_entries as restrictive for insert to authenticated
  with check(app_private.moderation_allows('community_post',id::text,author_id));
create policy community_comment_moderated_write on public.community_comments as restrictive for insert to authenticated
  with check(app_private.moderation_allows('community_comment',id::text,author_id));

create function app_private.validate_community_attachment()
returns trigger language plpgsql security definer set search_path='' as $$
begin
  if new.object_path is not null and new.media_namespace='post-images' and not exists(
    select 1 from public.s3_media_objects m where m.namespace='post-images' and m.path=new.object_path
      and m.owner_id=new.author_id and m.mime_type=new.mime_type and not m.delete_requested) then
    raise exception 'Upload the attachment before publishing' using errcode='22023';
  end if;
  return new;
end;
$$;
revoke all on function app_private.validate_community_attachment() from public,anon,authenticated;
create trigger validate_community_attachment before insert on public.community_entries
for each row execute function app_private.validate_community_attachment();

create function public.community_comment_page(target uuid, parent uuid default null,
  before_time timestamptz default null, before_id uuid default null, page_size integer default 20)
returns setof jsonb language sql stable security invoker set search_path='' as $$
  select jsonb_build_object('id',c.id,'entry_id',c.entry_id,'parent_id',c.parent_id,
    'author_id',c.author_id,'username',p.username,'display_name',p.display_name,'avatar_path',p.avatar_path,
    'body',c.body,'created_at',c.created_at,'replies',(select count(*) from public.community_comments r where r.parent_id=c.id))
  from public.community_comments c join public.profiles p on p.id=c.author_id
  where c.entry_id=target and c.parent_id is not distinct from parent
    and app_private.can_view_community_entry(target)
    and (before_time is null or (c.created_at,c.id)<(before_time,before_id))
  order by c.created_at desc,c.id desc limit greatest(1,least(coalesce(page_size,20),20));
$$;

create function public.community_posts_page(target text default 'community',
  before_time timestamptz default null,before_id uuid default null,target_id uuid default null)
returns setof jsonb language sql stable security invoker set search_path='' as $$
  select jsonb_build_object('id',e.id,'author_id',e.author_id,'display_name',p.display_name,'username',p.username,
    'avatar_path',p.avatar_path,'community_slug',e.community_slug,'community_name',k.name,
    'kind',e.kind,'caption',e.caption,'object_path',e.object_path,'media_namespace',e.media_namespace,
    'mime_type',e.mime_type,'created_at',e.created_at,'expires_at',e.expires_at,
    'likes',(select count(*) from public.community_likes l where l.entry_id=e.id),
    'comments',(select count(*) from public.community_comments c where c.entry_id=e.id),
    'root_comments',(select count(*) from public.community_comments c where c.entry_id=e.id and c.parent_id is null),
    'liked',exists(select 1 from public.community_likes l where l.entry_id=e.id and l.user_id=auth.uid()),
    'comment_preview',coalesce((select jsonb_agg(q.item) from public.community_comment_page(e.id,null,null,null,5) q(item)),'[]'::jsonb))
  from public.community_entries e join public.profiles p on p.id=e.author_id
  join public.curated_communities k on k.slug=e.community_slug
  where e.kind='post' and (case when target_id is not null then e.id=target_id else e.community_slug=target end)
    and (before_time is null or (e.created_at,e.id)<(before_time,before_id))
  order by e.created_at desc,e.id desc limit 20;
$$;
revoke all on function public.community_posts_page(text,timestamptz,uuid,uuid),
  public.community_comment_page(uuid,uuid,timestamptz,uuid,integer) from public,anon,authenticated;
grant execute on function public.community_posts_page(text,timestamptz,uuid,uuid),
  public.community_comment_page(uuid,uuid,timestamptz,uuid,integer) to authenticated;

-- Guard Storage's owner shortcut too, retaining the existing age-room policy.
create policy community_storage_verified_read on storage.objects as restrictive for select to authenticated
  using(bucket_id<>'community-media' or (select app_private.current_community_scope()) is not null
    or app_private.admin_can_read_report_asset('community-media',name));
create policy community_storage_verified_insert on storage.objects as restrictive for insert to authenticated
  with check(bucket_id<>'community-media' or (select app_private.current_community_scope()) is not null);

create or replace function app_private.community_media_in_scope(object_name text)
returns boolean language sql stable security definer set search_path='' as $$
  select app_private.admin_can_read_report_asset('community-media',object_name) or (
    (select app_private.current_community_scope()) is not null
    and not exists(select 1 from public.community_entries e where e.object_path=object_name
      and not app_private.can_view_community_entry(e.id)));
$$;
revoke all on function app_private.community_media_in_scope(text) from public,anon;
grant execute on function app_private.community_media_in_scope(text) to authenticated;
create policy community_report_assets on storage.objects for select to authenticated
  using(bucket_id='community-media' and app_private.admin_can_read_report_asset('community-media',name));

create function app_private.community_s3_in_scope(ns text, path text)
returns boolean language sql stable security definer set search_path='' as $$
  select not exists(select 1 from public.community_entries e where e.media_namespace=ns and e.object_path=path
    and not app_private.can_view_community_entry(e.id));
$$;
revoke all on function app_private.community_s3_in_scope(text,text) from public,anon;
grant execute on function app_private.community_s3_in_scope(text,text) to authenticated;

-- Moderation uses the existing report queue, history, restrictions and audit.
alter table public.content_reports drop constraint content_reports_target_kind_check;
alter table public.content_reports add constraint content_reports_target_kind_check check(target_kind in
 ('image_post','post','reel','story','profile','message','image_comment','media_comment','comment_reply','community_post','community_comment'));

create function app_private.review_community_item(kind text, ref text)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare item jsonb; parent jsonb; entry uuid;
begin
  if kind='community_comment' then
    select jsonb_build_object('kind',review_community_item.kind,'ref',ref,'owner_id',c.author_id,'caption',c.body,
      'author',p.username,'publish_at',c.created_at,'assets','[]'::jsonb),c.entry_id into item,entry
      from public.community_comments c join public.profiles p on p.id=c.author_id where c.id=ref::uuid;
    if item is not null then
      parent:=app_private.review_community_item('community_post',entry::text);
      item:=item||jsonb_build_object('parent_item',parent,'parent_kind','community_post','parent_ref',entry::text);
    end if;
  elsif kind='community_post' then
    select jsonb_build_object('kind',review_community_item.kind,'ref',ref,'owner_id',e.author_id,'caption',e.caption,
      'author',p.username,'publish_at',e.created_at,'community',k.name,'assets',case when e.object_path is null then '[]'::jsonb
        else jsonb_build_array(jsonb_build_object('namespace',e.media_namespace,'path',e.object_path,'mime',e.mime_type)) end)
    into item from public.community_entries e join public.profiles p on p.id=e.author_id
      join public.curated_communities k on k.slug=e.community_slug where e.id=ref::uuid;
  end if;
  return item;
end;
$$;
revoke all on function app_private.review_community_item(text,text) from public,anon,authenticated;
CREATE OR REPLACE FUNCTION app_private.can_read_s3_media(media_namespace text, media_path text, media_owner uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE
 SET search_path TO ''
AS $function$
  select auth.uid() is not null and app_private.community_s3_in_scope(media_namespace,media_path) and (
    (media_namespace='chat-attachments' and exists (
      select 1 from public.messages m where m.object_path=media_path and m.sender_id=media_owner
        and (m.attachment_expires_at is null or m.attachment_expires_at>now())
    )) or (media_namespace<>'chat-attachments' and (media_owner=auth.uid() or (
    not app_private.account_is_blocked(media_owner) and (
      (media_namespace='avatars' and exists (
        select 1 from public.profiles p where p.id=media_owner and p.avatar_path=media_path))
      or (media_namespace='post-images' and exists (
        select 1 from public.image_posts p where p.owner_id=media_owner
          and app_private.can_view_image_post(p.owner_id,p.is_public)
          and (p.items @> jsonb_build_array(jsonb_build_object('path',media_path))
            or p.items @> jsonb_build_array(jsonb_build_object('cover_path',media_path)))))
      or (media_namespace='post-images' and exists(
        select 1 from public.community_entries e where e.media_namespace=media_namespace and e.object_path=media_path
          and e.author_id=media_owner and app_private.can_view_community_entry(e.id)))
      or (media_namespace='app-media' and (
        exists (select 1 from public.media_assets a where a.owner_id=media_owner and a.object_path=media_path
          and app_private.can_view_content(a.content_id) and app_private.story_source_visible(a.content_id))
        or exists (select 1 from public.media_content c where c.owner_id=media_owner and c.story_audio
          and media_path=c.owner_id::text || '/' || c.id::text || '/soundtrack'
          and app_private.can_view_content(c.id) and app_private.story_source_visible(c.id))
        or app_private.can_download_highlight_asset(media_path)
      ))
    )
  ))));
$function$;

CREATE OR REPLACE FUNCTION app_private.s3_media_referenced(media_namespace text, media_path text)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  select exists(select 1 from public.community_entries e where e.media_namespace=media_namespace and e.object_path=media_path)
    or case media_namespace
    when 'avatars' then exists (select 1 from public.profiles p where p.avatar_path=media_path)
    when 'post-images' then exists (select 1 from public.image_posts p
      where p.items @> jsonb_build_array(jsonb_build_object('path',media_path))
        or p.items @> jsonb_build_array(jsonb_build_object('cover_path',media_path)))
    when 'chat-attachments' then exists (select 1 from public.messages m where m.object_path=media_path)
    when 'app-media' then exists (select 1 from public.media_assets a where a.object_path=media_path)
      or exists (select 1 from public.media_content c where c.story_audio
        and media_path=c.owner_id::text || '/' || c.id::text || '/soundtrack')
      or exists (select 1 from public.story_highlights h where h.cover_path=media_path)
    else true end;
$function$;

CREATE OR REPLACE FUNCTION public.community_directory()
 RETURNS TABLE(slug text, name text, icon text, description text, followers bigint, posts bigint, following boolean, muted boolean, has_stories boolean)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
 select c.slug,c.name,c.icon,c.description,
 (select count(*) from public.community_subscriptions m where m.community_slug=c.slug and m.age_scope=viewer.scope),
 (select count(*) from public.community_entries e where e.community_slug=c.slug and e.age_scope=viewer.scope and e.kind='post' and app_private.can_view_community_entry(e.id)),
 exists(select 1 from public.community_subscriptions m where m.community_slug=c.slug and m.age_scope=viewer.scope and m.user_id=auth.uid()),
 coalesce((select m.muted from public.community_subscriptions m where m.community_slug=c.slug and m.age_scope=viewer.scope and m.user_id=auth.uid()),false),
 exists(select 1 from public.community_entries e where e.community_slug=c.slug and e.age_scope=viewer.scope and e.kind='story' and e.expires_at>now() and not app_private.account_is_blocked(e.author_id))
 from public.curated_communities c
 cross join (select app_private.current_community_scope() as scope) viewer
 where viewer.scope is not null order by c.position;
$function$;

CREATE OR REPLACE FUNCTION app_private.capture_report_target(kind text, ref text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
declare
  result jsonb; target uuid; owner uuid; post_key bigint;
begin
  if auth.uid() is null then raise exception 'Sign in required' using errcode='42501'; end if;
  if kind='image_post' then
    owner:=split_part(ref,':',1)::uuid; post_key:=split_part(ref,':',2)::bigint;
    select jsonb_build_object('owner_id',p.owner_id,'caption',p.caption,'assets',coalesce((
      select jsonb_agg(jsonb_build_object('namespace','post-images','path',a->>'path',
        'mime',coalesce(
          (select s.mime_type from public.s3_media_objects s where s.namespace='post-images' and s.path=a->>'path'),
          (select o.metadata->>'mimetype' from storage.objects o where o.bucket_id='post-images' and o.name=a->>'path'),
          case when coalesce(a#>>'{settings,type}',a->>'type')='video' then 'video/mp4' else 'image/jpeg' end)))
      from jsonb_array_elements(p.items) a),'[]'::jsonb)) into result
    from public.image_posts p where p.owner_id=owner and p.client_id=post_key
      and app_private.can_view_image_post(p.owner_id,p.is_public)
      and app_private.moderation_allows(capture_report_target.kind,ref,p.owner_id);
  elsif kind in ('post','reel','story') then
    target:=ref::uuid;
    select jsonb_build_object('owner_id',c.owner_id,'caption',c.caption,'assets',coalesce((
      select jsonb_agg(jsonb_build_object('namespace',case when c.kind='reel' then 'reels' else 'app-media' end,
        'path',a.object_path,'mime',a.mime_type)) from public.media_assets a where a.content_id=c.id),'[]'::jsonb)) into result
    from public.media_content c where c.id=target and c.kind=capture_report_target.kind and app_private.can_view_content(c.id);
  elsif kind in ('community_post','community_comment') then
    target:=ref::uuid;
    if (kind='community_post' and app_private.can_view_community_entry(target))
      or (kind='community_comment' and app_private.community_comment_visible(target)) then
      result:=app_private.review_community_item(kind,ref);
      if kind='community_comment' then result:=result||jsonb_build_object('assets',coalesce(result#>'{parent_item,assets}','[]'::jsonb)); end if;
    end if;
  elsif kind='profile' then
    target:=ref::uuid;
    select jsonb_build_object('owner_id',p.id,'username',p.username,'display_name',p.display_name,'bio',p.bio,
      'assets',case when p.avatar_path is null then '[]'::jsonb else jsonb_build_array(
        jsonb_build_object('namespace','avatars','path',p.avatar_path,'mime','image/jpeg')) end) into result
    from public.profiles p where p.id=target and not app_private.account_is_blocked(p.id);
  elsif kind in ('image_comment','media_comment','comment_reply') then
    result:=app_private.review_comment_item(kind,ref);
    if result is not null then
      if app_private.account_is_blocked((result->>'owner_id')::uuid)
        or not app_private.moderation_allows(kind,ref,(result->>'owner_id')::uuid) then result:=null;
      elsif result->>'parent_kind'='image_post' then
        if not exists(select 1 from public.image_posts p
          where p.owner_id::text=split_part(result->>'parent_ref',':',1)
            and p.client_id::text=split_part(result->>'parent_ref',':',2)
            and app_private.can_view_image_post(p.owner_id,p.is_public)
            and app_private.moderation_allows('image_post',result->>'parent_ref',p.owner_id)) then result:=null; end if;
      elsif not app_private.can_view_content((result->>'parent_ref')::uuid) then result:=null;
      end if;
      if result is not null and kind='comment_reply' and not app_private.moderation_allows(
        result->>'parent_comment_kind',result->>'parent_comment_ref',(result#>>'{parent_comment,owner_id}')::uuid) then result:=null; end if;
      if result is not null then result:=result||jsonb_build_object('parent_item',
        app_private.review_media_item(result->>'parent_kind',result->>'parent_ref')); end if;
    end if;
  elsif kind='message' then
    target:=ref::uuid;
    select jsonb_build_object('owner_id',m.sender_id,'caption',m.body,'message_kind',m.kind,
      'assets',case when m.object_path is null or (m.attachment_expires_at is not null and m.attachment_expires_at<=now())
        then '[]'::jsonb else jsonb_build_array(jsonb_build_object('namespace','chat-attachments',
          'path',m.object_path,'mime',case m.kind when 'photo' then 'image/jpeg' when 'video' then 'video/mp4'
            when 'voice' then 'audio/ogg' else 'application/octet-stream' end)) end) into result
    from public.messages m where m.id=target and app_private.is_conversation_participant(m.conversation_id)
      and m.sender_id<>auth.uid() and app_private.moderation_allows(capture_report_target.kind,ref,m.sender_id)
      and (m.expires_at is null or m.expires_at>now())
      and not exists (select 1 from public.hidden_messages h where h.user_id=auth.uid() and h.message_id=m.id)
      and not exists (select 1 from public.conversation_preferences p where p.conversation_id=m.conversation_id
        and p.user_id=auth.uid() and p.cleared_at>=m.created_at);
  end if;
  if result is null then raise exception 'This item is unavailable to report' using errcode='42501'; end if;
  if kind in ('image_post','post','reel','story') then
    result:=result||app_private.review_media_item(kind,ref);
  end if;
  return result || jsonb_build_object('author', (select p.username from public.profiles p where p.id=(result->>'owner_id')::uuid));
exception when invalid_text_representation or numeric_value_out_of_range then
  raise exception 'Invalid report target' using errcode='22023';
end;
$function$;

CREATE OR REPLACE FUNCTION public.admin_report_context(report_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare r public.content_reports; saved jsonb; item jsonb; parent jsonb; owner uuid;
begin
  perform app_private.require_dashboard_admin();
  select * into r from public.content_reports where id=report_id;
  if not found then raise exception 'Report not found' using errcode='P0002'; end if;
  select snapshot into saved from app_private.report_evidence e where e.report_id=r.id;
  if r.target_kind in ('image_post','post','reel','story') then
    item:=app_private.review_media_item(r.target_kind,r.target_ref);
  elsif r.target_kind in ('image_comment','media_comment','comment_reply') then
    item:=app_private.review_comment_item(r.target_kind,r.target_ref);
    parent:=app_private.review_media_item(coalesce(item->>'parent_kind',saved->>'parent_kind'),
      coalesce(item->>'parent_ref',saved->>'parent_ref'));
    parent:=coalesce(parent,saved->'parent_item');
  elsif r.target_kind in ('community_post','community_comment') then
    item:=app_private.review_community_item(r.target_kind,r.target_ref);
    parent:=coalesce(item->'parent_item',saved->'parent_item');
  elsif r.target_kind='profile' then
    item:=public.admin_profile_review(r.target_ref::uuid);
  elsif r.target_kind='message' then item:=saved;
  end if;
  owner:=coalesce((item->>'owner_id')::uuid,(saved->>'owner_id')::uuid);
  if r.target_kind='profile' then owner:=r.target_ref::uuid; end if;
  return jsonb_build_object('item',item,'parent_item',parent,'profile',public.admin_profile_review(owner),
    'target_deleted',item is null);
end;
$function$;

commit;
