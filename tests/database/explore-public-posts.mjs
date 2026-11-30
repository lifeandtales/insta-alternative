import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
const { PGlite } = await import(process.env.PGLITE_MODULE || '@electric-sql/pglite');
const db = new PGlite();
try {
    await db.exec(`
      create role anon; create role authenticated;
      create schema auth; create schema app_private;
      create function auth.uid() returns uuid language sql stable as
        $$select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid$$;
      create function public.my_age_verification() returns jsonb language sql stable as
        $$select '{"status":"approved"}'::jsonb$$;
      create table public.profiles(id uuid primary key, username text, display_name text, avatar_path text, is_private boolean);
      create table public.image_posts(owner_id uuid, client_id bigint, caption text, location text, tags text[], items jsonb,
        cover_index integer, is_public boolean, created_at timestamptz default now());
      create table public.image_post_comments(post_owner_id uuid, post_client_id bigint);
      create table public.image_post_likes(post_owner_id uuid, post_client_id bigint, user_id uuid);
      create table public.account_follows(follower_id uuid, followed_id uuid, status text);
      create function app_private.can_discover_account(owner_id uuid) returns boolean language sql stable as $$select true$$;
      grant usage on schema public,auth,app_private to authenticated;
      grant select on all tables in schema public to authenticated;
      alter table public.image_posts enable row level security;
      create policy allowed on public.image_posts for select to authenticated using (true);
    `);
    const sql = await readFile(new URL('../../supabase/migrations/20261129055718_explore_public_posts_only.sql', import.meta.url), 'utf8');
    await db.exec(sql);
    await db.exec(sql); // The delivered SQL tolerates accidental repeat execution.
    const publicOwner = '00000000-0000-4000-8000-000000000001';
    const privateOwner = '00000000-0000-4000-8000-000000000002';
    await db.query(`insert into profiles values ($1,'public','Public',null,false),($2,'private','Private',null,true)`, [publicOwner, privateOwner]);
    for (const [owner, client, visible] of [[publicOwner,1,true],[privateOwner,2,true],[publicOwner,3,false]]) {
        await db.query(`insert into image_posts(owner_id,client_id,is_public,items) values($1,$2,$3,'[]')`, [owner, client, visible]);
    }
    await db.query(`insert into account_follows values($1,$2,'accepted')`, [publicOwner, privateOwner]);
    for (const viewer of [publicOwner, privateOwner]) {
        await db.query(`select set_config('request.jwt.claim.sub',$1,false)`, [viewer]);
        await db.exec('set role authenticated');
        const result = await db.query('select * from public.explore_image_posts()');
        assert.deepEqual(result.rows.map(row => row.explore_image_posts.client_id), [1], 'Private posts excluded for owner and follower');
        await db.exec('reset role');
    }
    await db.query('update profiles set is_private = true where id=$1', [publicOwner]);
    await db.exec('set role authenticated');
    assert.equal((await db.query('select * from public.explore_image_posts()')).rows.length, 0);
    await db.exec('reset role');
    assert.equal((await db.query("select has_function_privilege('anon','public.explore_image_posts()','execute') as allowed")).rows[0].allowed, false);
    // As SECURITY INVOKER, discovery must retain underlying row policies.
    await db.query('update profiles set is_private = false where id=$1', [publicOwner]);
    await db.exec('drop policy allowed on public.image_posts; set role authenticated');
    assert.equal((await db.query('select * from public.explore_image_posts()')).rows.length, 0);
    await db.exec('reset role; create policy allowed on public.image_posts for select to authenticated using (true)');
    const pagingSql = await readFile(new URL('../../supabase/migrations/20261130143000_explore_post_pages.sql', import.meta.url), 'utf8');
    await db.exec(pagingSql);
    await db.exec(pagingSql);
    await db.query(`insert into image_posts(owner_id,client_id,is_public,items,created_at)
      select $1, i, true, '[]', '2026-11-30T00:00:00Z' from generate_series(4,50) i`, [publicOwner]);
    await db.exec('set role authenticated');
    const pageQuery = 'select * from public.explore_image_posts_page($1,$2,$3)';
    const first = (await db.query(pageQuery, [null, null, null])).rows.map(row => row.explore_image_posts_page);
    assert.equal(first.length, 21);
    const cursor = first[19];
    const second = (await db.query(pageQuery, [cursor.created_at, cursor.owner_id, cursor.client_id])).rows
      .map(row => row.explore_image_posts_page);
    assert.equal(second[0].client_id, first[20].client_id);
    assert.ok(second.every(row => row.owner_id === publicOwner && row.is_public && row.client_id < cursor.client_id));
    await db.exec('reset role');
    assert.equal((await db.query("select has_function_privilege('anon','public.explore_image_posts_page(timestamptz,uuid,bigint)','execute') as allowed")).rows[0].allowed, false);
    console.log('Explore SQL checks passed: public/private, owner/follower, privacy change, anonymous denial, RLS, repeated execution and stable pagination.');
} finally {
    await db.close();
}
