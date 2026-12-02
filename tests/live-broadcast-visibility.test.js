import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { loadApp } from './helpers/app-harness.js';

const migrationUrl = new URL('../supabase/migrations/20261202085505_live_broadcast_visibility_rules.sql', import.meta.url);

test('database visibility permits public hosts or accepted followers and preserves mutual block denial', async () => {
    const sql = await readFile(migrationUrl, 'utf8');
    assert.match(sql, /auth\.uid\(\) is not null/);
    assert.match(sql, /not app_private\.account_is_blocked\(b\.host_id\)/);
    assert.match(sql, /or not host\.is_private\s+or exists\s*\([\s\S]*?f\.status='accepted'/);
    assert.match(sql, /for select to authenticated\s+using \(host_id=auth\.uid\(\) or app_private\.can_watch_live\(id\)\)/);
    assert.match(sql, /revoke all on public\.live_broadcasts from anon,authenticated;\s+grant select on public\.live_broadcasts to authenticated;/);
});

test('Home live circles render before ordinary stories with host photo and LIVE label', async () => {
    const app = await loadApp();
    const { state } = app.exportsOf('src/core/state.js');
    state.signedInAccountId = 'viewer';
    state.liveDataOwner = 'viewer';
    state.liveBroadcasts = [{
        id: 'public-live', username: 'public_host', display_name: 'Public Host',
        avatar: 'https://images.example/host.jpg', expires_at: new Date(Date.now() + 60000).toISOString()
    }];
    const markup = app.exportsOf('src/features/live-broadcasts.js').renderLiveCircles();
    assert.match(markup, /class="story-item live-story-item"/);
    assert.match(markup, /data-open-live="public-live"/);
    assert.match(markup, /src="https:\/\/images\.example\/host\.jpg"/);
    assert.match(markup, /<span class="live-story-badge">LIVE<\/span>/);
    const storySource = await readFile(new URL('../src/features/stories.js', import.meta.url), 'utf8');
    assert.ok(storySource.indexOf('${renderLiveCircles()}') < storySource.indexOf('${otherStories.map'));
});

test('profile photo gets a tappable LIVE marker only when RLS returns a watchable live', async () => {
    const app = await loadApp();
    const { renderProfileLiveAvatar } = app.exportsOf('src/features/profile.js');
    const user = { handle: '@public_host', name: 'Public Host', avatar: 'https://images.example/host.jpg' };
    const denied = renderProfileLiveAvatar(user, null);
    assert.match(denied, /class="profile-avatar"/);
    assert.doesNotMatch(denied, /data-open-live|LIVE/);
    const allowed = renderProfileLiveAvatar(user, { id: 'profile-live' });
    assert.match(allowed, /class="profile-live-avatar"/);
    assert.match(allowed, /data-open-live="profile-live"/);
    assert.match(allowed, /aria-label="Watch @public_host live"/);
    assert.match(allowed, /<span class="profile-live-badge">LIVE<\/span>/);
});
