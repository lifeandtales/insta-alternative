import { state } from '../core/state.js';
import { getSupabaseClient } from './supabase.js';
import { mediaBucket } from './s3-media-access.js';
import { avatarLookup, rememberCloudPerson } from '../features/cloud-people.js';
import { DEFAULT_AVATAR } from '../core/social.js';

export const communityVerified = () => Boolean(state.signedInAccountId && !state.deletionRequestedAt &&
    state.ageVerification?.status === 'approved' && ['13_17', 'adult'].includes(state.ageVerification.range));

export async function hydrateCommunityRows(client, rows) {
    const owner = state.signedInAccountId;
    const scope = state.ageVerification?.range;
    const current = () => owner === state.signedInAccountId && scope === state.ageVerification?.range;
    const profiles = rows.flatMap(row => [row, ...(row.comment_preview || [])]);
    const avatars = await avatarLookup(client, profiles);
    if (!current()) return [];
    for (const profile of profiles) rememberCloudPerson({ ...profile, id: profile.author_id }, avatars);
    const urls = new Map();
    for (const ns of new Set(rows.filter(row => row.object_path).map(row => row.media_namespace || 'community-media'))) {
        const paths = rows.filter(row => (row.media_namespace || 'community-media') === ns && row.object_path).map(row => row.object_path);
        const bucket = ns === 'community-media' ? client.storage.from(ns) : mediaBucket(client, ns);
        const response = await bucket.createSignedUrls([...new Set(paths)], 300);
        if (!current()) return [];
        if (response.error) throw response.error;
        for (const asset of response.data || []) if (asset.signedUrl) urls.set(ns + ':' + asset.path, asset.signedUrl);
    }
    return rows.map(row => ({ ...row, avatar: avatars.get(row.avatar_path) || DEFAULT_AVATAR,
        url: urls.get((row.media_namespace || 'community-media') + ':' + row.object_path),
        comment_preview: (row.comment_preview || []).map(c => ({ ...c, avatar: avatars.get(c.avatar_path) || DEFAULT_AVATAR })) }));
}

const shareCache = new Map();
let cacheScope;
export function sharedCommunityPost(id, onReady) {
    const scope = [state.signedInAccountId, state.ageVerification?.status, state.ageVerification?.range].join(':');
    if (cacheScope !== scope) { shareCache.clear(); cacheScope = scope; }
    if (!communityVerified()) return { unavailable: true, verification: true };
    const cached = shareCache.get(id);
    if (cached && cached.expires > Date.now()) return cached.value;
    if (cached?.pending) return null;
    shareCache.set(id, { pending: true });
    void (async () => {
        let value;
        try {
            const client = await getSupabaseClient();
            if (cacheScope !== scope) return;
            const result = await client.rpc('community_posts_page', { target_id: id });
            if (result.error) throw result.error;
            const rows = await hydrateCommunityRows(client, result.data || []);
            value = rows[0] || { unavailable: true };
        } catch { value = { unavailable: true }; }
        if (cacheScope !== scope || scope !== [state.signedInAccountId, state.ageVerification?.status, state.ageVerification?.range].join(':')) return;
        shareCache.set(id, { value, expires: Date.now() + (value.unavailable ? 15000 : 60000) });
        onReady?.();
    })();
    return null;
}
