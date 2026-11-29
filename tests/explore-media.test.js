import assert from 'node:assert/strict';
import test from 'node:test';
import { loadApp } from './helpers/app-harness.js';

test('Explore posts and place search use only the authorized public discovery response', async () => {
    const app = await loadApp();
    const { state } = app.exportsOf('src/core/state.js');
    const { posts } = app.exportsOf('src/data/sample-data.js');
    const { setView, refreshConnectedView } = app.exportsOf('src/core/navigation.js');
    const { getHashtagResults, getPublicHashtags, renderExploreSearchResults } = app.exportsOf('src/features/explore.js');
    const { findEntity } = app.exportsOf('src/data/entities.js');

    const now = app.context.Date.now();
    state.signedInAccountId = 'viewer';
    state.ageVerification = { status: 'approved', range: '13_17' };
    posts.push({ ...posts[0], id: 800, public: true, caption: '#excluded', location: 'OutsidePlace' });
    state.stories = [];
    const post = {
        owner_id: 'author', client_id: 2, author: { username: 'cohortauthor', display_name: 'Cohort Author', is_private: false },
        caption: '#shown', location: 'InsidePlace', is_public: true, created_at: new Date(now).toISOString(),
        cover_index: 0, items: [{ path: 'author/test/photo', settings: { type: 'image' } }], tags: [],
    };
    const story = {
        id: 'cohort-story', owner_id: 'author', username: 'cohortauthor', display_name: 'Cohort Author',
        caption: '#shown', audience: 'public', publish_at: new Date(now - 1000).toISOString(),
        expires_at: new Date(now + 60000).toISOString(), mime_type: 'image/png', object_path: 'author/test/story',
    };
    const signed = [];
    let unavailable = false;
    let holdPosts = null;
    const client = {
        rpc(name) {
            if (name === 'explore_image_posts') {
                if (holdPosts) return holdPosts;
                return Promise.resolve(unavailable ? { error: { code: 'PGRST202' } } : { data: [post] });
            }
            if (name === 'explore_hashtag_stories') return Promise.resolve(unavailable ? { error: { code: 'PGRST202' } } : { data: [story] });
            if (name === 'search_social_people') return { abortSignal: async () => ({ data: [] }) };
            return Promise.resolve({ data: { posts: [] } });
        },
        functions: { async invoke(name, { body }) {
            assert.equal(name, 'media-storage');
            assert.equal(body.action, 'read');
            return { data: { legacy: body.paths, urls: [] } };
        } },
        from(table) { assert.fail(`Unexpected direct table read ${table}`); },
        storage: { from: () => ({ async createSignedUrls(paths) {
            signed.push(...paths);
            return { data: paths.map(path => ({ path, signedUrl: 'https://test.invalid/' + path })) };
        } }) },
    };
    const create = app.document.createElement;
    app.document.createElement = tag => Object.assign(create(tag), { remove() {} });
    app.document.head = { append: script => script.onload() };
    app.context.window.supabase = { createClient: () => client };
    app.context.AbortController = AbortController;

    setView('explore');
    assert.match(app.element('#explore-grid').innerHTML, /Loading Explore/);
    await refreshConnectedView('explore');
    assert.deepEqual(signed.sort(), ['author/test/photo']);
    assert.match(app.element('#explore-grid').innerHTML, /Cohort Author/);
    assert.ok(findEntity('post', state.activeExplorePosts[0].id));
    assert.deepEqual(Array.from(getPublicHashtags(), tag => tag.name), ['shown']);
    assert.equal(getHashtagResults('shown').stories.length, 0);

    const input = app.element('.search-wrap input');
    const results = app.element('#explore-search-results');
    input.value = 'place';
    renderExploreSearchResults();
    assert.match(results.innerHTML, /InsidePlace/);
    assert.doesNotMatch(results.innerHTML, /OutsidePlace/);
    input.value = '';

    unavailable = true;
    await refreshConnectedView('explore');
    assert.match(app.element('#explore-grid').innerHTML, /Could not load Explore posts/);
    assert.doesNotMatch(app.element('#explore-grid').innerHTML, /Cohort Author/);
    assert.equal(getHashtagResults('shown').stories.length, 0);

    let deliver;
    holdPosts = new Promise(resolve => { deliver = resolve; });
    const stale = refreshConnectedView('explore');
    await new Promise(resolve => setImmediate(resolve));
    state.ageVerification = { status: 'approved', range: 'adult' };
    deliver({ data: [post] });
    await stale;
    assert.equal(getHashtagResults('shown').posts.length, 0);
    assert.deepEqual(signed.sort(), ['author/test/photo']);
});
