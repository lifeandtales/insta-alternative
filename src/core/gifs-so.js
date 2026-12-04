function httpsUrl(raw, isMedia = false) {
    if (typeof raw !== 'string' || raw.length > 2048) return null;
    try {
        const url = new URL(raw);
        if (url.protocol !== 'https:' || url.username || url.password || url.port) return null;
        if (isMedia && (url.hostname !== 'media.gifs.so' || !url.pathname.startsWith('/assets/'))) return null;
        return url.href;
    } catch {
        return null;
    }
}

const validDimension = value => Number.isInteger(value) && value > 0 && value <= 8192 ? value : null;

export function readGifsSoItem(value) {
    if (!value || typeof value.id !== 'string' || !value.id || value.id.length > 128) return null;
    const gifUrl = httpsUrl(value.gifUrl, true);
    const thumbnailUrl = httpsUrl(value.thumbnailUrl, true);
    return gifUrl && thumbnailUrl ? {
        id: value.id, gifUrl, thumbnailUrl, mp4Url: httpsUrl(value.mp4Url, true),
        width: validDimension(value.width),
        height: validDimension(value.height),
        title: typeof value.title === 'string' && value.title.trim() ? value.title.slice(0, 150) : 'Reaction GIF',
        sourceUrl: httpsUrl(value.sourceUrl),
    } : null;
}

export function readGifsSoSponsor(value) {
    const url = httpsUrl(value?.url);
    return url && typeof value.name === 'string' ? {
        url, name: value.name.slice(0, 60), description: String(value.description || '').slice(0, 160),
    } : null;
}
