import { saveStartupCache, snapshotPosts } from './startup-cache.js';
import { discoveryScope, state } from '../core/state.js';
import { hydrateCloudImagePosts } from './image-posts.js';
import { getSupabaseClient } from './supabase.js';

// This snapshot is separate from the Home, Profile and Messages collections.
export function getExploreMedia() {
    const feed = state.exploreMedia;
    return feed?.owner === state.signedInAccountId && feed?.age === discoveryScope() ? feed : null;
}

const PAGE_SIZE = 20;

async function readExplorePage(client, cursor) {
    const result = await client.rpc('explore_image_posts_page', {
        before_time: cursor?.created_at ?? null, before_owner: cursor?.owner_id ?? null,
        before_id: cursor?.client_id ?? null,
    });
    if (!cursor && (['PGRST202', '42883'].includes(result.error?.code) ||
        (!result.error && !Array.isArray(result.data)))) {
        return { ...await client.rpc('explore_image_posts'), legacy: true };
    }
    return result;
}

function exploreCursor(result) {
    return !result.legacy && result.data.length > PAGE_SIZE ? result.data[PAGE_SIZE - 1] : null;
}

export function loadMoreExplorePosts() {
    const feed = getExploreMedia();
    if (!feed?.cursor || feed.status === 'loading') return Promise.resolve();
    if (feed.pending) return feed.pending;
    feed.pending = (async () => {
        const client = await getSupabaseClient();
        const result = await readExplorePage(client, feed.cursor);
        if (result.error || !Array.isArray(result.data)) throw result.error || new Error('Invalid discovery response');
        if (getExploreMedia() !== feed) return;
        const items = await hydrateCloudImagePosts(client, result.data.slice(0, PAGE_SIZE), feed.owner);
        if (getExploreMedia() !== feed) return;
        const known = new Set(feed.posts.map(item => item.id));
        feed.posts.push(...items.filter(item => !known.has(item.id)));
        feed.cursor = exploreCursor(result);
    })().finally(() => { feed.pending = null; });
    return feed.pending;
}

export async function refreshExploreMedia(onChange) {
    const owner = state.signedInAccountId;
    if (!owner) return;
    const previous = getExploreMedia();
    const feed = { owner, age: discoveryScope(), status: 'loading', storyStatus: 'loading', posts: previous?.posts || [], stories: previous?.stories || [], cursor: previous?.cursor || null };
    state.exploreMedia = feed;
    const current = () => getExploreMedia() === feed;
    onChange();
    const load = async (rpc, key, status, hydrate) => {
        try {
            const client = await getSupabaseClient();
            if (!current()) return;
            const result = key === 'posts' ? await readExplorePage(client) : await client.rpc(rpc);
            if (result.error || !Array.isArray(result.data)) throw result.error || new Error('Invalid discovery response');
            if (!current()) return;
            const rows = key === 'posts' && !result.legacy ? result.data.slice(0, PAGE_SIZE) : result.data;
            const items = await hydrate(client, rows, owner);
            if (!current()) return;
            feed[key] = items;
            feed[status] = 'ready';
            if (key === 'posts') {
                feed.cursor = exploreCursor(result);
                saveStartupCache('explore', snapshotPosts(items.filter(item => item.public && !item.sensitive && item.audience !== 'adult'), 12));
            }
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
