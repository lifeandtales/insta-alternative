import assert from 'node:assert/strict';
import test from 'node:test';
import { loadApp } from './helpers/app-harness.js';

test('startup cache is scoped to the account and verification group and retains only recent ordinary chat text', async () => {
    const app = await loadApp();
    const { state } = app.exportsOf('src/core/state.js');
    const { cacheRecentChat, readStartupCache, saveStartupCache } = app.exportsOf('src/storage/startup-cache.js');
    state.signedInAccountId = 'one';
    state.ageVerification = { status: 'approved', range: 'adult' };
    saveStartupCache('home', []);
    const chat = {
        cloudId: 'chat',
        messages: Array.from({ length: 25 }, (_, i) => ({ id: i, type: 'text', text: 'Message ' + i })),
    };
    chat.messages[23].serverExpiresAt = 10;
    chat.messages[24].type = 'attachment';
    cacheRecentChat(chat);
    const cached = readStartupCache('one').chats.chat;
    assert.equal(cached.length, 18);
    assert.equal(cached[0].id, 5);
    assert.equal(cached.at(-1).id, 22);
    assert.equal(readStartupCache('another'), null);
    chat.chatTimerEnabled = true;
    cacheRecentChat(chat);
    assert.equal(readStartupCache('one').chats.chat, undefined);
    state.ageVerification = { status: 'approved', range: '13_17' };
    assert.equal(readStartupCache('one'), null);
});

test('initial Reel warm-up uses at most five tiles without starting playback', async () => {
    const app = await loadApp();
    const { prepareInitialReels } = app.exportsOf('src/media/reel-prefetch.js');
    const videos = Array.from({ length: 7 }, () => ({
        paused: true, preload: 'none', readyState: 0, loads: 0,
        load() { this.loads++; }, play() { assert.fail('Warm-up must not play'); },
    }));
    const feed = { querySelectorAll: () => videos.map(video => ({ querySelector: () => video })) };
    prepareInitialReels(feed, video => video !== videos[1], {});
    assert.deepEqual(videos.map(video => video.loads), [1, 0, 1, 1, 1, 0, 0]);
    prepareInitialReels(feed, () => true, { navigator: { connection: { saveData: true } } });
    assert.equal(videos[1].loads, 0);
});

test('Android can read an account-scoped Home snapshot before the remote session resolves', async () => {
    const app = await loadApp();
    const { state } = app.exportsOf('src/core/state.js');
    const { readCachedHome, saveStartupCache } = app.exportsOf('src/storage/startup-cache.js');
    state.signedInAccountId = 'viewer';
    state.ageVerification = { status: 'approved', range: 'adult' };
    saveStartupCache('identity', { verification: state.ageVerification });
    saveStartupCache('home', [{ id: 1, cachedPreview: true, media: 'data:image/png;base64,fixture' }]);
    state.signedInAccountId = null;
    state.ageVerification = null;
    assert.equal(readCachedHome('viewer')[0].id, 1);
    assert.equal(readCachedHome('other').length, 0);
});

test('the saved avatar is local, account-scoped and replaced or cleared with the profile photo', async () => {
    const app = await loadApp();
    const { state } = app.exportsOf('src/core/state.js');
    const { readCachedOwnAvatar, saveCachedOwnAvatar } = app.exportsOf('src/storage/startup-cache.js');
    const jpeg = 'data:image/jpeg;base64,ZmFrZQ==';
    state.signedInAccountId = 'one';
    saveCachedOwnAvatar('one', 'one/first.jpg', jpeg);
    assert.equal(readCachedOwnAvatar('one', 'one/first.jpg'), jpeg);
    assert.equal(readCachedOwnAvatar('one', 'one/next.jpg'), '');
    assert.equal(readCachedOwnAvatar('two'), '');
    saveCachedOwnAvatar('two', 'two/first.jpg', jpeg);
    assert.equal(readCachedOwnAvatar('one'), jpeg);
    saveCachedOwnAvatar('one', 'one/next.jpg', 'https://example.test/next.jpg');
    assert.equal(readCachedOwnAvatar('one'), '');
    saveCachedOwnAvatar('one', 'one/next.jpg', jpeg);
    saveCachedOwnAvatar('one', null, '');
    assert.equal(readCachedOwnAvatar('one'), '');
});
