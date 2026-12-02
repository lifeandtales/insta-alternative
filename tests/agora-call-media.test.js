import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';

async function harness(kind = 'video') {
    const calls = [];
    const listeners = new Map();
    const track = media => ({
        enabled: true,
        getMediaStreamTrack: () => ({ kind: media }),
        async setEnabled(enabled) { this.enabled = enabled; calls.push(`toggle:${media}:${enabled}`); },
        stop: () => calls.push(`stop:${media}`),
        close: () => calls.push(`close:${media}`),
    });
    const client = {
        on: (name, listener) => listeners.set(name, listener),
        removeAllListeners: () => listeners.clear(),
        join: async (...args) => { calls.push(['join', ...args]); },
        publish: async tracks => { calls.push(['publish', tracks.length]); },
        subscribe: async () => { calls.push('subscribe'); },
        renewToken: async value => { calls.push(['renew', value]); },
        leave: async () => { calls.push('leave'); },
    };
    const context = vm.createContext({
        MediaStream: class { constructor(tracks) { this.tracks = tracks; } },
        AgoraRTC: {
            createClient: () => client,
            createMicrophoneAudioTrack: async () => track('audio'),
            createCameraVideoTrack: async () => track('video'),
        },
    });
    const supabase = new vm.SyntheticModule(['getSupabaseClient'], function () {
        this.setExport('getSupabaseClient', async () => ({ functions: { invoke: async (_, args) => {
            calls.push(['credential', args.body.callType, args.body.callId]);
            return { data: { appId: 'app', channel: 'direct_room', token: 'signed-token', uid: 'signed-user' } };
        } } }));
    }, { context });
    const source = await readFile(new URL('../src/features/agora-call-media.js', import.meta.url), 'utf8');
    const module = new vm.SourceTextModule(source, { context });
    await module.link(() => supabase); await module.evaluate();
    const events = [];
    const session = await module.namespace.createAgoraCallMedia({ type: 'direct', id: 'room', kind,
        onRemote: entry => events.push(['remote', entry.uid, Boolean(entry.audio), Boolean(entry.video)]),
        onLeave: uid => events.push(['leave', uid]),
        onState: status => events.push(['state', status]),
    });
    return { calls, listeners, session, events };
}

test('Agora video call requests token, joins one channel, publishes camera and microphone, and releases both', async () => {
    const { calls, session } = await harness();
    assert.deepEqual(calls[0], ['credential', 'direct', 'room']);
    assert.deepEqual(calls[1], ['join', 'app', 'direct_room', 'signed-token', 'signed-user']);
    assert.deepEqual(calls[2], ['publish', 2]);
    assert.equal(session.stream.tracks.length, 2);
    assert.equal(await session.toggle('audio'), false);
    assert.ok(calls.includes('toggle:audio:false'));
    await session.close();
    assert.ok(calls.includes('stop:audio'));
    assert.ok(calls.includes('stop:video'));
    assert.ok(calls.includes('leave'));
});

test('Agora voice call publishes microphone only, subscribes to remote media and renews token', async () => {
    const { calls, listeners, session, events } = await harness('voice');
    assert.deepEqual(calls[2], ['publish', 1]);
    await listeners.get('user-published')({ uid: 'peer', audioTrack: { getMediaStreamTrack() {} } }, 'audio');
    assert.deepEqual(events[0], ['remote', 'peer', true, false]);
    await listeners.get('token-privilege-will-expire')();
    assert.deepEqual(calls.at(-1), ['renew', 'signed-token']);
    listeners.get('user-left')({ uid: 'peer' });
    assert.deepEqual(events.at(-1), ['leave', 'peer']);
    await session.close();
});
