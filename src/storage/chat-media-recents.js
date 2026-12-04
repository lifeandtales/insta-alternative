import { getChatSticker } from '../core/chat-stickers.js';
import { readGifsSoItem } from '../core/gifs-so.js';
import { accountStorageKey } from './browser-storage.js';

const cache = new Map();
const limit = 12;

export function readRecentChatMedia(owner) {
    if (!owner) return [];
    if (cache.has(owner)) return cache.get(owner);
    let recents = [];
    try {
        const saved = JSON.parse(localStorage.getItem(accountStorageKey('insta-chat-media-recents', owner)) || '[]');
        if (Array.isArray(saved)) recents = saved.slice(0, limit).flatMap(row => {
            const item = row?.kind === 'gif' ? readGifsSoItem(row)
                : row?.kind === 'sticker' ? getChatSticker(row.id) : null;
            return item ? [{ ...item, kind: row.kind }] : [];
        });
    } catch { /* Recents can still work for this session. */ }
    cache.set(owner, recents);
    return recents;
}

export function rememberRecentChatMedia(owner, item) {
    if (!owner) return;
    const recents = [item, ...readRecentChatMedia(owner).filter(row => row.id !== item.id || row.kind !== item.kind)].slice(0, limit);
    cache.set(owner, recents);
    try {
        localStorage.setItem(accountStorageKey('insta-chat-media-recents', owner), JSON.stringify(
            recents.map(row => row.kind === 'sticker' ? { id: row.id, kind: row.kind } : row)));
    } catch { /* Keep the in-memory Recents when local storage is unavailable. */ }
}
