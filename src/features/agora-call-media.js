import { getSupabaseClient } from '../storage/supabase.js';

let sdkPromise;
function agoraSdk() {
    if (globalThis.AgoraRTC) return Promise.resolve(globalThis.AgoraRTC);
    sdkPromise ||= new Promise((resolve, reject) => {
        const script = document.createElement('script');
        script.src = './src/vendor/agora-rtc-4.24.2.js';
        script.onload = () => globalThis.AgoraRTC ? resolve(globalThis.AgoraRTC) : reject(new Error('Agora SDK unavailable'));
        script.onerror = () => reject(new Error('Agora SDK failed to load'));
        document.head.append(script);
    });
    return sdkPromise;
}

async function credential(type, id) {
    const supabase = await getSupabaseClient();
    const { data, error } = await supabase.functions.invoke('agora-call-token', {
        body: { callType: type, callId: id },
    });
    if (error || !data?.token || !data?.appId || !data?.channel || !data?.uid) {
        throw new Error('Could not authorize the call');
    }
    return data;
}

export async function createAgoraCallMedia({ type, id, kind, onRemote, onLeave, onState }) {
    const sdk = await agoraSdk();
    const client = sdk.createClient({ mode: 'rtc', codec: 'vp8' });
    let alive = true;
    let joined = false;
    let audio;
    let video;
    const peers = new Map();
    const refreshToken = async () => {
        if (!alive) return;
        try {
            const fresh = await credential(type, id);
            if (alive && joined) await client.renewToken(fresh.token);
        } catch { if (alive) onState?.('Reconnecting…'); }
    };
    client.on('token-privilege-will-expire', refreshToken);
    client.on('token-privilege-did-expire', refreshToken);
    client.on('connection-state-change', state => { if (alive) onState?.(state); });
    client.on('user-published', async (user, mediaType) => {
        if (!alive) return;
        try {
            await client.subscribe(user, mediaType);
            if (!alive) return;
            const entry = peers.get(user.uid) || { uid: user.uid };
            entry[mediaType] = mediaType === 'video' ? user.videoTrack : user.audioTrack;
            peers.set(user.uid, entry);
            onRemote?.(entry);
        } catch { if (alive) onState?.('Reconnecting…'); }
    });
    client.on('user-unpublished', (user, mediaType) => {
        const entry = peers.get(user.uid);
        if (!entry) return;
        delete entry[mediaType];
        if (!entry.audio && !entry.video) peers.delete(user.uid);
        onRemote?.(entry);
    });
    client.on('user-left', user => {
        peers.delete(user.uid);
        onLeave?.(user.uid);
    });
    const api = {
        get stream() {
            const tracks = [audio?.getMediaStreamTrack(), video?.getMediaStreamTrack()].filter(Boolean);
            return tracks.length ? new MediaStream(tracks) : null;
        },
        get peers() { return peers; },
        async toggle(mediaType) {
            const track = mediaType === 'video' ? video : audio;
            if (!track) return false;
            const enabled = !track.enabled;
            await track.setEnabled(enabled);
            return enabled;
        },
        async close() {
            if (!alive) return;
            alive = false;
            client.removeAllListeners();
            audio?.stop(); audio?.close();
            video?.stop(); video?.close();
            if (joined) await client.leave().catch(() => {});
            peers.clear();
        },
    };
    try {
        const auth = await credential(type, id);
        if (!alive) return api;
        audio = await sdk.createMicrophoneAudioTrack();
        if (kind === 'video') video = await sdk.createCameraVideoTrack();
        if (!alive) return api;
        await client.join(auth.appId, auth.channel, auth.token, auth.uid);
        joined = true;
        if (!alive) return api;
        await client.publish([audio, video].filter(Boolean));
        return api;
    } catch (error) {
        await api.close();
        throw error;
    }
}
