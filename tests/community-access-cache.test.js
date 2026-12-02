import test from 'node:test';
import assert from 'node:assert/strict';
import { createCommunityAccessCache } from '../src/storage/community-access-cache.js';

test('Community reuses approved verification only for the same account and age scope', async () => {
    const cache = createCommunityAccessCache(); let calls = 0;
    const approved = { status: 'approved', range: 'adult' };
    const remote = async () => { calls++; return approved; };
    await cache.read('account-a', approved, remote);
    await cache.read('account-a', approved, remote);
    assert.equal(calls, 1);
    assert.equal(cache.has('account-b', approved), false);
    assert.equal(cache.has('account-a', { status: 'approved', range: '13_17' }), false);
    assert.equal(cache.has('account-a', { status: 'rejected' }), false);
    cache.clear(); assert.equal(cache.has('account-a', approved), false);
    await cache.read('account-a', approved, remote); assert.equal(calls, 2);
});

test('invalidation during a pending check does not restore cached access', async () => {
    const cache = createCommunityAccessCache(); let resolve;
    const approved = { status: 'approved', range: 'adult' };
    const pending = cache.read('account-a', null, () => new Promise(done => { resolve = done; }));
    cache.clear(); resolve(approved); await pending;
    assert.equal(cache.has('account-a', approved), false);
    await cache.read('account-a', null, async () => ({ status: 'rejected' }));
    assert.equal(cache.has('account-a', approved), false);
});
