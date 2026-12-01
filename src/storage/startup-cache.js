import { discoveryScope, state } from '../core/state.js';

const key = 'insta-startup-cache-v1';
const lifetime = 12 * 60 * 60 * 1000;
const imageLimit = 350000;
let photoRequest = 0;

function load(owner) {
    try {
        const cache = JSON.parse(localStorage.getItem(key));
        if (cache?.owner !== owner || cache.until <= Date.now()) return null;
        for (const [part, at] of Object.entries(cache.times || {})) {
            if (Date.now() - at > lifetime) delete cache[part];
        }
        return cache;
    } catch { return null; }
}

export function readStartupCache(owner) {
    const cache = load(owner);
    return cache && cache.scope === discoveryScope() ? cache : null;
}

export function readCachedIdentity(owner) {
    return load(owner)?.identity || null;
}

export function readCachedOwnAvatar(owner, path) {
    const avatar = owner && load(owner)?.ownAvatar;
    return avatar && (path === undefined || path === avatar.path) ? avatar.image : '';
}

export function saveCachedOwnAvatar(owner, path, image) {
    if (owner !== state.signedInAccountId) return;
    const valid = typeof image === 'string' && image.length <= 4 * Math.ceil(imageLimit / 3) + 30 &&
        /^data:image\/(?:jpeg|png|webp|gif);base64,/.test(image);
    saveStartupCache('ownAvatar', path && valid ? { path, image } : null);
}

export function cacheableImageData(file) {
    if (!file.size || file.size > imageLimit || !['image/jpeg', 'image/png', 'image/webp', 'image/gif'].includes(file.type)) {
        return Promise.resolve('');
    }
    return new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(reader.result);
        reader.onerror = reject;
        reader.readAsDataURL(file);
    });
}

export function readCachedHome(owner) {
    const cache = load(owner);
    const verification = cache?.identity?.verification;
    const scope = [verification?.status, verification?.range].join(':');
    return cache?.scope === scope ? cache.home || [] : [];
}

export function saveStartupCache(part, value) {
    const owner = state.signedInAccountId;
    if (!owner || state.offlinePreview || state.deletionRequestedAt) return;
    try {
        const cache = readStartupCache(owner) || { owner, scope: discoveryScope() };
        localStorage.setItem(key, JSON.stringify({ ...cache, [part]: value, times: { ...cache.times, [part]: Date.now() }, until: Date.now() + lifetime }));
    } catch { /* Caching is optional when device storage is full. */ }
}

export function clearStartupCache() {
    try { localStorage.removeItem(key); } catch {}
}

export function snapshotPosts(posts, limit) {
    return posts.slice(0, limit).map(post => ({
        id: post.id, handle: post.handle, user: post.user, caption: post.caption || '', location: post.location || '',
        createdAt: post.createdAt, likes: Number(post.likes) || 0, comments: Number(post.comments) || 0,
        avatar: '', public: true, commentItems: [], media: '', cachedPreview: true,
    }));
}

export async function cacheHomePhotos(items, canCache) {
    const owner = state.signedInAccountId, scope = discoveryScope();
    if (!owner || state.offlinePreview || navigator.connection?.saveData) return;
    const request = ++photoRequest;
    const selected = items.filter(canCache).slice(0, 3);
    const previous = new Map((readStartupCache(owner)?.home || []).map(post => [post.id, post]));
    const snapshots = snapshotPosts(selected, 3);
    const photoUrl = post => post.cover || (!post.videoUrl && post.media);
    for (const [index, post] of selected.entries()) {
        const url = photoUrl(post);
        const snapshot = snapshots[index];
        snapshot.photoKey = typeof url === 'string' ? url.split('?')[0] : '';
        const cached = previous.get(post.id);
        if (snapshot.photoKey && snapshot.photoKey === cached?.photoKey) snapshot.media = cached.media;
    }
    saveStartupCache('home', snapshots);
    for (const [index, post] of selected.entries()) {
        if (snapshots[index].media) continue;
        const url = photoUrl(post);
        if (!url?.startsWith('https:')) continue;
        try {
            const response = await fetch(url, { signal: AbortSignal.timeout(8000) });
            const size = Number(response.headers.get('content-length'));
            if (!response.ok || !size || size > imageLimit) continue;
            snapshots[index].media = await cacheableImageData(await response.blob());
            if (!snapshots[index].media) continue;
            if (request !== photoRequest || owner !== state.signedInAccountId || scope !== discoveryScope()) return;
            saveStartupCache('home', snapshots);
        } catch { /* Keep the post's text when its image is unavailable. */ }
    }
}

export function cacheInbox(conversations) {
    saveStartupCache('inbox', conversations.filter(chat => chat.cloudId && chat.cloudHasMessages && !chat.isGroup)
        .slice(0, 30).map(({ handle, user, cloudId, peerId, lastActivity, unreadCount, pinned, muted }) =>
            ({ handle, user, cloudId, peerId, lastActivity,
                unreadCount, pinned, muted, cloudHasMessages: true, messages: [] })));
}

export function cacheRecentChat(chat) {
    if (chat.isGroup) return;
    const previous = { ...readStartupCache(state.signedInAccountId)?.chats };
    delete previous[chat.cloudId];
    if (chat.chatTimerEnabled || chat.cloudCanSend === false) { saveStartupCache('chats', previous); return; }
    const messages = chat.messages.slice(-20).filter(message => message.type === 'text' &&
        !Number.isFinite(message.expiresAt) && !Number.isFinite(message.serverExpiresAt))
        .map(({ id, type, text, from, sentAt }) => ({ id, type, text: text.slice(0, 4000), from, sentAt }));
    const entries = Object.entries({ ...previous, [chat.cloudId]: messages }).slice(-5);
    saveStartupCache('chats', Object.fromEntries(entries));
}
