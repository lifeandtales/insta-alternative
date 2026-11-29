const requests = new Map();
let bridge;

export async function downloadCommunityAttachment(url, name, mime) {
    const native = window.InstaCommunityDownloads;
    if (native?.postMessage) {
        if (bridge !== native) {
            bridge = native;
            native.onmessage = event => {
                let result;
                try { result = JSON.parse(event.data); } catch { return; }
                const pending = requests.get(result.id); if (!pending) return;
                requests.delete(result.id); clearTimeout(pending.timer);
                if (result.ok) pending.resolve(); else pending.reject(new Error('Could not start this download.'));
            };
        }
        return new Promise((resolve,reject) => {
            const id = crypto.randomUUID();
            const timer = setTimeout(() => { requests.delete(id); reject(new Error('Download request timed out.')); },30000);
            requests.set(id,{resolve,reject,timer});
            try { native.postMessage(JSON.stringify({action:'download',id,url,name,mime})); }
            catch(error) { clearTimeout(timer); requests.delete(id); reject(error); }
        });
    }
    const response = await fetch(url);
    if (!response.ok) throw new Error('Download unavailable');
    const blob = await response.blob(), local = URL.createObjectURL(blob), link = document.createElement('a');
    link.href = local; link.download = name; document.body.append(link); link.click(); link.remove();
    setTimeout(() => URL.revokeObjectURL(local),30000);
}
