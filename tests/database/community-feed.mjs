import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
const { PGlite } = await import(process.env.PGLITE_MODULE || '@electric-sql/pglite');
const db = new PGlite();
const migration = name => readFile(new URL('../../supabase/migrations/' + name + '.sql',import.meta.url),'utf8');
const uid = n => '00000000-0000-4000-8000-' + String(n).padStart(12,'0');
const rows = async (sql,args=[]) => (await db.query(sql,args)).rows;
const value = async (sql,args=[]) => Object.values((await rows(sql,args))[0])[0];
const become = async (n,role='authenticated') => {
    await db.exec('reset role');await db.query("select set_config('request.jwt.claim.sub',$1,false)",[n?uid(n):'']);await db.exec('set role '+role);
};
try {
    // Reuse the established moderation fixture's schema rather than weakening
    // its functions to unconditional success for this feature.
    const source=await readFile(new URL('./report-moderation.mjs',import.meta.url),'utf8');
    const setups=[...source.matchAll(/await db\.exec\(`([\s\S]*?)`\);/g)];
    await db.exec(setups[0][1]);await db.exec(setups[1][1]);
    await db.exec('alter table storage.objects enable row level security');
    await db.exec(await migration('20261123103921_reported_content_moderation'));
    await db.exec(await migration('20261123124740_complete_admin_report_context'));
    await db.exec(`
      create table storage.buckets(id text primary key,name text,public boolean,file_size_limit bigint,allowed_mime_types text[]);
      create function storage.foldername(name text) returns text[] language sql as $$select string_to_array(name,'/')$$;
      create table app_private.age_verification(user_id uuid primary key,status text,verified_range text);
      create function app_private.age_account_scope(target uuid) returns text language sql stable security definer as
        $$select coalesce((select case when status='approved' then verified_range else null end from app_private.age_verification where user_id=target),'legacy')$$;
      create function app_private.current_community_scope() returns text language sql stable security definer as
        $$select app_private.age_account_scope(auth.uid())$$;
      revoke all on function app_private.current_community_scope() from public,anon;
      grant execute on function app_private.current_community_scope() to authenticated;
      create table public.story_highlights(cover_path text);
      alter table public.s3_media_objects add column owner_id uuid;
      create function app_private.story_source_visible(target uuid) returns boolean language sql as $$select true$$;
      create function app_private.can_download_highlight_asset(path text) returns boolean language sql as $$select false$$;
    `);
    await db.exec(await migration('20261119000100_communities'));
    await db.exec(`
      alter table public.community_entries add column age_scope text not null default 'legacy';
      alter table public.community_subscriptions add column age_scope text not null default 'legacy';
      create function app_private.stamp_community_age_scope() returns trigger language plpgsql security definer as $$begin new.age_scope:=app_private.current_community_scope();return new;end$$;
      create trigger stamp_community_entry_age_scope before insert on public.community_entries for each row execute function app_private.stamp_community_age_scope();
      create trigger stamp_community_subscription_age_scope before insert on public.community_subscriptions for each row execute function app_private.stamp_community_age_scope();
      create policy community_entries_age_scope on public.community_entries as restrictive for all to authenticated using(age_scope=(select app_private.current_community_scope())) with check(age_scope=(select app_private.current_community_scope()));
      create policy community_subscriptions_age_scope on public.community_subscriptions as restrictive for all to authenticated using(age_scope=(select app_private.current_community_scope())) with check(age_scope=(select app_private.current_community_scope()));
    `);
    await db.exec(await migration('20261129064547_community_common_feed_threads'));
    await db.exec(await migration('20261129095615_community_story_and_verification_badge'));
    for(const n of [1,2,3,4,5]){
        await db.query('insert into auth.users values($1)',[uid(n)]);
        await db.query('insert into profiles(id,username,display_name) values($1,$2,$2)',[uid(n),'member'+n]);
    }
    await db.query("insert into app_private.age_verification values($1,'approved','adult'),($2,'approved','adult'),($3,'pending',null),($4,'approved','13_17')",[uid(1),uid(2),uid(3),uid(4)]);
    await db.query('insert into app_private.admin_members values($1)',[uid(1)]);
    await become(2);
    await db.query("insert into community_entries(id,community_slug,kind,caption,media_namespace,object_path,mime_type) values($1,'community','post','An idea','post-images',null,null)",[uid(100)]);
    assert.equal((await rows("select * from community_posts_page('community')")).length,1);
    assert.equal(await value('select profile_verification_badge($1)',[uid(1)]),true);
    assert.equal(await value('select profile_verification_badge($1)',[uid(3)]),false);
    const storyPath = uid(2)+'/'+uid(104)+'/media';
    await assert.rejects(()=>db.query("insert into community_entries(id,community_slug,kind,object_path,mime_type) values($1,'community','story',$2,'image/png')",[uid(104),storyPath]),{code:'42501'});
    await assert.rejects(()=>db.query("insert into community_entries(community_slug,kind,caption,media_namespace) values('food','post','Needs following','post-images')"),{code:'42501'});
    await db.query("insert into community_subscriptions(community_slug,user_id) values('food',$1)",[uid(2)]);
    await db.query("insert into community_entries(id,community_slug,kind,object_path,mime_type) values($1,'food','story',$2,'image/png')",[uid(104),storyPath]);
    const story = (await rows('select created_at,expires_at from community_entries where id=$1',[uid(104)]))[0];
    assert.equal(Date.parse(story.expires_at)-Date.parse(story.created_at),86400000);
    await db.query("insert into community_entries(id,community_slug,kind,caption,media_namespace) values($1,'food','post','Food topic','post-images')",[uid(101)]);
    for(let n=0;n<46;n++) await db.query('insert into community_comments(id,entry_id,body) values($1,$2,$3)',[uid(200+n),uid(100),'Comment '+n]);
    let feed=await value("select community_posts_page('community')");
    assert.equal(feed.comment_preview.length,5);assert.equal(feed.root_comments,46);
    const first=(await rows('select * from community_comment_page($1)',[uid(100)])).map(r=>r.community_comment_page);
    assert.equal(first.length,20);
    const last=first.at(-1);
    const second=(await rows('select * from community_comment_page($1,null,$2,$3)',[uid(100),last.created_at,last.id])).map(r=>r.community_comment_page);
    assert.equal(second.length,20);assert.equal(new Set([...first,...second].map(c=>c.id)).size,40);
    assert.equal((await rows('select * from community_comment_page($1,null,null,null,10000)',[uid(100)])).length,20);
    await db.query('insert into community_comments(id,entry_id,parent_id,body) values($1,$2,$3,$4)',[uid(300),uid(100),uid(200),'Reply']);
    await db.query('insert into community_comments(id,entry_id,parent_id,body) values($1,$2,$3,$4)',[uid(301),uid(100),uid(300),'Nested reply']);
    assert.equal((await rows('select * from community_comment_page($1,$2)',[uid(100),uid(300)])).length,1);
    await assert.rejects(()=>db.query('insert into community_comments(entry_id,parent_id,body) values($1,$2,$3)',[uid(101),uid(200),'Cross-post parent']),{code:'22023'});
    await become(1);
    const report=await value("select submit_content_report('community_comment',$1,'spam','Test')",[uid(200)]);
    assert.equal((await value('select admin_report_context($1)',[report])).parent_item.caption,'An idea');
    await db.query("select admin_moderate_report($1,'removed','Hidden after review')",[report]);
    await become(2);
    assert.equal((await rows('select * from community_comment_page($1,$2)',[uid(100),uid(200)])).length,0,'Hidden ancestor hides its replies');
    await db.exec('reset role');
    await db.query("insert into s3_media_objects(namespace,path,mime_type,owner_id) values('post-images',$1,'image/png',$2)",[uid(2)+'/'+uid(102)+'/media',uid(2)]);
    await db.exec('grant select on public.story_highlights to authenticated');
    await become(2);
    await db.query("insert into community_entries(id,community_slug,kind,caption,media_namespace,object_path,mime_type) values($1,'community','post','A photo','post-images',$2,'image/png')",[uid(102),uid(2)+'/'+uid(102)+'/media']);
    assert.equal(await value("select app_private.can_read_s3_media('post-images',$1,$2)",[uid(2)+'/'+uid(102)+'/media',uid(2)]),true);
    await assert.rejects(()=>db.query("insert into community_entries(id,community_slug,kind,caption,media_namespace,object_path,mime_type) values($1,'community','post','Missing upload','post-images',$2,'image/png')",[uid(103),uid(2)+'/'+uid(103)+'/media']),{code:'22023'});
    await become(1);
    const photoReport=await value("select submit_content_report('community_post',$1,'spam','Review photo')",[uid(102)]);
    const photoContext=await value('select admin_report_context($1)',[photoReport]);
    assert.equal(photoContext.item.assets[0].namespace,'post-images');
    await db.query("select admin_moderate_report($1,'removed','Hidden photo')",[photoReport]);
    await become(2);
    assert.equal(await value("select app_private.can_read_s3_media('post-images',$1,$2)",[uid(2)+'/'+uid(102)+'/media',uid(2)]),false,'Owner cannot bypass a hidden Community attachment');
    assert.equal((await value('select my_content_reports()')).length,0,'Other users report history stays private');
    await become(3);
    assert.equal((await rows("select * from community_posts_page('community')")).length,0,'Pending user has no read access');
    await assert.rejects(()=>db.query("insert into community_entries(community_slug,kind,caption) values('community','post','Guest post')"),{code:'42501'});
    await become(4);
    assert.equal((await rows("select * from community_posts_page('community')")).length,0,'Age rooms stay separated');
    assert.equal(await value("select app_private.can_read_s3_media('post-images',$1,$2)",[uid(2)+'/'+uid(102)+'/media',uid(2)]),false,'No S3 bypass across age rooms');
    await become(5);
    assert.equal((await rows("select * from community_posts_page('community')")).length,0,'Legacy is not verification');
    await become(null,'anon');
    await assert.rejects(()=>db.query('select profile_verification_badge($1)',[uid(1)]),{code:'42501'});
    await assert.rejects(()=>db.query('select * from community_posts_page()'),{code:'42501'});
    console.log('Community database checks passed: verified access, topics, 5 previews, bounded keyset pages, nested replies, moderation and guest/age isolation.');
} finally {await db.close();}
