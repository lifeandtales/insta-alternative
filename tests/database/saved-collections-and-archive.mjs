import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

const { PGlite } = await import(process.env.PGLITE_MODULE || '@electric-sql/pglite');
const migrations = new URL('../../supabase/migrations/', import.meta.url);
const owner = '00000000-0000-4000-8000-000000000001';
const other = '00000000-0000-4000-8000-000000000002';
const collection = '10000000-0000-4000-8000-000000000001';
const reel = '20000000-0000-4000-8000-000000000001';
const story = index => '30000000-0000-4000-8000-' + String(index).padStart(12, '0');

test('named saves remain private and the archive pages expired, undeleted stories', async () => {
    const db = new PGlite();
    try {
        await db.exec(String.raw`
            create role anon; create role authenticated;
            create schema auth; create schema app_private;
            grant usage on schema auth, app_private to authenticated;
            create function auth.uid() returns uuid stable language sql as $$
                select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid
            $$;
            create publication supabase_realtime;
            create table public.profiles (id uuid primary key);
            create table public.image_posts (
                owner_id uuid not null, client_id bigint not null, is_public boolean not null, primary key(owner_id, client_id)
            );
            alter table public.image_posts enable row level security;
            create policy visible_posts on public.image_posts for select to authenticated using (is_public or auth.uid() = owner_id);
            create table public.media_content (
                id uuid primary key, owner_id uuid not null, kind text not null, publish_at timestamptz not null,
                expires_at timestamptz, metadata jsonb not null default '{}'::jsonb
            );
            grant select on public.image_posts, public.media_content to authenticated;
            create function app_private.highlight_story_assets(target uuid, story_id uuid) returns jsonb
            language sql stable as $$
                select jsonb_build_object('id', id, 'publish_at', publish_at) from public.media_content
                where id = story_id and owner_id = auth.uid()
            $$;
        `);
        for (const file of ['20261116000600_private_saved_items.sql', '20261201103000_saved_collections_and_story_archive.sql']) {
            await db.exec(await readFile(new URL(file, migrations), 'utf8'));
        }
        await db.query('insert into public.profiles values ($1), ($2)', [owner, other]);
        await db.query('insert into public.image_posts values ($1, 5, true), ($1, 6, false)', [other]);
        await db.query("insert into public.media_content values ($1, $2, 'reel', now() - interval '2 hours', null, '{}')", [reel, other]);
        for (let index = 1; index <= 33; index++) {
            await db.query("insert into public.media_content values ($1, $2, 'story', date_trunc('day',now())-interval '3 days', now()-interval '2 days', $3)",
                [story(index), index === 33 ? other : owner, index === 32 ? { saveToArchive: false } : {}]);
        }
        await db.query('delete from public.media_content where id=$1', [story(1)]);
        await db.query("insert into public.media_content values ($1, $2, 'story', now()-interval '1 hour', now()+interval '23 hours', '{}')", [story(34), owner]);
        await db.query("insert into public.media_content values ($1, $2, 'story', date_trunc('day',now())-interval '3 days', now()-interval '2 days', '{}')", [story(35), owner]);
        const asUser = async id => {
            await db.exec('reset role');
            await db.query("select set_config('request.jwt.claim.sub', $1, false)", [id]);
            await db.exec('set role authenticated');
        };
        await asUser(owner);
        await db.query('select public.save_media_to_collection($1,$2,$3,$4)', [collection, 'Alpine', other, 5]);
        await db.query('select public.save_media_to_collection($1,$2,$3,$4)', [collection, 'Alpine', other, 5]);
        await db.query('select public.save_media_to_collection($1, null, null, null, $2)', [collection, reel]);
        assert.equal((await db.query('select * from public.saved_collection_items')).rows.length, 2);
        await assert.rejects(db.query('select public.save_media_to_collection($1,null,$2,$3)', [collection, other, 6]), { code: '42501' });
        const archive = await db.query('select connected_story_archive_page() as row');
        assert.deepEqual(archive.rows.map(item => item.row.id), [story(35), ...Array.from({ length: 29 }, (_, index) => story(31 - index))]);
        const cursor = archive.rows.at(-1).row;
        assert.deepEqual((await db.query('select connected_story_archive_page($1,$2) as row', [cursor.publish_at, cursor.id])).rows.map(item => item.row.id), [story(2)]);
        await db.query('select public.set_saved_media(false,$1,$2)', [other, 5]);
        assert.equal((await db.query('select * from public.saved_collection_items')).rows.length, 1);
        await asUser(other);
        assert.equal((await db.query('select id from public.saved_collections')).rows.length, 0);
        assert.equal((await db.query('select * from public.saved_collection_items')).rows.length, 0);
        await assert.rejects(db.query('select public.save_media_to_collection($1, null, null, null, $2)', [collection, reel]), { code: '42501' });
        assert.deepEqual((await db.query('select connected_story_archive_page() as row')).rows.map(item => item.row.id), [story(33)]);
        await db.exec('reset role; set role anon');
        await assert.rejects(db.query('select connected_story_archive_page()'), { code: '42501' });
    } finally {
        await db.close();
    }
});
