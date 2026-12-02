import { state } from '../core/state.js';
import { createCommunityAccessCache } from '../storage/community-access-cache.js';
import { currentUser } from '../data/sample-data.js';
import { escapeHtml as esc } from '../core/utils.js';
import { getSupabaseClient } from '../storage/supabase.js';
import { mediaBucket } from '../storage/s3-media-access.js';
import { communityVerified, hydrateCommunityRows } from '../storage/community-data.js';
import { avatarLookup } from './cloud-people.js';
import { DEFAULT_AVATAR } from '../core/social.js';
import { openShareDialog, closeShareDialog } from './sharing.js';
import { registerHomePullToRefresh } from './home.js';
import { persistPreferences } from '../storage/preferences.js';
import { REPORT_REASONS } from '../core/reporting.js';
import { submitContentReport } from '../storage/cloud-reports.js';
import { setView } from '../core/navigation.js';
import { actionIcon } from '../components/action-icons.js';
import { downloadCommunityAttachment } from '../storage/community-download.js';
import { observePostVideos, videoSoundButton } from '../media/video.js';
import { showShareFeedback } from '../components/feedback.js';

let dialog, session, busy = false, catalog = [], selected = 'community', entries = [], hasMore = false;
const communityAccess = createCommunityAccessCache();
let accessTimer, pullIndicator, storyAdvanceTimer;
let topicStories = [], watching = [];
let screen = 'feed', savedScroll = 0, uploadPreview;
const threads = new Map();
const accepted = ['image/jpeg','image/png','image/webp','image/gif','video/mp4','video/webm','video/quicktime'];
const relative = time => {
    const minutes = Math.max(0, Math.floor((Date.now() - Date.parse(time)) / 60000));
    return minutes < 1 ? 'Just now' : minutes < 60 ? `${minutes}m ago` : minutes < 1440 ? `${Math.floor(minutes / 60)}h ago` : `${Math.floor(minutes / 1440)}d ago`;
};
const topicName = () => catalog.find(c => c.slug === selected)?.name || 'Community';
function active(ctx) { return ctx && ctx === session && ctx.owner === state.signedInAccountId && dialog?.open; }
function check(ctx) { if (!active(ctx)) throw new Error('Account or page changed'); }
async function clientFor(ctx) { check(ctx); const client = await getSupabaseClient(); check(ctx); return client; }
async function rpc(ctx, name, args) {
    const response = await (await clientFor(ctx)).rpc(name, args); check(ctx);
    if (response.error) throw response.error;
    return response.data;
}
function notice(text, error = false, retry = null) {
    const el = dialog.querySelector('[data-community-notice]');
    if (el) {
        el.textContent = text;
        el.setAttribute('role', error ? 'alert' : 'status');
        if (retry) {
            const button = document.createElement('button');
            button.type = 'button';
            button.textContent = 'Retry';
            button.addEventListener('click', retry, { once: true });
            el.append(button);
        }
    }
}
function revokePreview() { if (uploadPreview) URL.revokeObjectURL(uploadPreview); uploadPreview = null; }
function shell(title, content) {
    window.clearTimeout(storyAdvanceTimer);
    dialog.innerHTML = `<header class="community-top"><button type="button" data-c-back aria-label="Back">‹</button><h2>${esc(title)}</h2><button type="button" data-c-close aria-label="Close Community">×</button></header><p data-community-notice class="community-notice" role="status"></p><div class="community-content">${content}</div>`;
    if (pullIndicator) dialog.querySelector(".community-top").after(pullIndicator);
}
function nav() {
    const topics = [{ slug: 'community', name: 'Community' }, ...catalog.filter(c => c.following && c.slug !== 'community')];
    const tab = c => `<button type="button" data-c-topic="${esc(c.slug)}" aria-current="${selected === c.slug ? 'page' : 'false'}">${esc(c.name)}</button>`;
    return `<nav class="community-interest-nav" aria-label="Community interests">${topics.map(tab).join('')}<button type="button" class="community-add-interest" data-c-directory aria-label="Choose interests">${actionIcon('plus')}<span>Add interests</span></button></nav>`;
}
function media(row, { preview = false, story = false } = {}) {
    if (!row.object_path) return '';
    if (!row.url) return `<p class="community-media-error">Attachment unavailable. <button type="button" data-c-retry-media="${esc(row.id)}">Retry</button></p>`;
    return row.mime_type?.startsWith('video/')
        ? preview ? `<video class="community-entry-media" src="${esc(row.url)}" controls playsinline preload="metadata"></video>`
            : `<div data-inline-video-player><video class="community-entry-media" src="${esc(row.url)}" ${story ? '' : 'data-visible-video'} tabindex="0" aria-label="Video. Press Space to play or pause." muted playsinline preload="metadata"></video>${videoSoundButton}</div>`
        : `<img class="community-entry-media" src="${esc(row.url)}" alt="${esc(row.caption || 'Community photo')}" loading="lazy" decoding="async" />`;
}
function pageFor(row, parent = null) {
    const key = row.id + ':' + (parent || 'root');
    if (!threads.has(key)) {
        const total = parent ? findComment(row, parent)?.replies : row.root_comments ?? row.comments;
        threads.set(key, { rows: parent ? [] : row.comment_preview || [], total: Number(total) || 0 });
    }
    return threads.get(key);
}
function commentMarkup(row, comment, depth = 0, parent = null, last = false) {
    const children = threads.get(row.id + ':' + comment.id);
    const replies = children?.rows || [];
    const hasMore = replies.length < Number(children?.total ?? comment.replies);
    const parentLabel = parent ? `<small class="community-reply-parent">Reply to @${esc(parent.username || 'member')}</small>` : '';
    return `<div class="community-thread${last ? ' community-thread-last' : ''}" data-c-thread="${esc(comment.id)}" data-c-branch="${depth < 3 ? 'nested' : 'compact'}">
      <div class="community-comment-row${replies.length ? ' community-comment-parent' : ''}"><img src="${esc(comment.avatar || DEFAULT_AVATAR)}" alt="" loading="lazy"><div>
        <button type="button" class="community-author-link" data-c-profile="${esc(comment.username)}">@${esc(comment.username || 'member')}</button>
        ${comment.author_id && comment.author_id === row.author_id ? '<span class="community-op-badge" aria-label="Post author">OP</span>' : ''}<time>${esc(relative(comment.created_at))}</time>${parentLabel}
        <p>${esc(comment.body)}</p><div class="community-comment-actions">
        <button type="button" data-c-reply="${esc(comment.id)}" data-c-entry="${esc(row.id)}">Reply</button>
        <button type="button" data-c-report-comment="${esc(comment.id)}" data-c-entry="${esc(row.id)}">Report</button></div>
      </div></div>
      ${replies.length || hasMore ? `<div class="community-thread-children" role="group" aria-label="Replies to @${esc(comment.username || 'member')}">
        ${replies.map((child, index) => commentMarkup(row, child, depth + 1, comment, index === replies.length - 1)).join('')}
        ${hasMore ? `<button type="button" class="community-load-comments" data-c-more-replies="${esc(comment.id)}" data-c-entry="${esc(row.id)}" aria-label="Load more comments in reply to @${esc(comment.username || 'member')}">Load more comments</button>` : ''}
      </div>` : ''}</div>`;
}
function commentsMarkup(row) {
    const page = pageFor(row);
    return `<div class="community-inline-comments" aria-label="Comments on this post"><div class="community-comments-heading"><h4>${Number(row.comments) || 0} ${(Number(row.comments) || 0) === 1 ? 'comment' : 'comments'}</h4><span aria-label="${page.rows.length} top-level comments loaded">${page.rows.length} shown</span></div>${page.rows.map(c => commentMarkup(row,c)).join('')}${page.rows.length < page.total ? `<button type="button" class="community-load-comments" data-c-more-comments="${esc(row.id)}">${page.rows.length === 5 ? 'View more comments' : 'Load more comments'}</button>` : ''}${!page.rows.length ? '<p class="community-empty-comments">Start the conversation.</p>' : ''}</div><form class="community-inline-compose" data-c-comment-form="${esc(row.id)}"><img class="community-compose-avatar" src="${esc(currentUser.avatar || DEFAULT_AVATAR)}" alt="" loading="lazy"><label class="sr-only" for="community-comment-${esc(row.id)}">Add a comment</label><textarea id="community-comment-${esc(row.id)}" name="body" rows="1" maxlength="1000" required placeholder="Add a comment…"></textarea><button type="submit">Send</button></form>`;
}
function post(row) {
    return `<article class="community-post community-feed-post" data-c-post="${esc(row.id)}"><header><button type="button" class="community-post-author" data-c-profile="${esc(row.username)}"><img src="${esc(row.avatar)}" alt="" loading="lazy"><span><strong>@${esc(row.username)}</strong><small>${esc(relative(row.created_at))} · ${esc(row.community_name || topicName())}</small></span></button><details class="community-post-menu"><summary aria-label="Post options">•••</summary><div><button type="button" data-c-report="${esc(row.id)}">Report</button>${row.object_path ? `<button type="button" data-c-download="${esc(row.id)}">Download</button>` : ''}${row.author_id === state.signedInAccountId ? `<button type="button" data-c-delete="${esc(row.id)}">Delete</button>` : ''}</div></details></header>${row.caption ? `<p class="community-caption">${esc(row.caption)}</p>` : ''}${media(row)}<div class="community-post-actions"><button type="button" data-c-like="${esc(row.id)}" aria-pressed="${Boolean(row.liked)}">${actionIcon('like')}<span>${Number(row.likes) || 0}</span></button><button type="button" data-c-comments="${esc(row.id)}">${actionIcon('comment')}<span>${Number(row.comments) || 0}</span></button><button type="button" data-c-share="${esc(row.id)}">${actionIcon('share')}<span>Share</span></button></div><div data-c-comments-host="${esc(row.id)}">${commentsMarkup(row)}</div></article>`;
}
function drawFeed() {
    screen = 'feed';
    const following = selected === 'community' || catalog.find(c => c.slug === selected)?.following;
    shell(topicName(), `${nav()}${storyStrip(following)}${following ? `<button type="button" class="community-create-prompt" data-c-create><img src="${esc(currentUser.avatar || DEFAULT_AVATAR)}" alt=""><span>Share an idea or photo…</span>${actionIcon('plus')}</button>` : `<section class="community-topic-intro"><h3>${esc(topicName())}</h3><p>${esc(catalog.find(c => c.slug === selected)?.description || '')}</p><button type="button" data-c-follow="${esc(selected)}">Follow this interest</button></section>`}<div class="community-feed-toolbar"><h3>${selected === 'community' ? 'Community posts' : esc(topicName())}</h3></div><div class="community-feed" data-c-feed>${entries.map(post).join('') || '<p class="community-feed-empty">No posts yet. Share the first idea.</p>'}</div>${hasMore ? '<button type="button" class="community-load-posts" data-c-more-posts>Load older posts</button>' : ''}`);
    observePostVideos(dialog);
}
async function loadFeed(ctx, more = false, targetId = null) {
    const last = more ? entries.at(-1) : null;
    const data = await rpc(ctx, 'community_posts_page', { target: selected, before_time: last?.created_at || null, before_id: last?.id || null, target_id: targetId });
    const rows = await hydrateCommunityRows(await clientFor(ctx), data || []); check(ctx);
    hasMore = !targetId && rows.length === 20;
    if (more) {
        const extra = rows.filter(row => !entries.some(e => e.id === row.id)); entries.push(...extra);
        dialog.querySelector('[data-c-feed]').insertAdjacentHTML('beforeend', extra.map(post).join(''));
        observePostVideos(dialog);
        const button = dialog.querySelector('[data-c-more-posts]'); if (button) button.hidden = !hasMore;
    } else {
        entries = rows; threads.clear();
        if (targetId && rows[0]) selected = rows[0].community_slug;
        await loadTopicStories(ctx);
        drawFeed();
        if (targetId && !rows.length) notice('This Community post is unavailable.', true);
    }
}
async function loadTopicStories(ctx) {
    topicStories = [];
    if (selected === 'community') return;
    const { data, error } = await (await clientFor(ctx)).from('community_entries')
        .select('id,author_id,caption,object_path,mime_type,media_namespace,created_at,expires_at,author:profiles!community_entries_author_id_fkey!inner(username,display_name,avatar_path)')
        .eq('community_slug', selected).eq('kind', 'story').gt('expires_at', new Date().toISOString())
        .order('created_at', { ascending: false }).order('id', { ascending: false }).limit(50);
    check(ctx);
    if (error) return;
    const rows = data.map(row => ({ ...row, ...row.author }));
    const avatars = await avatarLookup(await clientFor(ctx), rows).catch(() => new Map());
    check(ctx);
    topicStories = rows.map(row => ({ ...row, avatar: avatars.get(row.avatar_path) || DEFAULT_AVATAR }));
}

function storyStrip(following) {
    if (selected === 'community') return '';
    const groups = new Map();
    for (const story of topicStories) {
        if (Date.parse(story.expires_at) <= Date.now()) continue;
        if (!groups.has(story.author_id)) groups.set(story.author_id, []);
        groups.get(story.author_id).push(story);
    }
    const items = [...groups].map(([author, stories]) => {
        const newest = stories[0], seen = stories.every(story => state.seenStoryIds.has('community:' + story.id));
        return `<button type="button" class="story-item" data-c-watch-story="${esc(author)}"><span class="story-ring has-story ${seen ? 'seen-story' : ''}"><img src="${esc(newest.avatar)}" alt=""></span><span>@${esc(newest.username)}</span></button>`;
    }).join('');
    return `<section class="community-topic-stories" aria-label="${esc(topicName())} Stories">${following ? '<button type="button" class="community-primary" data-c-add-story>Add story</button>' : ''}${items}</section>`;
}

async function showTopicStory(ctx, index) {
    const item = watching[index];
    if (!item) { drawFeed(); dialog.scrollTop = savedScroll; return; }
    if (Date.parse(item.expires_at) <= Date.now()) { await showTopicStory(ctx, index + 1); return; }
    const [row] = await hydrateCommunityRows(await clientFor(ctx), [item]);
    check(ctx);
    screen = 'story';
    shell(topicName() + ' stories', `<section class="community-story-view"><p>@${esc(row.username)} · ${esc(relative(row.created_at))}</p>${media(row, { story: true })}<p>${esc(row.caption)}</p><div class="community-story-controls"><button type="button" data-c-story-index="${index - 1}" ${index === 0 ? 'disabled' : ''}>Previous</button><button type="button" data-c-story-index="${index + 1}">${index + 1 < watching.length ? 'Next' : 'Done'}</button></div></section>`);
    const attachment = dialog.querySelector('.community-story-view .community-entry-media');
    const next = () => {
        if (active(ctx) && screen === 'story' && attachment?.isConnected && !busy)
            void run(current => showTopicStory(current, index + 1));
    };
    const seen = () => {
        if (!active(ctx) || !attachment.isConnected || Date.parse(item.expires_at) <= Date.now()) return;
        state.seenStoryIds.add('community:' + row.id);
        persistPreferences();
        if (attachment.tagName === 'IMG') storyAdvanceTimer = window.setTimeout(next, 6000);
    };
    if (attachment?.tagName === 'VIDEO') {
        attachment.addEventListener('playing', seen, { once: true });
        attachment.addEventListener('ended', next, { once: true });
        attachment.play().catch(() => {});
    }
    else if (attachment?.complete && attachment.naturalWidth) seen();
    else attachment?.addEventListener('load', seen, { once: true });
}

function drawDirectory() {
    screen = 'directory'; savedScroll = dialog.scrollTop;
    shell('Choose interests', `<p class="community-directory-intro">Follow the topics you want to keep close.</p><div class="community-directory">${catalog.filter(c => c.slug !== 'community').map(c => `<button type="button" data-c-follow="${esc(c.slug)}" aria-pressed="${Boolean(c.following)}"><span class="community-interest-mark" aria-hidden="true">${esc(c.name.slice(0,2).toUpperCase())}</span><strong>${esc(c.name)}</strong><small>${c.following ? 'Following ✓' : 'Follow'}</small></button>`).join('')}</div><button type="button" class="community-primary" data-c-done-interests>Done</button>`);
}
function drawComposer(kind = 'post') {
    screen = 'compose'; savedScroll = dialog.scrollTop;
    shell(kind === 'story' ? 'Add story' : 'Create a post', `<form class="community-new-post" data-c-post-form data-kind="${kind}"><p>Share with ${esc(topicName())}.</p><label>Your idea<textarea name="caption" rows="5" maxlength="2200" placeholder="What would you like to share?"></textarea></label><label class="community-file-label">Add a photo or video (optional)<input type="file" name="media" accept="${accepted.join(',')}"></label><div data-c-upload-preview></div><p class="community-composer-help">Text, a photo, or a video · up to 50 MB</p><button type="submit" class="community-primary">${kind === 'story' ? 'Share story' : 'Publish post'}</button></form>`);
}
function publish(ctx, form) {
    if (!active(ctx)) return;
    const caption = form.elements.caption.value.trim(), file = form.elements.media.files[0];
    const kind = form.dataset.kind || 'post';
    if (kind === 'story' && (selected === 'community' || !file)) { notice('Choose a photo or video for your story.', true); return; }
    if ((!caption && !file) || (file && (!accepted.includes(file.type) || file.size > 50000000))) { notice('Write an idea or choose a supported photo/video up to 50 MB.', true); return; }
    const id = crypto.randomUUID(), slug = selected;
    const path = file ? `${ctx.owner}/${id}/media` : null;
    let uploaded = false, working = false;
    const onFeed = () => active(ctx) && selected === slug && screen === 'feed';
    const sameOwner = () => state.signedInAccountId === ctx.owner;
    const report = (message, retry) => {
        if (active(ctx)) notice(message, Boolean(retry), retry);
        else showShareFeedback(message, { retry });
    };
    revokePreview();
    drawFeed();
    dialog.scrollTop = savedScroll;
    const send = async () => {
        if (working || !sameOwner()) return;
        working = true;
        report(kind === 'story' ? 'Sharing Story…' : 'Publishing post…');
        try {
            const client = await getSupabaseClient();
            if (!sameOwner()) return;
            if (file && !uploaded) {
                const upload = await mediaBucket(client,'post-images').upload(path,file,{contentType:file.type});
                if (upload.error && Number(upload.error.statusCode ?? upload.error.status) !== 409) throw upload.error;
                uploaded = true;
            }
            if (!sameOwner()) return;
            const inserted = await client.from('community_entries').insert({ id, community_slug:slug, author_id:ctx.owner,
                kind, caption, object_path:path, mime_type:file?.type || null, media_namespace:'post-images' });
            if (inserted.error && inserted.error.code !== '23505') throw inserted.error;
        } catch {
            if (sameOwner()) report(kind === 'story' ? 'Could not share this Story.' : 'Could not publish this post.', send);
            return;
        } finally {
            working = false;
        }
        if (!sameOwner()) return;
        const confirmation = kind === 'story' ? 'Story shared.' : 'Post published.';
        if (onFeed() && !busy && ![...dialog.querySelectorAll('[data-c-comment-form] textarea')].some(input => input.value)) {
            const offset = dialog.scrollTop;
            await run(async current => {
                try { await loadFeed(current); dialog.scrollTop = offset; report(confirmation); }
                catch { report(confirmation + ' Pull down to refresh the feed.'); }
            });
        } else {
            report(confirmation);
        }
    };
    void send();
}
function updateComments(row) {
    const host = dialog.querySelector(`[data-c-comments-host="${row.id}"]`);
    const previous = host?.querySelector('[data-c-comment-form]');
    const saved = previous && { value: previous.elements.body.value, data: {...previous.dataset},
        reply: previous.querySelector('[data-c-reply-label]')?.outerHTML,
        focused: document.activeElement === previous.elements.body };
    if (host) {
        host.innerHTML = commentsMarkup(row);
        if (saved) {
            const form = host.querySelector('[data-c-comment-form]');
            form.elements.body.value = saved.value; Object.assign(form.dataset,saved.data);
            if (saved.reply) form.insertAdjacentHTML('afterbegin',saved.reply);
            if (saved.focused) form.elements.body.focus({preventScroll:true});
        }
    }
    const counter = dialog.querySelector(`[data-c-comments="${row.id}"] span`); if (counter) counter.textContent = row.comments;
}
function findComment(row, id) {
    for (const [key,page] of threads) if (key.startsWith(row.id + ':')) { const found = page.rows.find(c => c.id === id); if (found) return found; }
}
async function loadComments(ctx,row,parent = null) {
    const page = pageFor(row,parent), last = page.rows.at(-1);
    const count = !parent && page.rows.length === 5 ? 15 : 20;
    const data = await rpc(ctx,'community_comment_page',{ target:row.id,parent,before_time:last?.created_at || null,before_id:last?.id || null,page_size:count }) || [];
    const avatars = await avatarLookup(await clientFor(ctx),data); check(ctx);
    const loaded = new Set(page.rows.map(comment => comment.id));
    page.rows.push(...data.filter(comment => !loaded.has(comment.id)).map(comment => ({
        ...comment, avatar: avatars.get(comment.avatar_path) || DEFAULT_AVATAR,
    })));
    if (data.length < count) page.total = page.rows.length;
    updateComments(row);
}
function startReply(row, id) {
    const comment = findComment(row,id); if (!comment) return;
    const host = dialog.querySelector(`[data-c-comments-host="${row.id}"]`);
    let form = host.querySelector('[data-c-comment-form]');
    if (!form.dataset.parentId) form.dataset.originalDraft = form.elements.body.value;
    form.dataset.parentId = id;
    form.querySelector('[data-c-reply-label]')?.remove();
    form.insertAdjacentHTML('afterbegin',`<div class="community-reply-label" data-c-reply-label>Replying to @${esc(comment.username)}<button type="button" data-c-cancel-reply="${esc(row.id)}">Cancel</button></div>`);
    form.elements.body.value = ''; form.elements.body.focus();
}
async function submitComment(ctx,form) {
    const row = entries.find(row => row.id === form.dataset.cCommentForm); if (!row) return;
    const body = form.elements.body.value.trim(); if (!body) return;
    const parent = form.dataset.parentId || null;
    const id = form.dataset.pendingBody === body && form.dataset.pendingParent === (parent || '') ? form.dataset.pendingId : crypto.randomUUID();
    Object.assign(form.dataset,{ pendingBody:body,pendingParent:parent || '',pendingId:id });
    const response = await (await clientFor(ctx)).from('community_comments').insert({id,entry_id:row.id,author_id:ctx.owner,parent_id:parent,body}); check(ctx);
    if (response.error && response.error.code !== '23505') throw response.error;
    const page = pageFor(row,parent);
    const comment = {id,entry_id:row.id,parent_id:parent,author_id:ctx.owner,username:currentUser.handle.replace(/^@/,''),body,avatar:currentUser.avatar,created_at:new Date().toISOString(),replies:0};
    if (!page.rows.some(c=>c.id===id)) {
        page.rows.unshift(comment);
        row.comments = Number(row.comments) + 1;
        page.total++;
        const target = parent && findComment(row, parent);
        if (target) target.replies = page.total;
    }
    const originalDraft = parent ? form.dataset.originalDraft || '' : '';
    delete form.dataset.parentId; delete form.dataset.originalDraft;
    delete form.dataset.pendingBody; delete form.dataset.pendingParent; delete form.dataset.pendingId;
    form.querySelector('[data-c-reply-label]')?.remove(); form.elements.body.value=originalDraft;
    updateComments(row);
    dialog.querySelector(`[data-c-comment-form="${row.id}"]`).elements.body.value = originalDraft;
}
function drawReport(id,kind = 'community_post') {
    screen='report'; savedScroll=dialog.scrollTop;
    shell('Report content',`<form class="community-report-form" data-c-report-form="${esc(id)}" data-kind="${kind}"><fieldset><legend>Why are you reporting this?</legend>${REPORT_REASONS.map(([value,label])=>`<label><input type="radio" name="reason" value="${value}" required>${esc(label)}</label>`).join('')}</fieldset><label>Details (optional)<textarea name="details" maxlength="500" rows="3"></textarea></label><button type="submit" class="community-primary">Submit report</button></form>`);
}
async function act(ctx,button) {
    if (button.hasAttribute('data-c-back') || button.hasAttribute('data-c-done-interests')) { revokePreview();drawFeed();dialog.scrollTop=savedScroll;return; }
    if (button.hasAttribute('data-c-directory')) { drawDirectory();return; }
    if (button.hasAttribute('data-c-add-story')) { drawComposer('story'); return; }
    if (button.dataset.cWatchStory) {
        savedScroll = dialog.scrollTop;
        watching = topicStories.filter(story => story.author_id === button.dataset.cWatchStory && Date.parse(story.expires_at) > Date.now());
        await showTopicStory(ctx, 0);
        return;
    }
    if (button.dataset.cStoryIndex !== undefined) { await showTopicStory(ctx, Number(button.dataset.cStoryIndex)); return; }
    if (button.hasAttribute('data-c-create')) { drawComposer();return; }
    if (button.dataset.cTopic) { selected=button.dataset.cTopic;await loadFeed(ctx);dialog.scrollTop=0;return; }
    if (button.dataset.cFollow) {
        const slug=button.dataset.cFollow,topic=catalog.find(c=>c.slug===slug),client=await clientFor(ctx);
        const response=topic.following ? await client.from('community_subscriptions').delete().eq('community_slug',slug).eq('user_id',ctx.owner)
            : await client.from('community_subscriptions').insert({community_slug:slug,user_id:ctx.owner});check(ctx);
        if (response.error) throw response.error;
        catalog=await rpc(ctx,'community_directory');if(screen==='directory')drawDirectory();else drawFeed();return;
    }
    if (button.hasAttribute('data-c-more-posts')) {await loadFeed(ctx,true);return;}
    if (button.dataset.cProfile) { const handle='@'+button.dataset.cProfile;dialog.close();state.profileHandle=handle;state.activeProfileSection='posts';setView('profile');return; }
    const id=button.dataset.cEntry || button.dataset.cLike || button.dataset.cComments || button.dataset.cShare || button.dataset.cMoreComments || button.dataset.cCancelReply || button.dataset.cReport || button.dataset.cDownload || button.dataset.cDelete || button.dataset.cRetryMedia;
    const row=entries.find(row=>row.id===id);if(!row)return;
    if(button.dataset.cLike){
        const client=await clientFor(ctx),q=client.from('community_likes');
        const response=row.liked?await q.delete().eq('entry_id',row.id).eq('user_id',ctx.owner):await q.insert({entry_id:row.id,user_id:ctx.owner});check(ctx);
        if(response.error)throw response.error;
        row.likes=Number(row.likes)+(row.liked?-1:1);row.liked=!row.liked;
        button.setAttribute('aria-pressed',String(row.liked));button.querySelector('span').textContent=row.likes;
    }else if(button.dataset.cComments){const form=dialog.querySelector(`[data-c-comment-form="${row.id}"]`);form.elements.body.focus();if(pageFor(row).rows.length===5&&pageFor(row).total>5)await loadComments(ctx,row);}
    else if(button.dataset.cMoreComments)await loadComments(ctx,row);
    else if(button.dataset.cReply)startReply(row,button.dataset.cReply);
    else if(button.dataset.cCancelReply){const form=dialog.querySelector(`[data-c-comment-form="${row.id}"]`);form.elements.body.value=form.dataset.originalDraft||'';delete form.dataset.parentId;form.querySelector('[data-c-reply-label]')?.remove();}
    else if(button.dataset.cMoreReplies)await loadComments(ctx,row,button.dataset.cMoreReplies);
    else if(button.dataset.cReportComment)drawReport(button.dataset.cReportComment,'community_comment');
    else if(button.dataset.cReport)drawReport(row.id);
    else if(button.dataset.cShare) openShareDialog(row, 'community', dialog);
    else if(button.dataset.cDelete){if(!window.confirm('Delete this Community post and its comments?'))return;const client=await clientFor(ctx);const response=await client.from('community_entries').delete().eq('id',row.id).eq('author_id',ctx.owner);check(ctx);if(response.error)throw response.error;entries=entries.filter(e=>e.id!==row.id);drawFeed();if(row.object_path){const bucket=row.media_namespace==='community-media'?client.storage.from('community-media'):mediaBucket(client,row.media_namespace);const removed=await bucket.remove([row.object_path]);check(ctx);if(removed.error)notice('Post deleted. File cleanup can be retried later.',true);}}
    else if(button.dataset.cRetryMedia){const hydrated=await hydrateCommunityRows(await clientFor(ctx),[row]);check(ctx);Object.assign(row,hydrated[0]);const article=dialog.querySelector(`[data-c-post="${row.id}"]`);article.outerHTML=post(row);observePostVideos(dialog);}
    else if(button.dataset.cDownload){const hydrated=await hydrateCommunityRows(await clientFor(ctx),[row]);check(ctx);const url=hydrated[0]?.url;if(!url)throw new Error('Attachment unavailable');await downloadCommunityAttachment(url,`community-${row.id}.${row.mime_type.split('/')[1].replace('jpeg','jpg')}`,row.mime_type);check(ctx);notice('Download requested. Check your downloads.');}
}
async function run(work,control) {
    if(busy||!session)return;const ctx=session;busy=true;if(control)control.disabled=true;
    try{await work(ctx);}catch(error){if(active(ctx))notice(/function|schema cache|relation/i.test(error?.message||'')?'Community update is not installed on the server yet.':'Could not complete this action. Please try again.',true);}
    finally{if(session===ctx){busy=false;if(control?.isConnected&&!control.dataset.sent)control.disabled=false;}}
}
function mount() {
    if(dialog)return;
    dialog=document.createElement('dialog');dialog.className='communities-page community-discussion-page';dialog.setAttribute('aria-label','Community');document.body.append(dialog);
    pullIndicator = document.createElement('p');
    pullIndicator.className = 'community-pull-indicator';
    pullIndicator.hidden = true;
    pullIndicator.setAttribute('role', 'status');
    registerHomePullToRefresh(dialog, pullIndicator, () => run(ctx => loadFeed(ctx)),
        target => screen === 'feed' && !busy && !target.closest('button, input, textarea, video, details, .share-backdrop') ? dialog : null,
        () => dialog.querySelector('.community-content'));
    dialog.addEventListener('close',()=>{window.clearTimeout(storyAdvanceTimer);if (dialog.querySelector('.share-backdrop:not([hidden])')) closeShareDialog();session=null;busy=false;window.clearInterval?.(accessTimer);revokePreview();dialog.querySelectorAll('video').forEach(v=>v.pause());if(window.history.state?.communities)window.history.back();});
    dialog.addEventListener('click',event=>{const button=event.target.closest('button');if(!button||button.closest('.share-backdrop, [data-inline-video-player], [data-community-notice]'))return;if(button.hasAttribute('data-c-close')||(button.hasAttribute('data-c-back')&&screen==='feed')){dialog.close();return;}void run(ctx=>act(ctx,button),button);});
    dialog.addEventListener('submit',event=>{event.preventDefault();const form=event.target;
        if(form.hasAttribute('data-c-post-form')){if(!busy)publish(session,form);return;}
        void run(async ctx=>{
        if(form.hasAttribute('data-c-comment-form'))await submitComment(ctx,form);
        else if(form.hasAttribute('data-c-report-form')){await submitContentReport({kind:form.dataset.kind,ref:form.dataset.cReportForm},form.elements.reason.value,form.elements.details.value);check(ctx);drawFeed();dialog.scrollTop=savedScroll;notice('Report submitted. Track its outcome in Reported activities.');}
    },form.querySelector('[type=submit]'));});
    dialog.addEventListener('change',event=>{if(!event.target.matches('input[type=file]'))return;revokePreview();const file=event.target.files[0];if(!file)return;if(!accepted.includes(file.type)||file.size>50000000){event.target.value='';notice('Choose a supported file up to 50 MB.',true);return;}uploadPreview=URL.createObjectURL(file);dialog.querySelector('[data-c-upload-preview]').innerHTML=media({id:'preview',object_path:'preview',url:uploadPreview,mime_type:file.type,caption:'Upload preview'}, { preview: true });});
    dialog.addEventListener('error',event=>{const el=event.target;if(!el.matches?.('.community-entry-media'))return;const article=el.closest('[data-c-post]');if(!article)return;el.outerHTML=`<p class="community-media-error">Attachment could not load. <button type="button" data-c-retry-media="${esc(article.dataset.cPost)}">Retry</button></p>`;},true);
}
export async function openCommunityFeed(targetId = null) {
    mount();if(dialog.open)return;session={owner:state.signedInAccountId};selected='community';entries=[];threads.clear();busy=false;screen='feed';
    const verified = communityAccess.has(state.signedInAccountId, state.ageVerification);
    shell('Community',`<p class="community-feed-empty">${verified ? 'Loading Community…' : 'Checking your account…'}</p>`);dialog.showModal();
    if(!window.history.state?.communities)window.history.pushState({...window.history.state,communities:true},'');
    if (state.offlinePreview) { shell('Community', '<p class="community-feed-empty">Connect to the internet to open Community.</p>'); return; }
    if(!state.signedInAccountId||state.deletionRequestedAt){shell('Community','<section class="community-locked"><h3>Verified accounts only</h3><p>Sign in and complete account verification to join Community.</p></section>');return;}
    await run(async ctx=>{
        const verification=await communityAccess.read(ctx.owner,state.ageVerification,()=>rpc(ctx,'my_age_verification'));check(ctx);
        if(verification?.status!=='approved'||!['13_17','adult'].includes(verification.range)){shell('Community','<section class="community-locked"><h3>Verification required</h3><p>Community opens after your account verification is approved.</p></section>');return;}
        state.ageVerification=verification;
        if(!communityVerified())return;
        window.clearInterval?.(accessTimer);
        accessTimer=window.setInterval?.(()=>{if(dialog.open&&(!active(ctx)||!communityVerified()))dialog.close();},1000);
        catalog=await rpc(ctx,'community_directory');await loadFeed(ctx,false,targetId);
    });
}
export function registerCommunityFeedEvents() {
    window.addEventListener('popstate',()=>{if(dialog?.open&&!window.history.state?.communities)dialog.close();});
    document.addEventListener('click',event=>{if(event.target.closest('[data-open-communities]'))void openCommunityFeed();});
    document.addEventListener('verified-age-band-change',()=>{communityAccess.clear();if(dialog?.open)dialog.close();});
}
