import { storyFilterPresets } from './story-edit-session.js';
import { LiveCameraFilter } from './live-camera-filter.js';
import { liveBroadcastMode } from '../core/live-config.js';
import { getSupabaseClient } from '../storage/supabase.js';
import { activeLiveBroadcasts, loadLiveData } from '../storage/live-broadcasts.js';
import { state } from '../core/state.js';
import { escapeHtml as esc } from '../core/utils.js';
import { mayInteract } from '../core/social.js';
import { showShareFeedback } from '../components/feedback.js';
let sdkPromise, panel, current, opening = false, preparation;
let selectedFilter = "none", filterBaseline = "none", filterPreviewTimer;
let filterQueue = Promise.resolve();
const escape = esc;
async function sdk() {
    if (window.LivekitClient) return window.LivekitClient;
    if (!sdkPromise) sdkPromise = new Promise((resolve, reject) => {
        const script = document.createElement('script');
        const timeout = setTimeout(() => { script.remove(); reject(new Error('Could not load live video. Check your connection.')); }, 20000);
        script.src = 'https://cdn.jsdelivr.net/npm/livekit-client@2.24.1/dist/livekit-client.umd.js';
        script.onload = () => { clearTimeout(timeout); if (window.LivekitClient) resolve(window.LivekitClient); else reject(new Error('Could not load live video.')); };
        script.onerror = () => { clearTimeout(timeout); script.remove(); reject(new Error('Could not load live video. Check your connection.')); };
        document.head.append(script);
    }).catch(error => { sdkPromise = null; throw error; });
    return sdkPromise;
}
async function server(action, id, extra = {}) {
    const client = await getSupabaseClient();
    const { data, error } = await client.functions.invoke('live-broadcast', { body: { action, ...(id ? { id } : {}), ...extra } });
    if (error) {
        let reason;
        try { reason = (await error.context?.json())?.error; } catch {}
        throw new Error(reason || 'Live streaming is not ready. Check the LiveKit setup and your connection.');
    }
    if (data?.error) throw new Error(data.error);
    return data;
}
function status(text) {
    const node = panel?.querySelector('[data-live-status]'); if (!node) return;
    clearTimeout(current?.statusTimer); node.hidden = false; node.textContent = text;
    if (current && (text === 'Live' || text === 'You are live. Followers can now join.'))
        current.statusTimer = setTimeout(() => { if (node.textContent === text) node.hidden = true; }, 1800);
}
export function renderLiveCircles() {
    return activeLiveBroadcasts().map(row => `<button type="button" class="story-item live-story-item" data-open-live="${esc(row.id)}" data-live-title="${esc(row.display_name || row.username)}" aria-label="Watch ${esc(row.display_name || row.username)} live"><span class="story-ring live-story-ring"><img src="${esc(row.avatar)}" alt="" /><span class="live-story-badge">LIVE</span></span><span>${esc(row.display_name || row.username)}</span></button>`).join('');
}
function ensurePanel() {
    if (panel) return;
    panel = document.createElement('dialog'); panel.className = 'live-broadcast-dialog'; panel.setAttribute('aria-label', 'Live broadcast');
    document.body.append(panel);
    panel.addEventListener('cancel', event => { event.preventDefault(); void finish(); });
    panel.addEventListener('click', async event => {
        if (event.target.matches('[data-live-invite-sheet]')) { event.target.hidden = true; return; }
        if (event.target.matches('[data-live-filter-sheet]')) { await closeFilters(false); return; }
        const button = event.target.closest('button'); if (!button) return;
        if (button.hasAttribute('data-live-prepare')) { await prepareCamera(); return; }
        if (button.hasAttribute('data-live-filter-close')) { await closeFilters(true); return; }
        if (button.hasAttribute('data-live-filter-cancel')) { await closeFilters(false); return; }
        if (button.hasAttribute('data-live-filters')) { openFilters(); return; }
        if (button.hasAttribute('data-live-filter-choice')) { await chooseFilter(button.dataset.liveFilterChoice); return; }
        if (button.hasAttribute('data-live-exit')) { await finish(); return; }
        if (button.hasAttribute('data-live-start')) { await startHost(button); return; }
        if (button.hasAttribute('data-live-options')) { panel.querySelector('[data-live-menu]').hidden = !panel.querySelector('[data-live-menu]').hidden; return; }
        if (button.hasAttribute('data-live-invite')) { await openInvites(); return; }
        if (button.hasAttribute('data-live-revoke')) { try { await server('revoke', current.id); status('Co-host removed.'); } catch (error) { status(error.message || 'Could not remove the co-host.'); } return; }
        if (button.hasAttribute('data-live-report')) {
            const hostId = current.hostId, liveId = current.id;
            await finish();
            const { openReportPanel } = await import('./home-controls.js'); openReportPanel({ id: hostId, cloudProfileId: hostId, cloud: true }, 'profile');
            const title = document.querySelector('.home-panel h2'); if (title) title.textContent = 'Report live';
            const details = document.querySelector('.home-panel textarea[name="details"]'); if (details) details.value = `Live broadcast ${liveId}`;
            return;
        }
        if (button.hasAttribute('data-live-invite-close')) { panel.querySelector('[data-live-invite-sheet]').hidden = true; return; }
        if (button.hasAttribute('data-live-send-invite')) {
            button.disabled = true;
            try { const client = await getSupabaseClient(); const { error } = await client.rpc('invite_live_cohost', { target: current.id, invited: button.dataset.liveSendInvite }); if (error) throw error;
                button.textContent = 'Invited'; status('Invite sent in Messages and Notifications.');
            } catch (e) { status(e.message || 'Could not send invite.'); button.disabled = false; }
            return;
        }
        if (button.hasAttribute('data-live-end')) {
            if (window.confirm('End this live for everyone?')) await finish('Live ended.');
            return;
        }
        if (button.hasAttribute('data-live-comment-send')) { await sendComment(); return; }
        if (button.hasAttribute('data-live-heart')) { await sendLike(); return; }
        if (button.hasAttribute('data-live-accept-invite') || button.hasAttribute('data-live-deny-invite')) {
            await respondInvite(button.dataset.liveInviteId, button.hasAttribute('data-live-accept-invite')); return;
        }
        const live = current; if (!live?.room) return;
        if (live.preview) {
            if (button.hasAttribute('data-live-mic') || button.hasAttribute('data-live-camera')) {
                const pressed = button.getAttribute('aria-pressed') !== 'true';
                button.setAttribute('aria-pressed', String(pressed));
                status('Preview only. These controls do not broadcast camera or microphone.');
            }
            return;
        }
        button.disabled = true;
        try {
            if (button.hasAttribute('data-live-mic')) {
                const enabled = !live.room.localParticipant.isMicrophoneEnabled;
                await live.room.localParticipant.setMicrophoneEnabled(enabled);
                button.setAttribute('aria-pressed', String(!enabled)); button.setAttribute('aria-label', enabled ? 'Mute microphone' : 'Unmute microphone');
            } else if (button.hasAttribute('data-live-camera')) {
                const enabled = !live.room.localParticipant.isCameraEnabled;
                await live.room.localParticipant.setCameraEnabled(enabled);
                button.setAttribute('aria-pressed', String(!enabled)); button.setAttribute('aria-label', enabled ? 'Turn camera off' : 'Turn camera on');
                const publication = live.room.localParticipant.getTrackPublication((await sdk()).Track.Source.Camera);
                if (publication?.track) publication.track.attach(panel.querySelector(live.role === 'cohost' ? '[data-live-cohost-video]' : '[data-live-host-video]'));
            } else if (button.hasAttribute('data-live-play')) {
                await live.room.startAudio(); await panel.querySelector('[data-live-host-video]').play().catch(() => {}); await panel.querySelector('[data-live-cohost-video]').play().catch(() => {}); button.hidden = true;
            }
        } catch { status('Could not change this control. Check camera and microphone permissions.'); }
        finally { button.disabled = false; }
    });
    panel.addEventListener('input', event => {
        if (!event.target.matches('[data-live-follower-search]')) return;
        const query = event.target.value.trim().toLocaleLowerCase();
        for (const row of panel.querySelectorAll('.live-follower-row')) row.hidden = !row.textContent.toLocaleLowerCase().includes(query);
    });
    panel.addEventListener('submit', async event => {
        if (!event.target.matches('[data-live-comment-form]')) return;
        event.preventDefault(); await sendComment();
    });
    panel.addEventListener('pointerdown', event => { if (event.target.closest('button,input,form,[data-live-overlay]')) setControlsVisible(true); });
    panel.addEventListener('pointerup', event => {
        if (event.target.closest('button,input,form,[data-live-overlay]')) return;
        if (event.target.closest('.live-video-stage')) setControlsVisible(!panel.querySelector('.live-immersive').classList.contains('controls-visible'));
    });
}
const svg = path => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true">${path}</svg>`;
function setControlsVisible(visible) {
    panel?.querySelector('.live-immersive')?.classList.toggle('controls-visible', visible);
    const live = current;
    clearTimeout(live?.controlsTimer);
    if (visible && live?.room) live.controlsTimer = setTimeout(() => panel?.querySelector('.live-immersive')?.classList.remove('controls-visible'), 4500);
}
async function prepareCamera() {
    if (current || preparation?.loading) return;
    const setup = { loading: true, tracks: [], ready: false }; preparation = setup;
    const button = panel.querySelector('[data-live-start]'); button.disabled = true;
    status('Opening camera and microphone…');
    try {
        const kit = await sdk();
        const tracks = await kit.createLocalTracks({ audio: true, video: { facingMode: 'user' } });
        if (preparation !== setup || !panel.open) { tracks.forEach(track => track.stop()); return; }
        setup.tracks = tracks;
        const camera = tracks.find(track => track.kind === 'video');
        if (!camera || !tracks.some(track => track.kind === 'audio')) throw new Error('Camera and microphone are both required.');
        const video = panel.querySelector('[data-live-host-video]'); video.muted = true; camera.attach(video);
        await video.play(); setup.ready = true; button.disabled = false; button.textContent = 'Go live';
        status('Camera ready. Tap Go live to broadcast.');
        for (const track of tracks) track.mediaStreamTrack.addEventListener('ended', () => {
            if (preparation !== setup) return;
            setup.ready = false; button.disabled = true; status('Camera or microphone stopped. Reopen permissions to continue.');
        }, { once: true });
    } catch (error) {
        setup.tracks.forEach(track => track.stop());
        if (preparation !== setup) return;
        status('Camera and microphone access is required. Check permissions and try again.');
        if (!panel.querySelector('[data-live-prepare]')) button.insertAdjacentHTML('beforebegin', '<button type="button" data-live-prepare>Enable camera</button>');
    } finally { setup.loading = false; }
}
function openFilters() {
    filterBaseline = selectedFilter; clearInterval(filterPreviewTimer);
    panel.querySelector('[data-live-menu]').hidden = true;
    panel.querySelector('[data-live-filter-note]').textContent = current?.role === 'viewer' ? 'Filters change your view of this live.' : 'Camera filters are visible to everyone watching.';
    panel.querySelector('[data-live-filter-list]').innerHTML = storyFilterPresets.map(preset => `<button type="button" data-live-filter-choice="${esc(preset.id)}" aria-pressed="${selectedFilter === preset.id}"><span class="live-filter-circle"><img data-live-filter-thumb style="filter:${esc(preset.css || 'none')}" alt=""/></span><span>${esc(preset.name)}</span></button>`).join('');
    panel.querySelector('[data-live-filter-sheet]').hidden = false;
    updateFilterThumbnails(); filterPreviewTimer = setInterval(updateFilterThumbnails, 700);
    panel.querySelector('[data-live-filter-choice][aria-pressed="true"]')?.scrollIntoView?.({ block: 'nearest', inline: 'center' });
}
function updateFilterThumbnails() {
    if (!panel?.open || panel.querySelector('[data-live-filter-sheet]').hidden) { clearInterval(filterPreviewTimer); return; }
    const camera = preparation?.tracks.find(track => track.kind === 'video') || current?.room?.localParticipant.getTrackPublication(window.LivekitClient.Track.Source.Camera)?.track;
    const source = camera?.getProcessor?.()?.video || panel.querySelector(current?.role === 'cohost' ? '[data-live-cohost-video]' : '[data-live-host-video]');
    if (!source?.videoWidth || source.readyState < 2) return;
    const canvas = document.createElement('canvas'); canvas.width = canvas.height = 112;
    const context = canvas.getContext('2d'); if (!context) return;
    const size = Math.min(source.videoWidth, source.videoHeight);
    try {
        context.drawImage(source, (source.videoWidth-size)/2, (source.videoHeight-size)/2, size, size, 0, 0, 112, 112);
        const url = canvas.toDataURL('image/jpeg', .65);
        for (const image of panel.querySelectorAll('[data-live-filter-thumb]')) image.src = url;
    } catch { /* Leave the neutral thumbnail until a readable camera frame arrives. */ }
}
async function closeFilters(save) {
    clearInterval(filterPreviewTimer);
    await filterQueue;
    if (!save) await chooseFilter(filterBaseline);
    panel.querySelector('[data-live-filter-sheet]').hidden = true;
}
function chooseFilter(id) {
    filterQueue = filterQueue.then(() => applyFilter(id));
    return filterQueue;
}
async function applyFilter(id) {
    const preset = storyFilterPresets.find(preset => preset.id === id); if (!preset) return;
    const live = current;
    try {
        if (live?.role === 'viewer') {
            for (const video of panel.querySelectorAll('.live-presenter video')) video.style.filter = preset.css || 'none';
        } else {
            const kit = await sdk();
            const camera = preparation?.tracks.find(track => track.kind === 'video') || live?.room?.localParticipant.getTrackPublication(kit.Track.Source.Camera)?.track;
            if (!camera) throw new Error('Enable your camera first.');
            let processor = camera.getProcessor();
            if (!(processor instanceof LiveCameraFilter)) { processor = new LiveCameraFilter(); processor.filter = preset.css || 'none'; await camera.setProcessor(processor, true); }
            processor.filter = preset.css || 'none';
        }
        selectedFilter = id;
        for (const button of panel.querySelectorAll('[data-live-filter-choice]')) button.setAttribute('aria-pressed', String(button.dataset.liveFilterChoice === id));
    } catch (error) { status(error.message || 'Could not apply this filter.'); }
}
async function openInvites() {
    const client = await getSupabaseClient();
    const { data, error } = await client.rpc('live_broadcast_followers', { target: current.id });
    if (error) { status('Could not load followers.'); return; }
    const list = panel.querySelector('[data-live-followers]');
    panel.querySelector('[data-live-follower-search]').value = '';
    list.innerHTML = data?.length ? data.map(person => `<div class="live-follower-row"><span>${escape((person.display_name || person.username || '?').slice(0, 1).toUpperCase())}</span><strong>${escape(person.display_name || person.username)}</strong><small>@${escape(person.username)}</small><button type="button" data-live-send-invite="${escape(person.id)}">Add</button></div>`).join('') : '<p>No available accepted followers.</p>';
    panel.querySelector('[data-live-invite-sheet]').hidden = false;
}
function commentMarkup(row) {
    const name = String(row.author_username || 'user').slice(0, 32);
    return `<article class="live-comment" data-comment-id="${escape(row.id)}"><span aria-hidden="true">${escape(name.slice(0,1).toUpperCase())}</span><p><strong>${escape(name)}:</strong> ${escape(row.body)}</p></article>`;
}
function appendComment(row) {
    const list = panel?.querySelector('[data-live-comment-list]'); if (!list || list.querySelector(`[data-comment-id="${CSS.escape(row.id)}"]`)) return;
    const follow = list.scrollHeight - list.scrollTop - list.clientHeight < 72;
    list.insertAdjacentHTML('beforeend', commentMarkup(row));
    while (list.children.length > 100) list.firstElementChild.remove();
    if (follow) list.scrollTop = list.scrollHeight;
}
async function loadLiveStreams(live) {
    const client = await getSupabaseClient();
    const [{ data: comments, error }, { data: inviteRows }] = await Promise.all([
        client.from('live_broadcast_comments').select('id,author_username,body,created_at').eq('broadcast_id', live.id).order('created_at', { ascending: false }).limit(100),
        live.role === 'host' ? client.from('live_broadcast_invites').select('id,status,invitee_id').eq('broadcast_id', live.id).eq('status', 'accepted').limit(1) : Promise.resolve({ data: [] }),
    ]);
    if (error) throw error;
    for (const row of (comments || []).reverse()) appendComment(row);
    live.channel = client.channel(`live:${live.id}:${crypto.randomUUID()}`)
        .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'live_broadcast_comments', filter: `broadcast_id=eq.${live.id}` }, payload => appendComment(payload.new));
    if (live.role === 'host') {
        live.cohostId = inviteRows?.[0]?.invitee_id || null;
        live.channel.on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'live_broadcast_likes', filter: `broadcast_id=eq.${live.id}` }, () => floatHeart());
        live.channel.on('postgres_changes', { event: '*', schema: 'public', table: 'live_broadcast_invites', filter: `broadcast_id=eq.${live.id}` }, payload => {
            if (payload.new?.status === 'accepted') live.cohostId = payload.new.invitee_id;
            if (payload.old?.status === 'accepted' && payload.new?.status !== 'accepted') { live.cohostId = null; panel.querySelector('.live-presenter-cohost').hidden = true; }
        });
    }
    live.channel.subscribe();
}
async function sendComment() {
    const live = current, input = panel.querySelector('[data-live-comment-form] input[name=comment]');
    const body = input?.value.trim(); if (!live || !body) return;
    input.disabled = true;
    try { const client = await getSupabaseClient(); const { error } = await client.rpc('post_live_broadcast_comment', { target: live.id, comment: body }); if (error) throw error; input.value = ''; }
    catch (error) { status(error.message || 'Could not post comment.'); }
    finally { if (input.isConnected) input.disabled = false; }
}
async function sendLike() {
    const live = current; if (!live) return;
    floatHeart();
    try { const client = await getSupabaseClient(); const { error } = await client.rpc('send_live_broadcast_like', { target: live.id }); if (error) throw error; }
    catch (error) { status(error.message || 'Could not send like.'); }
}
function floatHeart() {
    const layer = panel?.querySelector('[data-live-hearts]'); if (!layer) return;
    while (layer.children.length >= 40) layer.firstElementChild.remove();
    const heart = document.createElement('span'); heart.className = 'live-floating-heart'; heart.innerHTML = svg('<path d="M20.8 4.6a5.5 5.5 0 0 0-7.8 0L12 5.7l-1.1-1.1a5.5 5.5 0 0 0-7.8 7.8l1.1 1.1L12 21l7.8-7.5 1.1-1.1a5.5 5.5 0 0 0-.1-7.8Z"/>');
    layer.append(heart); heart.addEventListener('animationend', () => heart.remove(), { once: true }); setTimeout(() => heart.remove(), 1800);
}
async function respondInvite(inviteId, accept) {
    const client = await getSupabaseClient();
    const { data, error } = await client.rpc('respond_live_cohost_invite', { target: inviteId, accept });
    if (error || !data) { showShareFeedback('Invite is no longer available.'); return; }
    if (accept && data === 'accepted') {
        showShareFeedback('Invitation accepted. Connecting as co-host…');
        const invite = await client.from('live_broadcast_invites').select('broadcast_id').eq('id', inviteId).maybeSingle();
        if (invite.data?.broadcast_id) { if (current) await finish('Joining as co-host.'); await openLiveBroadcast(invite.data.broadcast_id, 'Live co-host'); }
    } else showShareFeedback(accept ? 'This live no longer has an available co-host slot.' : 'Invite dismissed.');
    void loadLiveData().catch(() => {});
}
export async function respondToLiveInvite(inviteId, accept) { return respondInvite(inviteId, accept); }
function draw(host, title) {
    ensurePanel(); selectedFilter = 'none';
    panel.innerHTML = `<div class="live-immersive"><div class="live-topbar"><span class="live-viewer-count" aria-live="polite"><span aria-hidden="true">●</span> <b data-live-viewer-count>0</b> watching</span><span class="live-top-actions">${host ? `<button type="button" data-live-options aria-label="Live options">⋮</button><button type="button" data-live-invite aria-label="Invite a co-host">${svg('<path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2M9 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8m11-3v6m-3-3h6"/>')}</button>` : `<button type="button" data-live-options aria-label="Live options">⋮</button>`}<button type="button" data-live-exit aria-label="Exit live">×</button></span></div><div data-live-menu hidden>${host ? `<button type="button" data-live-revoke>Remove co-host</button><button type="button" data-live-filters>Filters</button>` : `<button type="button" data-live-report>Report live</button><button type="button" data-live-filters>Filters</button>`}</div><div class="live-video-stage" role="presentation"><div class="live-presenter live-presenter-host"><video data-live-host-video playsinline autoplay ${host ? 'muted' : ''}></video><span>${host ? 'You' : esc(title)}</span></div><div class="live-presenter live-presenter-cohost" hidden><video data-live-cohost-video playsinline autoplay></video><span>Co-host</span></div><div data-live-audio></div><div data-live-hearts aria-hidden="true"></div><div data-live-status role="status">${host ? 'Your camera and microphone are needed to start.' : 'Connecting to live…'}</div></div><section class="live-comments" data-live-overlay aria-label="Live comments"><div class="live-comment-list" data-live-comment-list aria-live="polite"></div></section><form class="live-comment-form" data-live-comment-form data-live-overlay ${host ? 'hidden' : ''}><input name="comment" maxlength="500" placeholder="Add a comment…" aria-label="Add a comment" autocomplete="off"/><button type="submit" aria-label="Send comment">${svg('<path d="m22 2-7 20-4-9-9-4 20-7ZM22 2 11 13"/>')}</button><button type="button" data-live-heart aria-label="Send like">${svg('<path d="M20.8 4.6a5.5 5.5 0 0 0-7.8 0L12 5.7l-1.1-1.1a5.5 5.5 0 0 0-7.8 7.8l1.1 1.1L12 21l7.8-7.5 1.1-1.1a5.5 5.5 0 0 0-.1-7.8Z"/>')}</button></form><footer data-live-overlay>${host ? `<button type="button" data-live-start disabled>Go live</button><button type="button" data-live-mic hidden aria-label="Mute microphone" aria-pressed="false">${svg('<rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5 11a7 7 0 0 0 14 0m-7 7v3"/>')}</button><button type="button" data-live-camera hidden aria-label="Turn camera off" aria-pressed="false">${svg('<rect x="3" y="6" width="12" height="12" rx="2"/><path d="m15 10 6-3v10l-6-3"/>')}</button><button type="button" data-live-end hidden>End live</button>` : ''}<button type="button" data-live-play hidden>Tap to play</button></footer><div class="live-invite-sheet" data-live-invite-sheet hidden data-live-overlay><div><header><h2>Invite a follower</h2><button type="button" data-live-invite-close>Done</button></header><label class="live-follower-search"><span aria-hidden="true">⌕</span><input type="search" data-live-follower-search placeholder="Search followers" aria-label="Search followers"/></label><div data-live-followers></div></div></div></div>`;
    panel.querySelector('.live-immersive').insertAdjacentHTML('beforeend', '<div class="live-filter-sheet" data-live-filter-sheet data-live-overlay hidden><div><p class="live-filter-note" data-live-filter-note></p><div data-live-filter-list role="group" aria-label="Swipe to browse live filters"></div><div class="live-filter-actions"><button type="button" data-live-filter-cancel>Cancel</button><button type="button" data-live-filter-close>Done</button></div></div></div>');
    if (liveBroadcastMode === 'preview') {
        panel.querySelector('[data-live-start]')?.removeAttribute('disabled');
        panel.querySelector('[data-live-status]').textContent = 'Preview only. LiveKit is not connected; no video or notifications will be sent.';
        if (host) panel.querySelector('[data-live-start]').textContent = 'Start preview';
    }
    panel.querySelector('.live-immersive').classList.add('controls-visible');
    panel.querySelector('.live-topbar').insertAdjacentHTML('afterend', '<span class="live-label" hidden>LIVE</span>');
    if (!panel.open) { panel.showModal(); window.InstaStartup?.postMessage?.('live:enter'); window.history.pushState({ ...window.history.state, liveBroadcast: true }, ''); }
    fitLiveToAppColumn();
}
function fitLiveToAppColumn() {
    if (!panel?.open) return;
    const desktop = window.matchMedia?.('(min-width: 768px)').matches && !window.InstaStartup;
    const shell = document.querySelector('.app-shell');
    if (!desktop || !shell) {
        for (const key of ['left','top','right','bottom','width','height']) panel.style[key] = '';
        return;
    }
    const bounds = shell.getBoundingClientRect();
    const top = Math.max(0, bounds.top), left = Math.max(0, bounds.left);
    Object.assign(panel.style, { left: `${left}px`, top: `${top}px`, right: 'auto', bottom: 'auto',
        width: `${Math.min(bounds.width, window.innerWidth - left)}px`,
        height: `${Math.min(bounds.height, window.innerHeight - top)}px` });
}
function attachRoom(live, kit) {
    const room = live.room;
    room.on(kit.RoomEvent.TrackSubscribed, (track, publication, participant) => {
        if (current !== live) return;
        if (track.kind === 'video') {
            const identity = participant?.identity || '';
            const selector = identity === 'host' ? '[data-live-host-video]' : identity.startsWith('cohost_') ? '[data-live-cohost-video]' : null;
            if (selector) { const video = panel.querySelector(selector); video.closest('.live-presenter').hidden = false; track.attach(video); }
        }
        else { const element = track.attach(); element.autoplay = true; panel.querySelector('[data-live-audio]').append(element); }
    });
    room.on(kit.RoomEvent.TrackUnsubscribed, (track, publication, participant) => {
        const identity = participant?.identity || '';
        track.detach().forEach(element => { if (element.tagName !== 'VIDEO') element.remove(); });
        if (track.kind === 'video') {
            const selector = identity === 'host' ? '[data-live-host-video]' : identity.startsWith('cohost_') ? '[data-live-cohost-video]' : null;
            if (selector) { const video = panel.querySelector(selector); if (video) video.srcObject = null; }
        }
    });
    room.on(kit.RoomEvent.Reconnecting, () => { if (current === live) status('Reconnecting…'); });
    room.on(kit.RoomEvent.Reconnected, () => { if (current === live) { status('Live'); updateViewerCount(live); } });
    room.on(kit.RoomEvent.ParticipantConnected, () => updateViewerCount(live));
    room.on(kit.RoomEvent.ParticipantDisconnected, participant => { if (participant.identity.startsWith('cohost_')) panel.querySelector('.live-presenter-cohost').hidden = true; updateViewerCount(live); });
    room.on(kit.RoomEvent.Disconnected, () => { if (current === live) void finish('Live disconnected.'); });
    room.on(kit.RoomEvent.AudioPlaybackStatusChanged, () => {
        if (current === live) panel.querySelector('[data-live-play]').hidden = room.canPlaybackAudio;
    });
}
function updateViewerCount(live) {
    if (!live?.room || current !== live) return;
    let count = [...live.room.remoteParticipants.values()].filter(participant => participant.identity.startsWith('viewer_')).length;
    if (live.role === 'viewer') count++;
    const target = panel.querySelector('[data-live-viewer-count]'); if (target) target.textContent = String(count);
}
async function startHost(button) {
    if (opening || current || !mayInteract() || (liveBroadcastMode !== 'preview' && !preparation?.ready)) return;
    if (liveBroadcastMode === 'preview') {
        current = { preview: true, host: true, owner: state.signedInAccountId, room: {} };
        status('Live screen preview. Nothing is broadcast and followers are not notified.');
        const label = panel.querySelector('.live-label'); label.textContent = 'PREVIEW'; label.hidden = false;
        button.hidden = true;
        panel.querySelectorAll('[data-live-mic], [data-live-camera]').forEach(control => { control.hidden = false; });
        panel.querySelector('[data-live-exit]').textContent = 'End preview';
        panel.querySelector('video').hidden = true;
        panel.querySelector('.live-video-stage').insertAdjacentHTML('beforeend', '<div class="live-preview-placeholder"><span aria-hidden="true">◉</span><strong>Live preview</strong><p>Your camera video will appear here once LiveKit is connected.</p></div>');
        return;
    }
    opening = true; button.disabled = true; button.textContent = 'Connecting…';
    status('Connecting your live…');
    const live = { host: true, role: 'host', owner: state.signedInAccountId, tracks: preparation.tracks }; preparation = null; current = live;
    try {
        const kit = await sdk();
        const prepared = await server('start'); live.id = prepared.id;
        if (current !== live) { await server('end', live.id); return; }
        live.room = new kit.Room({ adaptiveStream: true, dynacast: true }); attachRoom(live, kit);
        await live.room.connect(prepared.url, prepared.token);
        if (current !== live) { await release(live); return; }
        for (const track of live.tracks) {
            if (current !== live) { await release(live); return; }
            await live.room.localParticipant.publishTrack(track, { source: track.kind === 'video' ? kit.Track.Source.Camera : kit.Track.Source.Microphone });
        }
        const camera = live.room.localParticipant.getTrackPublication(kit.Track.Source.Camera);
        if (camera?.track) camera.track.attach(panel.querySelector('[data-live-host-video]'));
        const { error } = await (await getSupabaseClient()).rpc('activate_live_broadcast', { target: live.id });
        if (error) throw error;
        status('You are live. Followers can now join.');
        panel.querySelector('.live-label').hidden = false;
        button.hidden = true;
        panel.querySelectorAll('[data-live-mic], [data-live-camera], [data-live-end]').forEach(control => { control.hidden = false; });
        void loadLiveStreams(live).catch(() => { if (current === live) status('Video connected. Comments are temporarily unavailable.'); }); updateViewerCount(live); window.InstaStartup?.postMessage?.('live:enter');
        setControlsVisible(true);
        startValidityChecks(live);
        void loadLiveData().catch(() => {});
    } catch (error) {
        const message = ['NotAllowedError', 'NotFoundError', 'NotReadableError'].includes(error?.name)
            ? 'Could not open your camera or microphone. Check permissions and try again.' : error.message || 'Could not start live.';
        if (current === live) current = null; await release(live);
        if (panel.open) status(message);
    } finally { opening = false; if (button.isConnected) button.disabled = false; }
}
export async function openLiveBroadcast(id, title = '') {
    if (opening || current || !state.signedInAccountId) return;
    if (liveBroadcastMode === 'preview') { draw(false, 'Viewer preview'); status('Viewer preview only. LiveKit is not connected yet.'); return; }
    opening = true;
    const live = { host: false, role: 'viewer', id, owner: state.signedInAccountId }; current = live;
    draw(false, activeLiveBroadcasts().find(row => row.id === id)?.display_name || title || 'Live broadcast');
    try {
        const [kit, credentials] = await Promise.all([sdk(), server('join', id)]);
        if (current !== live) return;
        if (credentials.role === 'host') { status('Your live is open on another device. Manage it from that device.'); current = null; return; }
        live.role = credentials.role; live.host = credentials.role === 'cohost'; live.hostId = credentials.hostId;
        live.room = new kit.Room({ adaptiveStream: true }); attachRoom(live, kit);
        await live.room.connect(credentials.url, credentials.token);
        if (current !== live) return;
        if (live.host) {
            await live.room.localParticipant.setCameraEnabled(true);
            await live.room.localParticipant.setMicrophoneEnabled(true);
        }
        status('Live'); panel.querySelector('.live-label').hidden = false;
        panel.querySelector('[data-live-play]').hidden = live.room.canPlaybackAudio;
        const ownCamera = live.room.localParticipant.getTrackPublication(kit.Track.Source.Camera);
        if (live.host) {
            panel.querySelector('.live-presenter-cohost').hidden = false;
            if (ownCamera?.track) { const video = panel.querySelector('[data-live-cohost-video]'); video.muted = true; ownCamera.track.attach(video); }
            panel.querySelectorAll('[data-live-mic], [data-live-camera]').forEach(control => { control.hidden = false; });
            const footer = panel.querySelector('footer');
            footer.insertAdjacentHTML('afterbegin', `<button type="button" data-live-mic aria-label="Mute microphone" aria-pressed="false">${svg('<rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5 11a7 7 0 0 0 14 0m-7 7v3"/>')}</button><button type="button" data-live-camera aria-label="Turn camera off" aria-pressed="false">${svg('<rect x="3" y="6" width="12" height="12" rx="2"/><path d="m15 10 6-3v10l-6-3"/>')}</button>`);
            panel.querySelector('[data-live-comment-form]').hidden = true;
        }
        void loadLiveStreams(live).catch(() => { if (current === live) status('Video connected. Comments are temporarily unavailable.'); }); updateViewerCount(live); window.InstaStartup?.postMessage?.('live:enter'); setControlsVisible(true);
        startValidityChecks(live);
    } catch (error) {
        if (current === live) current = null; await release(live);
        if (panel.open) status(error.message || 'Could not join live.');
    } finally { opening = false; }
}
function startValidityChecks(live) {
    let checking = false;
    live.timer = setInterval(async () => {
        if (checking || current !== live) return; checking = true;
        try {
            if (state.signedInAccountId !== live.owner) { await finish('Live closed after account change.'); return; }
            const client = await getSupabaseClient();
            if (live.role === 'host') {
                const response = await client.rpc('heartbeat_live_broadcast', { target: live.id });
                if (!response.error && response.data === false) await finish('This live has ended.');
            } else if (live.role === 'cohost') {
                const response = await client.rpc('live_broadcast_role', { target: live.id });
                if (response.data !== 'cohost') await finish('Co-host access ended.');
            } else {
                const response = await client.from('live_broadcasts').select('status,expires_at').eq('id', live.id).maybeSingle();
                if (!response.error && (!response.data || response.data.status !== 'live' || Date.parse(response.data.expires_at) <= Date.now())) await finish('This live has ended or access has changed.');
            }
        } catch {} finally { checking = false; }
    }, 15000);
}
async function release(live) {
    if (live.preview) return;
    clearInterval(live.timer);
    for (const track of live.tracks || []) track.stop();
    clearTimeout(live.controlsTimer); clearTimeout(live.statusTimer);
    if (live.channel) await (await getSupabaseClient()).removeChannel(live.channel).catch(() => {});
    await live.room?.disconnect().catch(() => {});
    if (live.role === 'host' && live.id) await server('end', live.id).catch(() => {});
    else if (live.role === 'cohost' && live.id) await server('leave', live.id).catch(() => {});
    window.InstaStartup?.postMessage?.('live:exit');
}
async function finish(message) {
    clearInterval(filterPreviewTimer);
    if (!message && current?.role === 'host' && !window.confirm('End this live for everyone?')) return;
    const setup = preparation; preparation = null; for (const track of setup?.tracks || []) track.stop();
    const live = current; current = null;
    window.InstaStartup?.postMessage?.('live:exit');
    if (panel?.open) panel.close();
    if (window.history.state?.liveBroadcast) window.history.back();
    if (live) await release(live);
    if (message) showShareFeedback(message);
    void loadLiveData().catch(() => {});
}
export function registerLiveEvents() {
    window.addEventListener('resize', fitLiveToAppColumn);
    document.addEventListener('click', event => {
        const inviteAction = event.target.closest('[data-live-accept-invite],[data-live-deny-invite]');
        if (inviteAction && !panel?.contains(inviteAction)) { void respondInvite(inviteAction.dataset.liveInviteId, inviteAction.hasAttribute('data-live-accept-invite')); return; }
        if (event.target.closest('[data-go-live]')) {
            if (!state.signedInAccountId || !mayInteract()) { showShareFeedback('Log in to go live.'); return; }
            if (current || opening) { showShareFeedback('A live broadcast is already open.'); return; }
            const creator = document.querySelector('.story-create-backdrop'); if (creator) creator.hidden = true;
            draw(true, liveBroadcastMode === 'preview' ? 'Live preview' : 'Go Live');
            if (liveBroadcastMode !== 'preview') void prepareCamera();
        }
        const watch = event.target.closest('[data-open-live]');
        if (watch) void openLiveBroadcast(watch.dataset.openLive, watch.dataset.liveTitle);
    });
    window.addEventListener('popstate', () => { if (panel?.open && !window.history.state?.liveBroadcast) void finish(); });
    window.addEventListener('pagehide', () => { if (current || preparation) void finish('Live closed.'); });
    window.addEventListener('android-back', () => { if (panel?.open) void finish(); });
    window.addEventListener('keydown', event => { if (event.key === 'Escape' && current) { event.preventDefault(); void finish(); } });
    window.setInterval?.(() => { if (state.signedInAccountId && !document.hidden) void loadLiveData().catch(() => {}); }, 15000);
}
