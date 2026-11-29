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
