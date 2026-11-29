import { saveStartupCache, snapshotPosts } from './startup-cache.js';
import { discoveryScope, state } from '../core/state.js';
import { hydrateCloudImagePosts } from './image-posts.js';
import { getSupabaseClient } from './supabase.js';

// This snapshot is separate from the Home, Profile and Messages collections.
export function getExploreMedia() {
    const feed = state.exploreMedia;
    return feed?.owner === state.signedInAccountId && feed?.age === discoveryScope() ? feed : null;
}

export async function refreshExploreMedia(onChange) {
    const owner = state.signedInAccountId;
    if (!owner) return;
    const feed = { owner, age: discoveryScope(), status: 'loading', storyStatus: 'loading', posts: [], stories: [] };
    state.exploreMedia = feed;
    const current = () => getExploreMedia() === feed;
    onChange();
    const load = async (rpc, key, status, hydrate) => {
        try {
            const client = await getSupabaseClient();
            if (!current()) return;
            const { data, error } = await client.rpc(rpc);
            if (error || !Array.isArray(data)) throw error || new Error('Invalid discovery response');
            if (!current()) return;
            const items = await hydrate(client, data, owner);
            if (!current()) return;
            feed[key] = items;
            feed[status] = 'ready';
            if (key === 'posts') saveStartupCache('explore', snapshotPosts(items.filter(item => item.public && !item.sensitive && item.audience !== 'adult'), 12));
        } catch {
            if (!current()) return;
            feed[status] = 'error';
        }
        onChange();
    };
    await Promise.all([
        load('explore_image_posts', 'posts', 'status', hydrateCloudImagePosts),
    ]);
}
