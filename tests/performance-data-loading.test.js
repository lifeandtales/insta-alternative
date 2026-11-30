import assert from 'node:assert/strict';
import test from 'node:test';
import { loadApp } from './helpers/app-harness.js';

function connect(app, client) {
    app.context.window.supabase = { createClient: () => client };
    const createElement = app.document.createElement;
    app.document.createElement = tag => Object.assign(createElement(tag), { remove() {} });
    app.document.head = { append: script => script.onload() };
    app.exportsOf('src/core/state.js').state.signedInAccountId = 'viewer';
}

test('overlapping feed loads share reads only for the same account and scope', async () => {
    const app = await loadApp();
    const { state } = app.exportsOf('src/core/state.js');
    const { loadCloudFollowing } = app.exportsOf('src/features/cloud-people.js');
    const { loadCloudImagePosts } = app.exportsOf('src/storage/image-posts.js');
    const requests = [];
    connect(app, {
        from(table) {
            const request = { table, filters: [] };
            requests.push(request);
            const query = {
                select() { return query; },
                eq(column, value) { request.filters.push([column, value]); return query; },
                in(column, value) { request.filters.push([column, [...value]]); return query; },
                order() { return query; },
                limit() { return query; },
                then(resolve) { resolve({ data: table === 'account_follows' ? [{ followed_id: 'peer' }] : [] }); },
            };
            return query;
        },
    });
    await Promise.all([loadCloudFollowing(), loadCloudFollowing()]);
    assert.equal(requests.filter(request => request.table === 'account_follows').length, 1);

    await Promise.all([loadCloudImagePosts(), loadCloudImagePosts(), loadCloudImagePosts('peer')]);
    const posts = requests.filter(request => request.table === 'image_posts');
    assert.deepEqual(posts.map(request => request.filters[0]), [['owner_id', ['viewer', 'peer']], ['owner_id', ['peer']]]);

    state.signedInAccountId = 'another-viewer';
    state.cloudFollowingIds = new Set();
    await loadCloudImagePosts();
    assert.deepEqual(requests.at(-1).filters[0], ['owner_id', ['another-viewer']]);
});

test('chat settings use one preference read, fetch changed wallpaper on demand and retain legacy settings', async () => {
    const app = await loadApp();
    const preferenceRequests = [];
    let oldSchema = false;
    connect(app, {
        rpc: async name => ({ data: name === 'connected_chat_can_send' ? true : null }),
        from(table) {
            let columns;
            const query = {
                select(value) { columns = value; return query; },
                eq() { return query; },
                order() { return query; },
                limit() { return Promise.resolve({ data: [] }); },
                async maybeSingle() {
                    if (table === 'conversations') return { data: { retention_hours: 24 } };
                    assert.equal(table, 'conversation_preferences');
                    preferenceRequests.push(columns);
                    if (columns.startsWith('wallpaper_jpeg')) return { data: { wallpaper_jpeg: 'data:image/jpeg;base64,test', wallpaper_version: 'new' } };
                    if (oldSchema && columns.includes('wallpaper_version')) return { error: { code: '42703' } };
                    return { data: { pinned: true, muted: false, calls_muted: true, ...(oldSchema ? {} : { wallpaper_version: 'new' }) } };
                },
            };
            return query;
        },
    });
    const { loadCloudChat } = app.exportsOf('src/features/cloud-chat.js');
    const chat = { cloudId: 'chat', peerId: 'peer', handle: '@peer', messages: [], wallpaperVersion: 'old' };
    await loadCloudChat(chat);
    assert.deepEqual(preferenceRequests.splice(0), ['pinned,muted,calls_muted,wallpaper_version', 'wallpaper_jpeg,wallpaper_version']);
    assert.equal(chat.wallpaperVersion, 'new');
    assert.equal(chat.pinned, true);
    assert.equal(chat.callsMuted, true);
    assert.equal(chat.cloudCanSend, true);
    await loadCloudChat(chat);
    assert.deepEqual(preferenceRequests.splice(0), ['pinned,muted,calls_muted,wallpaper_version']);
    oldSchema = true;
    await loadCloudChat(chat);
    assert.deepEqual(preferenceRequests, ['pinned,muted,calls_muted,wallpaper_version', 'pinned,muted,calls_muted']);
    assert.equal(chat.pinned, true);
});

test('inbox rows appear while the Stories request is still pending', async () => {
    const app = await loadApp();
    const { state } = app.exportsOf('src/core/state.js');
    const { refreshConnectedView } = app.exportsOf('src/core/navigation.js');
    let releaseStories;
    const stories = new Promise(resolve => { releaseStories = resolve; });
    connect(app, {
        rpc: async name => {
            if (name === 'connected_inbox_story_feed') return stories;
            if (name === 'connected_groups') return { data: [] };
            assert.equal(name, 'connected_direct_inbox_with_counts');
            return { data: [{ id: 'chat', peer_id: 'peer', username: 'peer', display_name: 'Inbox Person',
                kind: 'text', body: 'Latest message', sent_at: '2026-10-23T09:00:00Z' }] };
        },
    });
    state.currentView = 'messages';
    const pending = refreshConnectedView('messages');
    await new Promise(resolve => setImmediate(resolve));
    assert.match(app.element('#messages-list').innerHTML, /Inbox Person/);
    releaseStories({ data: [] });
    await pending;
});

test('opening a deferred Story prepares only the selected media', async () => {
    const app = await loadApp();
    const now = app.context.Date.now();
    const rows = ['selected', 'same-author', 'other-author'].map((id, index) => ({
        id, username: index < 2 ? 'first' : 'second', display_name: 'Author',
        owner_id: index < 2 ? 'first' : 'second', audience: 'public', object_path: 'images/' + id + '/story',
        mime_type: 'image/jpeg', publish_at: new Date(now - 1000).toISOString(),
        expires_at: new Date(now + 60000).toISOString(),
    }));
    const signed = [];
    connect(app, {
        rpc: async name => {
            assert.equal(name, 'connected_story_feed_with_media');
            return { data: rows };
        },
        functions: { invoke: async (_name, { body }) => ({ data: { urls: [], legacy: body.paths } }) },
        storage: { from: () => ({ async createSignedUrls(paths) {
            signed.push(...paths);
            return { data: paths.map(path => ({ path, signedUrl: 'https://test.invalid/' + path })) };
        } }) },
    });
    const { loadCloudStories } = app.exportsOf('src/storage/cloud-stories.js');
    const selected = await loadCloudStories({ storyId: 'selected' });
    assert.equal(selected.id, 'selected');
    assert.deepEqual(signed, ['images/selected/story']);
});

test('Home appends cursor pages without duplicates at the same timestamp', async () => {
    const app = await loadApp();
    const owner = '00000000-0000-4000-8000-000000000001';
    const created_at = '2026-10-20T00:00:00Z';
    const rows = Array.from({ length: 45 }, (_, index) => ({
        owner_id: owner, client_id: 45 - index, created_at, is_public: true, caption: 'Sample', tags: [],
        cover_index: 0, items: [{ path: owner + '/test/' + index, settings: { type: 'image' } }],
        author: { username: 'me', display_name: 'Viewer', is_private: false },
    }));
    const reads = [];
    connect(app, {
        from(table) {
            assert.equal(table, 'image_posts');
            let before = Infinity;
            return {
                select() { return this; }, in() { return this; }, order() { return this; }, eq() { return this; },
                or(filter) { before = Number(filter.match(/client_id\.lt\.(\d+)\)$/)[1]); return this; },
                limit(size, options) {
                    if (options) return this;
                    reads.push(size);
                    return Promise.resolve({ data: rows.filter(row => row.client_id < before).slice(0, size) });
                },
            };
        },
        functions: { invoke: async (_name, { body }) => ({ data: { urls: body.paths.map(path => ({
            path, signedUrl: 'https://test.invalid/' + path,
        })), legacy: [] } }) },
        storage: { from: () => ({}) },
    });
    app.exportsOf('src/core/state.js').state.signedInAccountId = owner;
    const { loadCloudImagePosts, hasMoreHomePosts, loadMoreHomePosts } = app.exportsOf('src/storage/image-posts.js');
    const { posts } = app.exportsOf('src/data/sample-data.js');
    await loadCloudImagePosts();
    assert.equal(posts.filter(row => row.cloudOwnerId === owner).length, 20);
    assert.equal(hasMoreHomePosts(), true);
    await Promise.all([loadMoreHomePosts(), loadMoreHomePosts()]);
    assert.equal(posts.filter(row => row.cloudOwnerId === owner).length, 40);
    await loadMoreHomePosts();
    assert.equal(new Set(posts.filter(row => row.cloudOwnerId === owner).map(row => row.id)).size, 45);
    assert.equal(hasMoreHomePosts(), false);
    assert.deepEqual(reads, [21, 21, 21]);
});

test('post comments and replies expose stable independent cursors', async () => {
    const app = await loadApp();
    const id = n => '00000000-0000-4000-8000-' + String(n).padStart(12, '0');
    const row = n => ({ id: id(n), author_id: 'peer', created_at: '2026-10-20T00:00:00Z',
        body: 'Text', author: { username: 'peer', display_name: 'Reader' } });
    const replies = Array.from({ length: 27 }, (_, index) => row(100 + index));
    const roots = Array.from({ length: 23 }, (_, index) => ({ ...row(23 - index),
        replies: index === 0 ? replies.slice(0, 21) : [] }));
    connect(app, {
        from(table) {
            let boundary;
            const isReply = table === 'comment_replies';
            const all = isReply ? replies : roots;
            return {
                select() { return this; }, eq() { return this; }, order() { return this; },
                or(filter) { boundary = filter.match(/id\.(?:lt|gt)\.([^)]*)\)$/)[1]; return this; },
                limit(size, options) {
                    if (options) return this;
                    return Promise.resolve({ count: all.length, data: all.filter(item =>
                        !boundary || (isReply ? item.id > boundary : item.id < boundary)).slice(0, size) });
                },
            };
        },
        rpc: async () => ({ data: [] }),
    });
    const { readCloudComments, readMoreCloudReplies } = app.exportsOf('src/storage/cloud-comments.js');
    const entity = { cloudOwnerId: 'peer', cloudClientId: 2 };
    const first = await readCloudComments(entity);
    assert.equal(first.items.length, 20);
    assert.equal(first.items[0].replies.length, 20);
    const moreReplies = await readMoreCloudReplies(entity, first.items[0]);
    assert.deepEqual(Array.from(moreReplies.items, item => item.id), replies.slice(20).map(item => item.id));
    assert.equal(moreReplies.nextCursor, null);
    const moreRoots = await readCloudComments(entity, null, first.nextCursor);
    assert.deepEqual(Array.from(moreRoots.items, item => item.id), roots.slice(20).map(item => item.id));
    assert.equal(moreRoots.nextCursor, null);
});
