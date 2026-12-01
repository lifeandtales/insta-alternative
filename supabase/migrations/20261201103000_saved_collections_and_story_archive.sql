begin;

create table public.saved_collections (
    id uuid primary key,
    user_id uuid not null default auth.uid() references public.profiles(id) on delete cascade,
    name text not null check (name = btrim(name) and char_length(name) between 1 and 60),
    unique (user_id, id)
);

create unique index saved_collections_owner_name on public.saved_collections(user_id, lower(name));

create table public.saved_collection_items (
    user_id uuid not null default auth.uid(),
    collection_id uuid not null,
    item_key text not null,
    primary key (user_id, collection_id, item_key),
    foreign key (user_id, collection_id) references public.saved_collections(user_id, id) on delete cascade,
    foreign key (user_id, item_key) references public.saved_items(user_id, item_key) on delete cascade
);

create index saved_collection_items_bookmark on public.saved_collection_items(user_id, item_key);

alter table public.saved_collections enable row level security;
alter table public.saved_collection_items enable row level security;
revoke all on public.saved_collections, public.saved_collection_items from public, anon, authenticated;
grant select on public.saved_collections, public.saved_collection_items to authenticated;
grant insert (id, name), update (name) on public.saved_collections to authenticated;
grant insert (collection_id, item_key), delete on public.saved_collection_items to authenticated;

create policy saved_collections_owner on public.saved_collections
    for all to authenticated using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));
create policy collection_items_read on public.saved_collection_items
    for select to authenticated using (user_id = (select auth.uid()));
create policy collection_items_add on public.saved_collection_items
    for insert to authenticated with check (user_id = (select auth.uid()) and exists (
        select 1 from public.saved_items s
        where s.user_id = saved_collection_items.user_id and s.item_key = saved_collection_items.item_key and s.is_saved
    ));
create policy collection_items_remove on public.saved_collection_items
    for delete to authenticated using (user_id = (select auth.uid()));

create function app_private.remove_unsaved_collection_items()
returns trigger language plpgsql set search_path = '' as $$
begin
    delete from public.saved_collection_items where user_id = new.user_id and item_key = new.item_key;
    return new;
end;
$$;
revoke all on function app_private.remove_unsaved_collection_items() from public, anon;

create trigger remove_unsaved_collection_items after update of is_saved on public.saved_items
    for each row when (old.is_saved and not new.is_saved)
    execute function app_private.remove_unsaved_collection_items();

create function public.save_media_to_collection(
    collection uuid, name text default null, target_image_owner uuid default null,
    target_image_id bigint default null, target_reel uuid default null
)
returns void language plpgsql security invoker set search_path = '' as $$
declare
    owner uuid := auth.uid();
    bookmark text;
    saved boolean;
begin
    if owner is null or collection is null then
        raise exception 'Choose a collection.' using errcode = '42501';
    end if;
    if name is not null then
        insert into public.saved_collections (id, name) values (collection, btrim(name))
        on conflict (id) do nothing;
    end if;
    if not exists (select 1 from public.saved_collections c where c.id = collection and c.user_id = owner) then
        raise exception 'Collection unavailable.' using errcode = '42501';
    end if;
    if target_reel is null and target_image_owner is null and target_image_id is null then return; end if;
    if target_reel is not null and target_image_owner is null and target_image_id is null then
        bookmark := 'reel:' || target_reel::text;
        if not exists (select 1 from public.media_content m where m.id = target_reel and m.kind = 'reel'
            and m.publish_at <= now() and (m.expires_at is null or m.expires_at > now())) then
            raise exception 'Reel unavailable.' using errcode = '42501';
        end if;
    elsif target_reel is null and target_image_owner is not null and target_image_id is not null then
        bookmark := 'image:' || target_image_owner::text || ':' || target_image_id::text;
        if not exists (select 1 from public.image_posts p where p.owner_id = target_image_owner
            and p.client_id = target_image_id) then
            raise exception 'Post unavailable.' using errcode = '42501';
        end if;
    else
        raise exception 'Invalid media selection.' using errcode = '22023';
    end if;
    select s.is_saved into saved from public.saved_items s
        where s.user_id = owner and s.item_key = bookmark for update;
    if saved is distinct from true then
        perform public.set_saved_media(true, target_image_owner, target_image_id, target_reel);
    end if;
    insert into public.saved_collection_items (collection_id, item_key) values (collection, bookmark)
        on conflict do nothing;
end;
$$;

revoke all on function public.save_media_to_collection(uuid,text,uuid,bigint,uuid) from public, anon, authenticated;
grant execute on function public.save_media_to_collection(uuid,text,uuid,bigint,uuid) to authenticated;

create index story_archive_owner_publish on public.media_content(owner_id, publish_at desc, id desc)
    where kind = 'story';

create function public.connected_story_archive_page(before_time timestamptz default null, before_id uuid default null)
returns setof jsonb language sql stable security definer set search_path = '' as $$
    select resolved.asset from public.media_content c
    cross join lateral (select app_private.highlight_story_assets(null, c.id) as asset) resolved
    where c.owner_id = (select auth.uid()) and c.kind = 'story' and c.expires_at <= now()
        and (c.metadata->'saveToArchive') is distinct from 'false'::jsonb
        and (before_time is null or (c.publish_at, c.id) < (before_time, before_id))
        and resolved.asset is not null
    order by c.publish_at desc, c.id desc
    limit 30;
$$;

revoke all on function public.connected_story_archive_page(timestamptz,uuid) from public, anon, authenticated;
grant execute on function public.connected_story_archive_page(timestamptz,uuid) to authenticated;

commit;
