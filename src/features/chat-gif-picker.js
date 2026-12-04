import { chatStickers } from '../core/chat-stickers.js';
import { readGifsSoItem, readGifsSoSponsor } from '../core/gifs-so.js';
import { escapeHtml } from '../core/utils.js';
import { getSupabaseClient } from '../storage/supabase.js';

const moods = [
    ['Happy', '😄'], ['Funny', '😂'], ['Love', '❤️'], ['Sad', '😢'],
    ['Thank you', '👍'], ['Celebration', '🎉'], ['Surprised', '😮'],
];
const keyFor = item => `${item.kind}:${item.id}`;
const gifRatio = item => item.width && item.height ? item.width / item.height : 4 / 3;

export function openChatGifPicker(chatId, isCurrentChat, sendItem, { returnFocus, recentItems = [] } = {}) {
    const chat = returnFocus?.closest('.chat-window');
    if (!chat || !isCurrentChat()) return;
    if (chat.querySelector('.chat-gif-drawer')) {
        chat.querySelector('[data-close-chat-media]').click();
        return;
    }
    returnFocus.setAttribute('aria-expanded', 'true');
    returnFocus.setAttribute('aria-controls', 'chat-gif-drawer');
    const history = chat.querySelector('.chat-history');
    const composer = chat.querySelector('.chat-composer');
    const header = chat.querySelector('.chat-header');
    const atBottom = () => history.scrollHeight - history.clientHeight - history.scrollTop < 40;
    const wasAtBottom = atBottom();
    if (composer.contains(document.activeElement)) document.activeElement.blur();

    chat.insertAdjacentHTML('beforeend', `<section id="chat-gif-drawer" class="chat-gif-drawer" aria-label="GIFs and stickers">
        <button type="button" class="chat-gif-grip" data-chat-media-expand aria-expanded="false"
          aria-label="Expand GIF and sticker drawer"><span aria-hidden="true"></span></button>
        <header class="chat-gif-drawer-header">
            <div class="chat-gif-tabs" aria-label="Media type">
                <button type="button" data-media-tab="gif" aria-pressed="true">GIFs</button>
                <button type="button" data-media-tab="sticker" aria-pressed="false">Stickers</button>
            </div>
            <button type="button" data-close-chat-media aria-label="Close GIFs and stickers">×</button>
        </header>
        <form class="chat-gif-search" role="search" aria-label="Find GIFs and stickers">
            <div><input type="search" maxlength="80" aria-label="Search GIFs" placeholder="Search GIFs" enterkeyhint="search" />
            <button type="submit">Search</button></div>
        </form>
        <div class="chat-gif-shortcuts" aria-label="Browse by mood">
            <button type="button" data-gif-recent aria-label="Recents" title="Recents" aria-pressed="false">🕘</button>
            <button type="button" data-gif-shortcut="" aria-label="Trending" title="Trending" aria-pressed="true">📈</button>
            ${moods.map(([word, icon]) => `<button type="button" data-gif-shortcut="${word}" aria-label="${word}" title="${word}" aria-pressed="false">${icon}</button>`).join('')}
        </div>
        <p class="chat-gif-feedback" role="status"></p>
        <div class="chat-gif-scroll">
            <section class="chat-gif-recents" aria-label="Recents" hidden>
                <h3>Recents</h3><div class="chat-gif-recent-grid"></div>
            </section>
            <p class="chat-gif-status" role="status"></p>
            <div class="chat-gif-results" aria-label="Results"></div>
            <button type="button" data-retry-gifs hidden>Retry loading</button>
        </div>
    </section>`);
    const root = chat.querySelector('.chat-gif-drawer');
    const form = root.querySelector('form');
    const input = form.querySelector('input');
    const status = root.querySelector('.chat-gif-status');
    const grid = root.querySelector('.chat-gif-results');
    const scroller = root.querySelector('.chat-gif-scroll');
    const recents = root.querySelector('.chat-gif-recents');
    const feedback = root.querySelector('.chat-gif-feedback');
    const more = root.querySelector('[data-retry-gifs]');
    const entries = new Map();
    let kind = recentItems[0]?.kind || 'gif';
    let showingRecents = Boolean(recentItems.length);
    let autoPage = true;
    let activeQuery = '';
    let nextOffset = null;
    let rankingVersion;
    let searchRequest;
    let sending = false;
    let sponsorPosition = 2;

    const active = () => root.isConnected && isCurrentChat();
    const close = () => {
        const keepBottom = atBottom();
        searchRequest?.abort();
        root.remove();
        returnFocus.setAttribute('aria-expanded', 'false');
        returnFocus.removeAttribute('aria-controls');
        if (keepBottom) history.scrollTop = history.scrollHeight;
        if (returnFocus.isConnected && isCurrentChat()) returnFocus.focus();
    };
    const closeButton = root.querySelector('[data-close-chat-media]');
    const grip = root.querySelector('[data-chat-media-expand]');
    const isExpanded = () => grip.getAttribute('aria-expanded') === 'true';
    const defaultHeight = () => Math.min(window.innerHeight * 0.49, 430, maximumHeight());
    function maximumHeight() {
        return Math.max(0, chat.clientHeight - header.offsetHeight - composer.offsetHeight - 68);
    }
    function setHeight(height, baseline, ceiling) {
        const size = height == null ? baseline : Math.max(56, Math.min(height, ceiling));
        root.style.height = height == null ? '' : `${size}px`;
        grip.setAttribute('aria-expanded', String(size > baseline + 2));
    }
    function resizeTo(height) {
        const keepBottom = atBottom();
        setHeight(height, defaultHeight(), maximumHeight());
        if (keepBottom) history.scrollTop = history.scrollHeight;
    }
    let drag;
    let frame = 0;
    let handledDrag = false;
    grip.addEventListener('pointerdown', event => {
        if (!event.isPrimary || event.button !== 0) return;
        const height = root.offsetHeight;
        handledDrag = false;
        drag = { id: event.pointerId, y: event.clientY, height, next: height, baseline: defaultHeight(),
            ceiling: maximumHeight(), atBottom: atBottom() };
        grip.setPointerCapture?.(event.pointerId);
    });
    function moveDrag(event) {
        if (drag?.id !== event.pointerId) return;
        const movement = drag.y - event.clientY;
        if (!handledDrag && Math.abs(movement) < 5) return;
        handledDrag = true;
        drag.next = drag.height + movement;
        if (frame) return;
        frame = requestAnimationFrame(() => {
            frame = 0;
            if (!drag || !active()) return;
            setHeight(drag.next, drag.baseline, drag.ceiling);
            if (drag.atBottom) history.scrollTop = history.scrollHeight;
        });
    }
    grip.addEventListener('pointermove', moveDrag);
    function finishDrag(event) {
        if (drag?.id !== event.pointerId) return;
        if (event.type === 'pointerup') moveDrag(event);
        cancelAnimationFrame(frame);
        frame = 0;
        const finished = drag;
        drag = null;
        if (!handledDrag) return;
        if (event.type === 'pointerup' && finished.next < finished.baseline - 6) {
            close();
            return;
        }
        const height = event.type === 'pointerup' ? finished.next : finished.height;
        setHeight(Math.max(finished.baseline, height), finished.baseline, finished.ceiling);
        if (finished.atBottom) history.scrollTop = history.scrollHeight;
    }
    grip.addEventListener('pointerup', finishDrag);
    grip.addEventListener('pointercancel', finishDrag);
    grip.addEventListener('click', event => {
        if (!handledDrag || event.detail === 0) resizeTo(isExpanded() ? null : maximumHeight());
        handledDrag = false;
    });
    grip.addEventListener('keydown', event => {
        if (!['ArrowUp', 'ArrowDown'].includes(event.key)) return;
        event.preventDefault();
        const height = root.offsetHeight + (event.key === 'ArrowUp' ? 48 : -48);
        if (height < defaultHeight() - 6) close();
        else resizeTo(height);
    });
    closeButton.addEventListener('click', close);
    root.addEventListener('keydown', event => {
        if (event.key !== 'Escape') return;
        event.stopPropagation();
        if (isExpanded()) resizeTo(null);
        else close();
    });
    if (wasAtBottom) history.scrollTop = history.scrollHeight;

    function renderTile(item, priority = false) {
        const key = keyFor(item);
        entries.set(key, item);
        const graphic = item.kind === 'sticker'
            ? `<span class="chat-word-sticker chat-sticker-${item.color}">${escapeHtml(item.title)}</span>`
            : `<img class="chat-gif-thumb" src="${escapeHtml(item.thumbnailUrl)}" alt=""
                    style="aspect-ratio:auto ${gifRatio(item)}"
                    loading="${priority ? 'eager' : 'lazy'}" decoding="async" referrerpolicy="no-referrer" />`;
        return `<button type="button" class="chat-gif-tile chat-media-${item.kind}" data-media-choice="${escapeHtml(key)}"
            aria-label="Send ${escapeHtml(item.title)}">${graphic}</button>`;
    }
    function renderGifColumns(items, priority = false) {
        if (!items.length) return '';
        const columns = [[], []];
        const heights = [0, 0];
        for (const [index, item] of items.entries()) {
            const column = heights[0] <= heights[1] ? 0 : 1;
            columns[column].push(renderTile(item, priority && index < 4));
            heights[column] += 1 / gifRatio(item);
        }
        return `<div class="chat-gif-columns">${columns.map(column => `<div>${column.join('')}</div>`).join('')}</div>`;
    }
    function renderRecents(show) {
        const recent = show ? recentItems.filter(item => item.kind === kind) : [];
        recents.hidden = !recent.length;
        recents.querySelector('.chat-gif-recent-grid').innerHTML = recent.slice(0, 12).map((item, index) => renderTile(item, index < 4)).join('');
    }
    async function search(query, offset = 0) {
        if (!active() || sending) return;
        searchRequest?.abort();
        const request = searchRequest = new AbortController();
        if (!offset) {
            showingRecents = false;
            autoPage = true;
            feedback.textContent = '';
            activeQuery = query;
            nextOffset = null;
            rankingVersion = undefined;
            sponsorPosition = Math.floor(Math.random() * 3) + 2;
            entries.clear();
            grid.replaceChildren();
            more.hidden = true;
            scroller.scrollTop = 0;
            renderRecents(false);
        }
        if (kind === 'sticker') {
            const filter = query.toLowerCase();
            const results = chatStickers.filter(item => `${item.title} ${item.mood}`.toLowerCase().includes(filter));
            grid.innerHTML = `<div class="chat-sticker-grid">${results.map(item => renderTile({ ...item, kind })).join('')}</div>`;
            status.textContent = results.length ? '' : 'No matching stickers. Try a different mood.';
            return;
        }
        status.textContent = 'Loading GIFs…';
        more.disabled = true;
        try {
            const client = await getSupabaseClient();
            if (!active() || request.signal.aborted) return;
            const { data, error } = await client.functions.invoke('gif-search', {
                body: { conversationId: chatId, query, offset, rankingVersion },
                signal: request.signal,
            });
            if (!active() || request !== searchRequest) return;
            if (error || !Array.isArray(data?.items)) {
                autoPage = false;
                more.hidden = false;
                status.textContent = error?.context?.status === 429
                    ? 'GIF search is busy. Try again in a moment.' : 'GIF search is unavailable. Try again later.';
                return;
            }
            nextOffset = Number.isInteger(data.nextOffset) && data.nextOffset > offset ? data.nextOffset : null;
            rankingVersion = data.rankingVersion;
            const seen = new Set([...grid.querySelectorAll('[data-media-choice]')].map(tile => tile.dataset.mediaChoice));
            const matching = data.items.map(readGifsSoItem).filter(Boolean)
                .map(item => ({ ...item, kind: 'gif' })).filter(item => {
                    const key = keyFor(item);
                    if (seen.has(key)) return false;
                    seen.add(key);
                    return true;
                });
            const sponsors = (Array.isArray(data.sponsors) ? data.sponsors : []).map(readGifsSoSponsor).filter(Boolean);
            const sections = [];
            let cursor = 0;
            for (const sponsor of sponsors) {
                if (!matching.length) break;
                const placement = Math.min(matching.length - 1, Math.max(cursor, sponsorPosition * 2));
                if (cursor >= matching.length) break;
                sections.push(renderGifColumns(matching.slice(cursor, placement), offset === 0 && cursor === 0));
                cursor = Math.min(matching.length, placement + 2);
                const name = escapeHtml(`Sponsored: ${sponsor.name}`);
                sections.push(`<div class="chat-gif-sponsored-group">
                  <a class="chat-gif-sponsor" href="${escapeHtml(sponsor.url)}" target="_blank" rel="sponsored noopener noreferrer"
                     aria-label="${name}" title="${name}"><small>Sponsored</small></a>
                  ${renderGifColumns(matching.slice(placement, cursor), offset === 0 && placement === 0)}
                </div>`);
            }
            sections.push(renderGifColumns(matching.slice(cursor), offset === 0 && cursor === 0));
            grid.insertAdjacentHTML('beforeend', sections.join(''));
            status.textContent = seen.size ? '' : 'No matching GIFs. Try “funny” or “thank you”.';
            autoPage = true;
            more.hidden = true;
            if (matching.length) requestAnimationFrame(prefetchMore);
        } catch {
            if (active() && request === searchRequest) {
                autoPage = false;
                more.hidden = false;
                status.textContent = 'GIF search is unavailable. Try again later.';
            }
        } finally {
            if (request === searchRequest) more.disabled = false;
        }
    }
    function setMood(mood) {
        root.querySelectorAll('[data-gif-shortcut]').forEach(button =>
            button.setAttribute('aria-pressed', String(button.dataset.gifShortcut === mood)));
        root.querySelector('[data-gif-recent]').setAttribute('aria-pressed', String(mood === null));
    }
    function showOnlyRecents() {
        searchRequest?.abort();
        searchRequest = null;
        showingRecents = true;
        feedback.textContent = '';
        setMood(null);
        input.value = '';
        nextOffset = null;
        more.hidden = true;
        entries.clear();
        grid.replaceChildren();
        scroller.scrollTop = 0;
        renderRecents(true);
        status.textContent = recents.hidden
            ? `No recent ${kind === 'gif' ? 'GIFs' : 'stickers'} yet.` : '';
    }
    form.addEventListener('submit', event => {
        event.preventDefault();
        const query = input.value.trim();
        if (document.activeElement === input) input.blur();
        setMood(query);
        void search(query);
    });
    function showMediaType() {
        for (const button of root.querySelectorAll('[data-media-tab]')) {
            button.setAttribute('aria-pressed', String(button.dataset.mediaTab === kind));
        }
        input.value = '';
        input.placeholder = kind === 'gif' ? 'Search GIFs' : 'Search stickers';
        input.setAttribute('aria-label', input.placeholder);
        const browse = root.querySelector('[data-gif-shortcut=""]');
        browse.setAttribute('aria-label', kind === 'gif' ? 'Trending' : 'All stickers');
        browse.title = kind === 'gif' ? 'Trending' : 'All stickers';
        if (showingRecents) showOnlyRecents();
        else {
            setMood('');
            void search('');
        }
    }
    root.addEventListener('click', async event => {
        if (sending) return;
        const tab = event.target.closest('[data-media-tab]');
        if (tab && kind !== tab.dataset.mediaTab) {
            kind = tab.dataset.mediaTab;
            showMediaType();
            return;
        }
        const shortcut = event.target.closest('[data-gif-shortcut]');
        if (shortcut) {
            input.value = '';
            setMood(shortcut.dataset.gifShortcut);
            void search(shortcut.dataset.gifShortcut);
        }
        if (event.target.closest('[data-gif-recent]')) showOnlyRecents();
        const tile = event.target.closest('[data-media-choice]');
        const item = entries.get(tile?.dataset.mediaChoice);
        if (!item || !active()) return;
        sending = true;
        tile.disabled = true;
        feedback.textContent = item.kind === 'gif' ? 'Sending GIF…' : 'Sending sticker…';
        try {
            await sendItem(item);
            if (active()) close();
        } catch {
            if (active()) feedback.textContent = 'Could not send. Tap the item to try again.';
        } finally {
            sending = false;
            tile.disabled = false;
        }
    });
    function loadMore() {
        if (active() && nextOffset != null && !more.disabled && !sending) void search(activeQuery, nextOffset);
    }
    function prefetchMore() {
        if (autoPage && scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight < 160) loadMore();
    }
    more.addEventListener('click', () => {
        if (!more.disabled && !sending) void search(activeQuery, nextOffset || 0);
    });
    scroller.addEventListener('scroll', prefetchMore, { passive: true });
    root.querySelector(`[data-media-tab="${kind}"]`).focus();
    showMediaType();
}
