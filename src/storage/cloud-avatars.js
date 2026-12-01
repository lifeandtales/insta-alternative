import { mediaBucket } from './s3-media-access.js';
import { getSupabaseClient } from './supabase.js';

import { state } from '../core/state.js';
import { cacheableImageData } from './startup-cache.js';

const avatarCaches = new WeakMap();

function cacheFor(client) {
    const owner = state.signedInAccountId;
    let cache = avatarCaches.get(client);
    if (!cache || cache.owner !== owner) {
        cache = { owner, urls: new Map(), pending: new Map() };
        avatarCaches.set(client, cache);
    }
    return cache;
}

export async function cloudAvatarUrls(client, paths) {
    const cache = cacheFor(client);
    const unique = [...new Set(paths.filter(Boolean))];
    const now = Date.now();
    for (const [path, item] of cache.urls) if (item.expires <= now) cache.urls.delete(path);
    const missing = unique.filter(path => !cache.urls.has(path) && !cache.pending.has(path));
    if (missing.length) {
        const request = Promise.resolve().then(async () => {
            const { data } = await mediaBucket(client, 'avatars').createSignedUrls(missing, 300);
            if (state.signedInAccountId !== cache.owner || avatarCaches.get(client) !== cache) return;
            for (const item of data || []) {
                if (item.signedUrl) cache.urls.set(item.path, { url: item.signedUrl, expires: now + 240000 });
            }
        }).catch(() => {}).finally(() => {
            for (const path of missing) cache.pending.delete(path);
        });
        for (const path of missing) cache.pending.set(path, request);
    }
    await Promise.all(new Set(unique.map(path => cache.pending.get(path)).filter(Boolean)));
    if (state.signedInAccountId !== cache.owner || avatarCaches.get(client) !== cache) return new Map();
    return new Map(unique.map(path => [path, cache.urls.get(path)?.url]));
}

export async function saveCloudAvatar(ownerId, image) {
    const client = await getSupabaseClient();
    const bucket = mediaBucket(client, 'avatars');
    const { data: profile, error: lookupError } = await client.from('profiles').select('avatar_path')
        .eq('id', ownerId).single();
    if (lookupError) throw lookupError;
    const path = image ? `${ownerId}/${crypto.randomUUID()}.jpg` : null;
    if (image) {
        const { error } = await bucket.upload(path, image, { contentType: 'image/jpeg' });
        if (error) throw error;
    }
    const { error } = await client.from('profiles').update({ avatar_path: path })
        .eq('id', ownerId).select('id').single();
    if (error) {
        // A network failure may occur after the update commits. Keep the object for a later retry.
        if (path && error.code && !error.code.startsWith('PGRST0')) await bucket.remove([path]).catch(() => {});
        throw error;
    }
    if (profile.avatar_path && profile.avatar_path !== path) {
        cacheFor(client).urls.delete(profile.avatar_path);
        await bucket.remove([profile.avatar_path]).catch(() => {});
    }
    return path;
}

export async function readCloudAvatar(path) {
    if (!path) return '';
    const client = await getSupabaseClient();
    return (await cloudAvatarUrls(client, [path])).get(path) || '';
}

export async function readOwnCloudAvatar(path) {
    const url = await readCloudAvatar(path);
    if (!url) return '';
    try {
        const response = await fetch(url, { signal: AbortSignal.timeout(8000) });
        if (response.ok) return await cacheableImageData(await response.blob()) || url;
    } catch { /* The signed URL can still be displayed if the request cannot be cached. */ }
    return url;
}
