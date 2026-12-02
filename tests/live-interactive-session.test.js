import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const root = new URL('../', import.meta.url);
const read = path => readFile(new URL(path, root), 'utf8');

test('co-host acceptance is serialized and has a single active slot', async () => {
    const sql = await read('supabase/migrations/20261202103000_live_interactive_sessions.sql');
    assert.match(sql, /one_live_cohost on public\.live_broadcast_invites\(broadcast_id\) where status='accepted'/);
    assert.match(sql, /select \* into b from public\.live_broadcasts where id=i\.broadcast_id for update/);
    assert.match(sql, /not exists\(select 1 from public\.account_follows[^;]*status='accepted'/s);
    assert.match(sql, /app_private\.account_is_blocked\(i\.host_id\)/);
    assert.match(sql, /insert into public\.app_notifications/);
    assert.match(sql, /insert into public\.messages/);
    assert.match(sql, /grant select on public\.live_broadcast_invites,public\.live_broadcast_comments,public\.live_broadcast_likes to authenticated/);
    assert.doesNotMatch(sql, /grant (insert|update|delete) on public\.live_broadcast_(invites|comments|likes)/);
});

test('comments and anonymous like events have bounded server-side access', async () => {
    const sql = await read('supabase/migrations/20261202103000_live_interactive_sessions.sql');
    assert.match(sql, /author_username text not null/);
    assert.match(sql, /char_length\(btrim\(comment\)\) not between 1 and 500/);
    assert.match(sql, /live_like_throttle/);
    const burstLimit = await read('supabase/migrations/20261202135000_live_like_burst_limit.sql');
    assert.match(burstLimit, /interval '50 milliseconds'/);
    assert.match(sql, /delete from public\.live_broadcast_likes where broadcast_id=target and created_at<now\(\)-interval '1 hour'/);
    const code = await read('src/features/live-broadcasts.js');
    assert.match(code, /while \(layer\.children\.length >= 40\)/);
    assert.match(code, /data-live-hearts/);
    assert.match(code, /data-live-comment-list/);
});

test('presenter identities do not count as viewers and fullscreen has safe exits', async () => {
    const code = await read('src/features/live-broadcasts.js');
    const css = await read('styles/story-and-media-viewers.css');
    const native = await read('android/src/MainActivity.java');
    assert.match(code, /identity\.startsWith\('viewer_'\)/);
    assert.match(code, /event\.key === 'Escape'/);
    assert.match(code, /android-back/);
    assert.match(code, /data-live-end/);
    assert.match(css, /width: 100vw; height: 100dvh/);
    assert.match(css, /orientation: landscape/);
    assert.match(native, /WindowInsets\.Type\.statusBars\(\) \| WindowInsets\.Type\.navigationBars\(\)/);
    assert.match(native, /live:enter/);
});
