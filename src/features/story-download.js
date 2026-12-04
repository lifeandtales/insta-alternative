const chunkSize = 1024 * 1024;

export async function downloadStoryFile(blob, signal, canSave) {
    const mime = blob.type.split(';')[0];
    const extension = { 'image/png': 'png', 'video/mp4': 'mp4', 'video/webm': 'webm' }[mime];
    if (!extension || !blob.size) throw new Error('The exported Story file is unavailable.');
    const name = `insta-story-${Date.now()}.${extension}`;
    const check = () => {
        if (signal.aborted || !canSave()) throw new DOMException('Export cancelled.', 'AbortError');
    };
    check();
    const bridge = window.InstaStoryDownloads;
    if (bridge) {
        const id = crypto.randomUUID();
        const send = value => new Promise((resolve, reject) => {
            const timer = setTimeout(() => finish(false), 20000);
            const abort = () => finish(false);
            function finish(ok) {
                clearTimeout(timer);
                signal.removeEventListener('abort', abort);
                bridge.onmessage = null;
                if (ok) resolve();
                else reject(new Error('Could not save the Story to your phone.'));
            }
            bridge.onmessage = ({ data }) => {
                if (data === `${id}:ok`) finish(true);
                if (data === `${id}:error`) finish(false);
            };
            signal.addEventListener('abort', abort, { once: true });
            try { check(); bridge.postMessage(value); } catch { finish(false); }
        });
        try {
            await send(JSON.stringify({ action: 'begin', id, name, mime, size: blob.size }));
            for (let offset = 0; offset < blob.size; offset += chunkSize) {
                const chunk = await blob.slice(offset, offset + chunkSize).arrayBuffer();
                check();
                await send(chunk);
            }
            check();
            await send(JSON.stringify({ action: 'finish', id }));
            return 'Saved to gallery.';
        } catch (error) {
            try { bridge.postMessage(JSON.stringify({ action: 'cancel', id })); } catch {}
            check();
            throw error;
        }
    }
    if (window.InstaStartup) throw new Error('Story gallery downloads require Android 10 or later and an updated Android System WebView.');

    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = name;
    document.body.append(link);
    try { link.click(); } finally {
        link.remove();
        setTimeout(() => URL.revokeObjectURL(url), 60000);
    }
    return 'Story download started.';
}
