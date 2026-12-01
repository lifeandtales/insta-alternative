import { state } from '../core/state.js';
import { getSupabaseClient } from './supabase.js';
import { cloudImageAuthorProjection, hydrateCloudImagePosts } from './image-posts.js';
import { cloudReelProjection, hydrateCloudReels } from './cloud-reels.js';
import { accountStorageKey, persistSavedItems } from './browser-storage.js';

const activeRows = 'item_key,updated_at';
export const cloudImageCollectionProjection = '*,' + cloudImageAuthorProjection + ',cloud_comments:image_post_comments(count),cloud_likes:image_post_likes(count),viewer_like:image_post_likes(user_id)';
let snapshotRequest = 0;
let collectionRequest = 0;
let subscribedOwner;
let savedChannel;
let namedCollections;
let namedRequest = 0;

export function cloudSavedKey(entity) {
    if (entity.cloudClientId && entity.cloudOwnerId) return `image:${entity.cloudOwnerId}:${entity.cloudClientId}`;
    if (entity.cloudContentId && entity.reel) return `reel:${entity.cloudContentId}`;
    return null;
}

export function isMediaSaved(type, entity) {
    const key = cloudSavedKey(entity);
    return key ? Boolean(state.cloudSavedKeys?.has(key)) : state.savedItems.has(`${type}:${entity.id}`);
}

export function cloudSavedEntities(type) {
    return state.cloudSavedMedia?.[type] || [];
}

export function savedEntityKey(type, entity) {
    return cloudSavedKey(entity) || type + ':' + entity.id;
}

function localCollections() {
    try { return JSON.parse(localStorage.getItem(accountStorageKey('insta-named-saves')) || '[]'); }
    catch { return []; }
}

export function getNamedCollections() {
    const owner = state.signedInAccountId;
    const collections = owner ? (namedCollections?.owner === owner ? namedCollections.items : []) : localCollections();
    return [...collections].sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }));
}

export async function loadNamedCollections() {
    const owner = state.signedInAccountId;
    if (!owner || state.offlinePreview) return;
    const request = ++namedRequest;
    const client = await getSupabaseClient();
    const items = [];
    const size = 100;
    for (let offset = 0; ; offset += size) {
        const { data, error } = await client.from('saved_collections').select('id,name,saved_collection_items(item_key)')
            .eq('user_id', owner).order('id').range(offset, offset + size - 1);
        if (error) throw error;
        if (owner !== state.signedInAccountId || request !== namedRequest) return;
        items.push(...data.map(row => ({ id: row.id, name: row.name, keys: row.saved_collection_items.map(item => item.item_key) })));
        if (data.length < size) break;
    }
    namedCollections = { owner, items };
}

export async function saveToNamedCollection({ id, name, type, entity }) {
    const owner = state.signedInAccountId;
    const key = entity && savedEntityKey(type, entity);
    if (owner) {
        if (entity && !cloudSavedKey(entity)) throw new Error('Publish this item before adding it to a collection.');
        const client = await getSupabaseClient();
        if (owner !== state.signedInAccountId) return false;
        const media = entity?.cloudContentId ? { target_reel: entity.cloudContentId }
            : entity ? { target_image_owner: entity.cloudOwnerId, target_image_id: entity.cloudClientId } : {};
        const { error } = await client.rpc('save_media_to_collection', { collection: id, name: name || null, ...media });
        if (error) throw error;
        if (owner !== state.signedInAccountId) return false;
        if (key) {
            snapshotRequest++;
            collectionRequest++;
            const savedKeys = state.cloudSavedKeys ||= new Set();
            if (!savedKeys.has(key)) (state.cloudSavedDates ||= new Map()).set(key, Date.now());
            savedKeys.add(key);
        }
        const items = getNamedCollections();
        const item = items.find(collection => collection.id === id);
        if (!item && name) items.push({ id, name, keys: key ? [key] : [] });
        if (item && key && !item.keys.includes(key)) item.keys = [...item.keys, key];
        namedRequest++;
        namedCollections = { owner, items };
    } else {
        const items = localCollections();
        const item = items.find(collection => collection.id === id);
        if (name && !item) {
            if (items.some(collection => collection.name.toLowerCase() === name.toLowerCase())) {
                throw Object.assign(new Error('This collection exists.'), { code: '23505' });
            }
            items.push({ id, name, keys: key ? [key] : [] });
        } else if (item && key && !item.keys.includes(key)) item.keys.push(key);
        localStorage.setItem(accountStorageKey('insta-named-saves'), JSON.stringify(items));
        if (key) { state.savedItems.add(key); persistSavedItems(); }
    }
    return true;
}

export function forgetCollectionMembership(key) {
    if (state.signedInAccountId) {
        if (namedCollections?.owner === state.signedInAccountId) {
            namedRequest++;
            for (const item of namedCollections.items) item.keys = item.keys.filter(value => value !== key);
        }
    } else {
        try {
            const items = localCollections();
            for (const item of items) item.keys = item.keys.filter(value => value !== key);
            localStorage.setItem(accountStorageKey('insta-named-saves'), JSON.stringify(items));
        } catch { /* The stored bookmark remains the source of truth. */ }
    }
}

export async function loadCloudSavedKeys() {
    const owner = state.signedInAccountId;
    if (!owner) return;
    const request = ++snapshotRequest;
    const client = await getSupabaseClient();
    const keys = new Set();
    const pageSize = 250;
    for (let offset = 0; ; offset += pageSize) {
        const { data, error } = await client.from('saved_items').select('item_key')
            .eq('user_id', owner).eq('is_saved', true).order('item_key').range(offset, offset + pageSize - 1);
        if (error?.code === 'PGRST205' || error?.code === '42P01') return;
        if (error) throw error;
        if (owner !== state.signedInAccountId || request !== snapshotRequest) return;
        for (const row of data) keys.add(row.item_key);
        if (data.length < pageSize) break;
    }
    state.cloudSavedKeys = keys;
}

export async function loadCloudSavedCollection() {
    const owner = state.signedInAccountId;
    if (!owner) return;
    const request = ++collectionRequest;
    const client = await getSupabaseClient();
    const columns = `${activeRows},image:image_posts(${cloudImageCollectionProjection}),reel:media_content(${cloudReelProjection})`;
    const entries = [];
    const pageSize = 50;
    for (let offset = 0; ; offset += pageSize) {
        const { data, error } = await client.from('saved_items').select(columns)
            .eq('user_id', owner).eq('is_saved', true).eq('image.viewer_like.user_id', owner)
            .order('updated_at', { ascending: false }).order('item_key').range(offset, offset + pageSize - 1);
        if (error?.code === 'PGRST205' || error?.code === '42P01') return;
        if (error) throw error;
        if (owner !== state.signedInAccountId || request !== collectionRequest) return;
        entries.push(...data);
        if (data.length < pageSize) break;
    }
    const [post, reel] = await Promise.all([
        hydrateCloudImagePosts(client, entries.flatMap(row => row.image ? [row.image] : []), owner),
        hydrateCloudReels(client, entries.flatMap(row => row.reel ? [row.reel] : []), owner)
    ]);
    if (owner !== state.signedInAccountId || request !== collectionRequest) return;
    state.cloudSavedMedia = { post, reel };
    state.cloudSavedDates = new Map(entries.map(row => [row.item_key, Date.parse(row.updated_at)]));
}

export async function setCloudSaved(entity, desired) {
    const owner = state.signedInAccountId;
    const key = cloudSavedKey(entity);
    const client = await getSupabaseClient();
    const { error } = await client.rpc('set_saved_media', entity.cloudContentId ? {
        desired, target_reel: entity.cloudContentId
    } : {
        desired, target_image_owner: entity.cloudOwnerId, target_image_id: entity.cloudClientId
    });
    if (error) throw error;
    if (owner !== state.signedInAccountId) return;
    snapshotRequest++;
    collectionRequest++;
    const keys = state.cloudSavedKeys ||= new Set();
    if (desired) keys.add(key);
    else {
        keys.delete(key);
        forgetCollectionMembership(key);
    }
}

export async function subscribeToSavedChanges(owner, refresh) {
    const client = await getSupabaseClient();
    if (owner !== state.signedInAccountId || subscribedOwner === owner || typeof client.channel !== 'function') return;
    if (savedChannel) await client.removeChannel(savedChannel);
    subscribedOwner = owner;
    const channel = client.channel('private-saves-' + owner);
    for (const event of ['INSERT', 'UPDATE']) {
        channel.on('postgres_changes', { event, schema: 'public', table: 'saved_items', filter: 'user_id=eq.' + owner }, () => {
            if (owner === state.signedInAccountId && !document.hidden) void refresh().catch(() => {});
        });
    }
    savedChannel = channel.subscribe();
}
