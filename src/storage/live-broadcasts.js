import { liveBroadcastMode } from '../core/live-config.js';
import { getSupabaseClient } from './supabase.js';
import { cloudAvatarUrls } from './cloud-avatars.js';
import { state } from '../core/state.js';
import { DEFAULT_AVATAR } from '../core/social.js';
let pending;
const profileLiveCache = new Map();
const profileLivePending = new Map();
const profileLiveKey = (owner, hostId) => `${owner}:${hostId}`;

export function profileLiveBroadcastFor(hostId) {
    const owner = state.signedInAccountId;
    if (!owner || !hostId) return null;
    const cached = profileLiveCache.get(profileLiveKey(owner, hostId));
    return cached && Date.parse(cached.row?.expires_at) > Date.now() ? cached.row : null;
}

export async function loadProfileLiveBroadcast(hostId) {
    const owner = state.signedInAccountId;
    if (!owner || !hostId) return null;
    const key = profileLiveKey(owner, hostId), cached = profileLiveCache.get(key);
    if (cached && Date.now() - cached.checkedAt < 10000) return cached.row;
    if (profileLivePending.has(key)) return profileLivePending.get(key);
    const promise = (async () => {
        const client = await getSupabaseClient();
        const { data, error } = await client.from('live_broadcasts').select('id,host_id,started_at,expires_at')
            .eq('host_id', hostId).eq('status', 'live').gt('expires_at', new Date().toISOString())
            .order('started_at', { ascending: false }).limit(1).maybeSingle();
        if (error) throw error;
        if (owner !== state.signedInAccountId) return null;
        const previous = profileLiveCache.get(key)?.row;
        const row = data && Date.parse(data.expires_at) > Date.now() ? data : null;
        profileLiveCache.set(key, { checkedAt: Date.now(), row });
        if (previous?.id !== row?.id || previous?.expires_at !== row?.expires_at)
            window.dispatchEvent(new Event('live-broadcasts-updated'));
        return row;
    })().finally(() => { if (profileLivePending.get(key) === promise) profileLivePending.delete(key); });
    profileLivePending.set(key, promise);
    return promise;
}

export function activeLiveBroadcasts() {
    if (liveBroadcastMode === 'preview') return [];
    return state.liveDataOwner === state.signedInAccountId ? (state.liveBroadcasts || []).filter(row => Date.parse(row.expires_at) > Date.now()) : [];
}
export function liveNotifications() {
    if (liveBroadcastMode === 'preview') return [];
    return state.liveDataOwner === state.signedInAccountId ? state.liveNotices || [] : [];
}
export function liveInviteNotifications() {
    if (liveBroadcastMode === 'preview') return [];
    return state.liveInvitesOwner === state.signedInAccountId ? state.liveInvites || [] : [];
}
export async function loadLiveData() {
    const owner = state.signedInAccountId;
    if (liveBroadcastMode === 'preview') {
        state.liveBroadcasts = []; state.liveNotices = []; state.liveInvites = []; state.liveInvitesOwner = owner || null; state.liveDataOwner = owner || null;
        return;
    }
    if (!owner) { state.liveBroadcasts = []; state.liveNotices = []; state.liveInvites = []; state.liveInvitesOwner = null; state.liveDataOwner = null; return; }
    if (pending?.owner === owner) return pending.promise;
    const promise = (async () => {
        const client = await getSupabaseClient();
        const [feed, notices, invites] = await Promise.all([
            client.rpc('followed_live_broadcasts'), client.rpc('live_broadcast_notifications'),
            client.from('live_broadcast_invites').select('id,broadcast_id,status,created_at,expires_at,host:profiles!live_broadcast_invites_host_id_fkey(username,display_name)').eq('invitee_id', owner).order('created_at', { ascending: false }).limit(30),
        ]);
        if (feed.error || notices.error || invites.error) throw feed.error || notices.error || invites.error;
        const avatars = await cloudAvatarUrls(client, (feed.data || []).map(row => row.avatar_path));
        if (state.signedInAccountId !== owner) return;
        state.liveDataOwner = owner;
        state.liveBroadcasts = (feed.data || []).map(row => ({ ...row, avatar: avatars.get(row.avatar_path) || DEFAULT_AVATAR }));
        state.liveNotices = notices.data || [];
        state.liveInvites = invites.data || []; state.liveInvitesOwner = owner;
        window.dispatchEvent(new Event('live-broadcasts-updated'));
    })().finally(() => { if (pending?.promise === promise) pending = null; });
    pending = { owner, promise };
    return promise;
}
export async function markLiveNoticesRead() {
    const owner = state.signedInAccountId;
    const ids = liveNotifications().filter(row => !row.read_at).map(row => row.broadcast_id);
    if (!owner || !ids.length) return;
    const time = new Date().toISOString(), client = await getSupabaseClient();
    const { error } = await client.from('live_broadcast_notices').update({ read_at: time }).eq('recipient_id', owner).in('broadcast_id', ids);
    if (error) throw error;
    if (state.signedInAccountId !== owner) return;
    for (const row of state.liveNotices || []) if (ids.includes(row.broadcast_id)) row.read_at = time;
}
