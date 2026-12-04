import { renderLiveCircles } from './live-broadcasts.js';
import { renderStoryDrafts } from './story-drafts.js';
import { canViewStory, isFollowing, mayInteract, canViewMedia, mediaNeedsWarning, DEFAULT_AVATAR } from '../core/social.js';
import { showShareFeedback } from '../components/feedback.js';
import { persistSession } from '../storage/local-session.js';
import { state } from '../core/state.js';
import { escapeHtml, toDateTimeLocalValue } from '../core/utils.js';
import { currentUser, posts } from '../data/sample-data.js';
import { updateSoundButton } from '../media/video.js';
import { persistActiveStories } from '../storage/browser-storage.js';
import { cloudStoryAllowsReplies, deleteCloudStory, loadCloudStories, loadCloudStorySettings, loadCloudStoryLiked, loadCloudStoryViewCount, publishCloudStory, recordCloudStoryEngagement } from '../storage/cloud-stories.js';
import { persistPreferences } from '../storage/preferences.js';
import { applyStoryComposition, storyRepostSourceComposition, storyVideoRange } from './story-composition.js';
import { syncStoryOptionButtons, openStoryExitDialog, closeStoryExitDialog } from './story-options.js';
import { stopStoryCamera } from './story-camera.js';
import { recordStoryMentions } from './notifications.js';
import { getPublicHashtagStories } from '../core/hashtags.js';
window.addEventListener('live-broadcasts-updated', () => { if (state.currentView === 'home') renderStories(); });
let storyCreatorTrigger;
let storyHistoryEntryOpen = false;
let hashtagViewerClosed = null;
let publishingCloudStory = false;
let storyViewCountTimer;
const removingCloudStories = new Set();

window.addEventListener('popstate', () => {
    if (!storyHistoryEntryOpen) return;
    storyHistoryEntryOpen = false;
    if (!document.querySelector('.story-viewer-backdrop').hidden)
        closeStoryViewer({ fromHistory: true });
});

export function getStoryGroups({ includeMuted = false, includeHandle = null } = {}) {
    const groupedStories = new Map();
    [...state.stories, ...(includeHandle ? state.inboxStories.filter(story => story.handle === includeHandle && !state.stories.some(item => item.id === story.id)) : [])].forEach((story) => {
        if (!Number.isFinite(story.expiresAt)) {
            story.createdAt = Date.now();
            story.expiresAt = story.createdAt + state.storyLifetimeMs;
        }
        if (!state.storyExpiryTimers.has(story.id)) {
            state.storyExpiryTimers.set(story.id, window.setTimeout(() => expireStory(story.id), Math.max(0, story.expiresAt - Date.now())));
        }
        const muted = state.mutedStoryHandles.has(story.handle);
        if (!canViewStory(story) || (muted && !includeMuted)) return;
        if (story.expiresAt <= Date.now())
            return;
        if (!story.mine && story.handle !== currentUser.handle && story.handle !== includeHandle &&
            !(story.cloudOwnerId ? state.cloudFollowingIds?.has(story.cloudOwnerId) : isFollowing(story.handle)))
            return;
        const group = groupedStories.get(story.handle) || { handle: story.handle, user: story.user, avatar: story.avatar, stories: [], muted };
        group.stories.push(story);
        groupedStories.set(story.handle, group);
    });
    return [...groupedStories.values()];
}

export function expireStory(id) {
    state.storyExpiryTimers.delete(id);
    const story = [...state.stories, ...state.inboxStories].find(item => item.id === id);
    if (!story || story.expiresAt > Date.now())
        return;
    state.stories = state.stories.filter(item => item.id !== id);
    state.inboxStories = state.inboxStories.filter(item => item.id !== id);
    const retainedMedia = new Set([
        ...state.storyHighlights.flatMap((highlight) => highlight.stories.map((item) => item.media)),
        ...state.stories.map(item => item.media),
    ]);
    if (story.media?.startsWith("blob:") && !retainedMedia.has(story.media))
        URL.revokeObjectURL(story.media);
    if (state.activeStorySequence[state.activeStoryIndex]?.id === id && !state.activeStorySequence[state.activeStoryIndex]?.fromHighlight) {
        if (state.activeStoryHashtag) showStoryAtIndex(state.activeStoryIndex);
        else closeStoryViewer();
    }
    persistActiveStories().catch((error) => {
        console.error("Could not update expired stories in browser storage", error);
        showShareFeedback("An expired story couldn't be removed from browser storage.");
    });
    renderStories();
    showShareFeedback(story.handle === currentUser.handle
        ? "Your story expired after 24 hours."
        : `${story.user}'s story expired after 24 hours.`);
}

export function renderOwnStoryTile(ownStories) {
    const ownStoriesSeen = ownStories?.stories.some(story => state.seenStoryIds.has(story.id));
    return `
    <div class="story-own-group"><button class="story-item story-own" type="button" data-story-owner="${escapeHtml(currentUser.handle)}">
      <span class="story-ring ${ownStories ? `has-story ${ownStoriesSeen ? "seen-story" : ""}` : ""}">
        <img src="${escapeHtml(currentUser.avatar)}" alt="" />
        ${ownStories ? "" : '<span class="story-add-badge" aria-hidden="true">+</span>'}
      </span>
      <span>${ownStories ? "Your story" : state.scheduledStories.size || state.hasScheduledCloudStory ? "Scheduled story" : "Add story"}</span>
    </button>${ownStories ? '<button class="story-add-control" type="button" aria-label="Add story"><span aria-hidden="true">+</span></button>' : ''}</div>`;
}

let renderedStoryStrip;

export function renderStories() {
    const list = document.getElementById("stories-list");
    const groups = getStoryGroups({ includeMuted: true });
    const ownStories = groups.find((group) => group.handle === currentUser.handle);
    const otherStories = groups.filter((group) => group.handle !== currentUser.handle && !group.muted);
    const mutedStories = groups.filter((group) => group.handle !== currentUser.handle && group.muted);
    const markup = `
    ${renderOwnStoryTile(ownStories)}
    ${renderLiveCircles()}
    ${otherStories.map((group) => {
      const allSeen = group.stories.every((story) => state.seenStoryIds.has(story.id));
      return `
      <button class="story-item" type="button" aria-description="Hold for mute options; Shift+F10 on a keyboard" data-story-owner="${escapeHtml(group.handle)}">
        <span class="story-ring has-story ${allSeen ? "seen-story" : ""}"><img src="${escapeHtml(group.avatar)}" alt="" /></span>
        <span>${escapeHtml(group.user)}</span>
      </button>
    `;
    }).join("")}
    ${mutedStories.length ? `<div class="story-muted-section" aria-label="Muted stories"><span class="story-muted-label">Muted stories</span>${mutedStories.map((group) => `
      <button class="story-item story-muted-item" type="button" aria-description="Hold for unmute options; Shift+F10 on a keyboard" data-story-owner="${escapeHtml(group.handle)}" data-story-muted="true" aria-label="${escapeHtml(group.user)}, muted stories">
        <span class="story-ring has-story story-muted-ring"><img src="${escapeHtml(group.avatar)}" alt="" /></span>
        <span>${escapeHtml(group.user)}</span>
      </button>`).join("")}</div>` : ''}
  `;
    if (markup !== renderedStoryStrip) {
        list.innerHTML = markup;
        renderedStoryStrip = markup;
    }
    if (state.currentView === 'messages') document.dispatchEvent?.(new Event('stories-updated'));
}

export function openStoryCreator() {
    if (!mayInteract()) { showShareFeedback('Approval is required to publish stories.'); return; }
    stopStoryCamera();
    storyCreatorTrigger = document.activeElement;
    state.pendingStoryMedia = null;
    state.storyUploadSelection = null;
    if (state.storyUploadInputFallback?.timer) window.clearTimeout(state.storyUploadInputFallback.timer);
    state.storyUploadInputFallback = null;
    state.activeStoryDraftId = null;
    setStoryCreationStep(false);
    document.getElementById('story-upload').value = '';
    document.getElementById('story-schedule-time').value = '';
    document.getElementById('story-audience').value = 'all';
    syncStoryOptionButtons();
    document.querySelector('.story-draft-list').hidden = true;
    document.querySelector('.story-choose-drafts').setAttribute('aria-expanded', 'false');
    document.querySelector('.story-media-choices').hidden = false;
    document.querySelector('.story-camera-panel').hidden = true;
    const recordButton=document.querySelector('.story-camera-record');
    recordButton.disabled=false;recordButton.dataset.recording='false';recordButton.textContent='Record video';
    document.querySelector('.story-camera-capture').disabled=false;document.querySelector('.story-camera-switch').disabled=false;
    document.querySelector('.story-selected-preview').replaceChildren();
    document.getElementById('story-caption').value = '';
    document.querySelector('.story-publish-selected').disabled = true;
    document.querySelector('.story-save-draft').disabled = true;
    renderStoryDrafts(true);
    renderStoryPostPicker();
    document.querySelector(".story-create-backdrop").hidden = false;
    document.body.classList.add("story-overlay-open");
    document.querySelector(".story-create-close").focus();
    const scheduleInput = document.getElementById("story-schedule-time");
    scheduleInput.min = toDateTimeLocalValue(new Date(Date.now() + 60000));
}

export function setStoryCreationStep(editing) {
    syncStoryOptionButtons();
    const hasMedia = Boolean(editing && state.pendingStoryMedia);
    const isRepost = Boolean(hasMedia && state.pendingStoryMedia?.repostedFromUser);
    document.querySelector('.story-media-step').hidden = hasMedia;
    document.querySelector('.story-editor-step').hidden = !hasMedia;
    document.querySelector('.story-editor-settings-toggle').hidden = !hasMedia;
    document.querySelector('.story-create-dialog').classList.toggle('story-editing', hasMedia);
    const dialog = document.querySelector('.story-create-dialog');
    dialog.classList.toggle('story-repost-editing', isRepost);
    dialog.classList.toggle('story-reel-share', hasMedia && state.pendingStoryMedia.repostedMediaType === 'reel');
    document.querySelector('.story-create-backdrop').classList.toggle('story-editor-open', hasMedia);
    document.querySelector('.story-create-backdrop').classList.toggle('story-repost-editor-open', isRepost);
    if (!hasMedia) document.querySelector('.story-selected-preview video')?.pause();
    if (!hasMedia) document.querySelectorAll('.story-selected-preview audio').forEach(audio=>audio.pause());
    document.getElementById('story-create-title').textContent = hasMedia ? 'Edit your story' : 'Add to your story';
}

export function closeStoryCreator() {
    if (state.pendingStoryMedia) {
        openStoryExitDialog();
        return;
    }
    stopStoryCamera();
    closeStoryExitDialog();
    document.querySelector('.story-selected-preview video')?.pause();
    document.querySelectorAll('.story-selected-preview audio').forEach(audio=>audio.pause());
    document.querySelector(".story-create-backdrop").hidden = true;
    if (storyCreatorTrigger?.isConnected) storyCreatorTrigger.focus();
    if (document.querySelector(".story-viewer-backdrop").hidden &&
        document.querySelector(".story-settings-backdrop").hidden)
        document.body.classList.remove("story-overlay-open");
}

export function renderStoryPostPicker() {
    const availablePosts = posts.filter((post) => !post.reel && canViewMedia(post) && (post.mine || post.followed || post.public));
    document.querySelector(".story-post-list").innerHTML = availablePosts.map((post) => `
    <button class="story-post-choice" type="button" data-story-post-id="${post.id}">
      <img class="${mediaNeedsWarning(post) ? 'sensitive-picker-image' : ''}" src="${escapeHtml(post.cover || post.media)}" alt="${mediaNeedsWarning(post) ? 'Sensitive content obscured' : ''}" />
      <span><strong>${escapeHtml(post.user)}</strong><small>${escapeHtml(post.caption)}</small></span>
      <span class="story-post-share-icon" aria-hidden="true">＋</span>
    </button>
  `).join("");
}

async function saveConnectedStory(story, scheduledAt) {
    if (publishingCloudStory) { showShareFeedback('Your last Story is still uploading.'); return false; }
    const owner = state.signedInAccountId;
    const requestId = crypto.randomUUID();
    const draftId = state.activeStoryDraftId;
    state.pendingStoryMedia = null;
    state.activeStoryDraftId = null;
    closeStoryCreator();
    document.getElementById('story-schedule-time').value = '';
    const upload = async (retry = false) => {
        if (publishingCloudStory || state.signedInAccountId !== owner || !mayInteract()) return false;
        publishingCloudStory = true;
        showShareFeedback(scheduledAt ? 'Scheduling Story…' : 'Uploading Story…');
        try {
            if (!await publishCloudStory(story, scheduledAt, null, { requestId, retry })) return false;
            if (state.signedInAccountId !== owner) return false;
            if (scheduledAt) state.hasScheduledCloudStory = true;
            if (draftId) {
                state.draftItems = state.draftItems.filter(item => item.id !== draftId);
                void persistSession().catch(() => {});
            }
            showShareFeedback(scheduledAt ? 'Story scheduled.' : 'Added to your story.');
            await loadCloudStories().then(renderStories).catch(() => showShareFeedback('Story saved. Reopen Home to refresh your Stories.'));
            return true;
        } catch (error) {
            if (state.signedInAccountId === owner)
                showShareFeedback(error instanceof Error ? error.message : 'Could not upload this Story.', { retry: () => void upload(true) });
            return false;
        } finally {
            publishingCloudStory = false;
        }
    };
    return upload();
}

export function scheduleOrPublishStory(story) {
    if (!mayInteract()) return false;
    story = { ...story, audience: document.getElementById('story-audience').value, closeFriendHandles: [...state.closeFriendHandles] };
    const scheduleInput = document.getElementById("story-schedule-time");
    if (!scheduleInput.value) {
        if (state.signedInAccountId) return saveConnectedStory(story);
        state.pendingStoryMedia = null;
        addStory(story);
        return true;
    }
    const scheduledAt = new Date(scheduleInput.value).getTime();
    if (!Number.isFinite(scheduledAt) || scheduledAt <= Date.now()) {
        showShareFeedback("Choose a future time to schedule your story.");
        return false;
    }
    if (state.signedInAccountId) return saveConnectedStory(story, scheduledAt);
    const id = story.id || `scheduled-story-${Date.now()}`;
    const scheduledStory = { ...story, id, handle: currentUser.handle, user: currentUser.name, avatar: currentUser.avatar, mine: true };
    const publishWhenReady = () => {
        const remaining = scheduledAt - Date.now();
        if (remaining > 0) {
            state.scheduledStories.get(id).timer = window.setTimeout(publishWhenReady, Math.min(remaining, 2147000000));
            return;
        }
        state.scheduledStories.delete(id);
        const publishedAt = Date.now();
        const publishedStory = { ...scheduledStory, createdAt: publishedAt, expiresAt: publishedAt + state.storyLifetimeMs };
        state.stories.push(publishedStory);
        recordStoryMentions(publishedStory);
        renderStories();
        persistActiveStories().then(() => {
            showShareFeedback("Your scheduled story is now live.");
        }).catch((error) => {
            console.error("Could not save scheduled story", error);
            showShareFeedback("Your story is live, but couldn't be saved in browser storage.");
        });
    };
    state.scheduledStories.set(id, { story: scheduledStory, timer: 0, scheduledAt });
    state.pendingStoryMedia = null;
    state.scheduledStories.get(id).timer = window.setTimeout(publishWhenReady, Math.min(scheduledAt - Date.now(), 2147000000));
    renderStories();
    closeStoryCreator();
    scheduleInput.value = "";
    showShareFeedback(`Story scheduled for ${new Date(scheduledAt).toLocaleString()}.`);
    return true;
}

export async function addStory(story) {
    if (!mayInteract()) return;
    const createdAt = Date.now();
    const publishedStory = {
        ...story,
        id: story.id || `story-${createdAt}`,
        handle: currentUser.handle,
        user: currentUser.name,
        avatar: currentUser.avatar,
        mine: true,
        createdAt,
        expiresAt: createdAt + state.storyLifetimeMs
    };
    state.stories.push(publishedStory);
    recordStoryMentions(publishedStory);
    renderStories();
    closeStoryCreator();
    document.getElementById("story-schedule-time").value = "";
    try {
        await persistActiveStories();
        showShareFeedback(state.signedInAccountId ? "Story saved on this device." : "Added to your story.");
    }
    catch (error) {
        console.error("Could not save story", error);
        showShareFeedback("Your story is live, but couldn't be saved in browser storage.");
    }
}

export function openStorySettings(trigger) {
    const panel = document.querySelector('.story-settings-backdrop');
    const save = panel.querySelector('.story-settings-save');
    const fromEditor = trigger?.classList?.contains('story-editor-settings-toggle') ?? false;
    panel.classList.toggle('story-settings-page', fromEditor);
    if (fromEditor) document.querySelector('.story-create-dialog').inert = true;
    panel.hidden = false;
    const display = () => {
        document.getElementById('story-allow-replies').checked = state.storySettings.allowReplies;
        document.getElementById('story-save-archive').checked = state.storySettings.saveToArchive;
    };
    display();
    panel.querySelector('.story-settings-close').focus();
    const owner = state.signedInAccountId;
    if (!owner) return;
    save.disabled = true;
    void loadCloudStorySettings().then(settings => {
        if (state.signedInAccountId !== owner || panel.hidden) return;
        state.storySettings = settings;
        display();
    }).catch(() => showShareFeedback('Could not load your Story settings.')).finally(() => {
        save.disabled = false;
    });
}

export function closeStorySettings() {
    const panel = document.querySelector('.story-settings-backdrop');
    panel.hidden = true;
    if (panel.classList.contains('story-settings-page')) {
        panel.classList.remove('story-settings-page');
        document.querySelector('.story-create-dialog').inert = false;
        document.querySelector('.story-editor-settings-toggle').focus();
    }
    if (document.querySelector(".story-create-backdrop").hidden &&
        document.querySelector(".story-viewer-backdrop").hidden)
        document.body.classList.remove("story-overlay-open");
}

export function removeOwnStory() {
    if (!mayInteract()) return false;
    const removedIndex = state.activeStoryIndex;
    const story = state.activeStorySequence[removedIndex];
    if (!story || story.handle !== currentUser.handle || story.fromHighlight) return false;
    if (story.cloudContentId) {
        if (removingCloudStories.has(story.id)) return false;
        const owner = state.signedInAccountId;
        removingCloudStories.add(story.id);
        void deleteCloudStory(story).then(() => {
            if (owner === state.signedInAccountId) removeStoryFromView(story);
        }).catch(() => showShareFeedback('Could not remove this Story. Try again.'))
            .finally(() => removingCloudStories.delete(story.id));
        return true;
    }
    return removeStoryFromView(story);
}

function removeStoryFromView(story) {
    const removedIndex = state.activeStoryIndex;
    clearTimeout(state.storyExpiryTimers.get(story.id));
    state.storyExpiryTimers.delete(story.id);
    state.stories = state.stories.filter(item => item.id !== story.id);
    state.seenStoryIds.delete(story.id);
    persistPreferences();
    const removingFromViewer = state.activeStorySequence.some(item => item.id === story.id);
    const remainingStories = state.activeStorySequence.filter(item => item.id !== story.id);
    state.activeStoryGroups.forEach(group => {
        group.stories = group.stories.filter(item => item.id !== story.id);
    });
    state.activeStorySequence = remainingStories;
    renderStories();
    if (removingFromViewer && !document.querySelector('.story-viewer-backdrop').hidden) {
        if (remainingStories.length) showStoryAtIndex(Math.min(removedIndex, remainingStories.length - 1));
        else closeStoryViewer();
    }
    const retainedMedia = new Set([
        ...state.stories.map(item => item.media),
        ...state.storyHighlights.flatMap(highlight => highlight.stories.map(item => item.media)),
        ...[...state.scheduledStories.values()].map(item => item.story.media),
        ...state.draftItems.map(item => item.story?.media),
        state.pendingStoryMedia?.media,
    ]);
    if (story.media?.startsWith('blob:') && !retainedMedia.has(story.media)) URL.revokeObjectURL(story.media);
    persistActiveStories().catch(() => showShareFeedback('Story removal could not be saved.'));
    showShareFeedback('Story removed.');
    return true;
}

export function showStoryOptions(toggle) {
    const menu = document.querySelector(".story-options-menu");
    const rect = toggle.getBoundingClientRect();
    const menuHeight = menu.scrollHeight || 184;
    menu.style.top = `${Math.max(8, Math.min(rect.bottom + 6, window.innerHeight - menuHeight - 8))}px`;
    menu.style.left = `${Math.min(rect.right - 180, window.innerWidth - 188)}px`;
    menu.hidden = false;
    toggle.setAttribute("aria-expanded", "true");
}

export function getRepostMediaFrameSize(media, maxHeightRatio = 0.64) {
    const sourceWidth = media?.videoWidth || media?.naturalWidth;
    const sourceHeight = media?.videoHeight || media?.naturalHeight;
    if (!sourceWidth || !sourceHeight) return null;
    const maxWidth = Math.min(window.innerWidth * 0.78, 390);
    const maxHeight = Math.min(window.innerHeight * maxHeightRatio, 650);
    const scale = Math.min(maxWidth / sourceWidth, maxHeight / sourceHeight);
    return { width: Math.round(sourceWidth * scale), height: Math.round(sourceHeight * scale) };
}

export function fitRepostMediaFrame(frame, media, maxHeightRatio = 0.64) {
    const size = getRepostMediaFrameSize(media, maxHeightRatio);
    if (!size) return null;
    frame.style.width = `${size.width}px`;
    frame.style.height = `${size.height}px`;
    return size;
}

export function createStoryRepostCredit(story) {
    const credit = document.createElement('div');
    credit.className = 'story-repost-credit';
    const avatar = document.createElement('img');
    avatar.src = story.repostedFromAvatar || story.avatar || DEFAULT_AVATAR;
    avatar.addEventListener('error', () => { avatar.src = DEFAULT_AVATAR; }, { once: true });
    avatar.alt = '';
    const names = document.createElement('span');
    const name = document.createElement('strong');
    name.textContent = story.repostedFromUser || 'Original creator';
    names.append(name);
    credit.append(avatar, names);
    return credit;
}

export function openStoryGroup(handle, { allowUnfollowed = false } = {}) {
    if (state.offlinePreview) { showShareFeedback('Connect to the internet to open Stories.'); return; }

    state.activeStoryHashtag = null;
    hashtagViewerClosed = null;
    state.activeStoryHighlightId = null;
    if (handle === currentUser.handle && !getStoryGroups().some(group => group.handle === handle)) {
        openStoryCreator();
        return;
    }
    const allGroups = getStoryGroups({ includeMuted: true, includeHandle: allowUnfollowed ? handle : null });
    const targetGroup = allGroups.find(item => item.handle === handle);
    const targetIsOwn = targetGroup?.handle === currentUser.handle;
    state.activeStoryGroups = allGroups.filter(item =>
        (item.handle === currentUser.handle) === targetIsOwn &&
        (targetIsOwn || Boolean(item.muted) === Boolean(targetGroup?.muted))
    );
    state.activeStoryGroupIndex = state.activeStoryGroups.findIndex((item) => item.handle === handle);
    if (state.activeStoryGroupIndex < 0)
        return;
    state.activeStorySequence = state.activeStoryGroups[state.activeStoryGroupIndex].stories;
    state.activeStoryIndex = 0;
    if (!storyHistoryEntryOpen) {
        window.history.pushState({ ...(window.history.state || {}), instaStoryViewer: true }, '', window.location.href);
        storyHistoryEntryOpen = true;
    }
    document.querySelector(".story-viewer-backdrop").hidden = false;
    document.body.classList.add("story-overlay-open");
    showStoryAtIndex(0);
}

export function openHashtagStories(tag, onClose = null) {
    const stories = getPublicHashtagStories(tag);
    if (!stories.length) { showShareFeedback('No active public Stories with this hashtag.'); return false; }
    state.activeStoryHighlightId = null;
    state.activeStoryHashtag = tag;
    hashtagViewerClosed = onClose;
    state.activeStoryGroups = [{ hashtag: tag, stories }];
    state.activeStoryGroupIndex = 0;
    state.activeStorySequence = stories;
    state.activeStoryIndex = 0;
    if (!storyHistoryEntryOpen) {
        window.history.pushState({ ...(window.history.state || {}), instaStoryViewer: true }, '', window.location.href);
        storyHistoryEntryOpen = true;
    }
    document.querySelector('.story-viewer-backdrop').hidden = false;
    document.body.classList.add('story-overlay-open');
    showStoryAtIndex(0);
    return true;
}

export function renderStoryLikeButton(story) {
    const button = document.querySelector('.story-like-button');
    button.setAttribute('aria-pressed', String(Boolean(story.liked)));
    button.firstChild.textContent = story.liked ? '♥ ' : '♡ ';
}

function renderStoryViewCount(button, count) {
    const label = `${count} ${count === 1 ? 'view' : 'views'}`;
    button.textContent = label;
    button.setAttribute('aria-label', label);
}

function syncStoryEngagement(story, mine, viewersButton, likeButton) {
    window.clearInterval?.(storyViewCountTimer);
    likeButton.disabled = false;
    if (!story.cloudContentId || story.fromHighlight) return;
    const owner = state.signedInAccountId;
    const stillViewing = () => owner === state.signedInAccountId &&
        state.activeStorySequence[state.activeStoryIndex] === story;
    if (mine) {
        const refresh = async () => {
            if (document.hidden || !stillViewing()) return;
            try {
                const count = await loadCloudStoryViewCount(story);
                if (!stillViewing()) return;
                story.cloudViewCount = count;
                renderStoryViewCount(viewersButton, count);
            } catch { /* A later refresh can retry. */ }
        };
        void refresh();
        storyViewCountTimer = window.setInterval?.(refresh, 5000);
        return;
    }
    likeButton.disabled = true;
    void recordCloudStoryEngagement(story, 'view').catch(() => {});
    void loadCloudStoryLiked(story).then(liked => {
        if (!stillViewing()) return;
        story.liked = liked;
        renderStoryLikeButton(story);
    }).catch(() => {}).finally(() => {
        if (stillViewing()) likeButton.disabled = false;
    });
}

let deferredStoryRequest = 0;

export function showStoryAtIndex(index) {
    const request = ++deferredStoryRequest;
    if (state.deletionRequestedAt) { closeStoryViewer(); return; }
    if (state.activeStoryHashtag) {
        const available = new Set(getPublicHashtagStories(state.activeStoryHashtag).map(story => story.id));
        const previous = state.activeStorySequence;
        const removedBeforeTarget = previous.slice(0, Math.max(0, index)).filter(story => !available.has(story.id)).length;
        state.activeStorySequence = previous.filter(story => available.has(story.id));
        if (!state.activeStorySequence.length) { closeStoryViewer(); return; }
        state.activeStoryGroups[0].stories = state.activeStorySequence;
        index -= removedBeforeTarget;
    }
    if (index < 0 || index >= state.activeStorySequence.length) {
        const nextGroupIndex = state.activeStoryGroupIndex + (index < 0 ? -1 : 1);
        if (nextGroupIndex < 0 || nextGroupIndex >= state.activeStoryGroups.length) {
            if (index >= state.activeStorySequence.length)
                closeStoryViewer();
            return;
        }
        state.activeStoryGroupIndex = nextGroupIndex;
        state.activeStorySequence = state.activeStoryGroups[state.activeStoryGroupIndex].stories;
        index = index < 0 ? state.activeStorySequence.length - 1 : 0;
    }
    clearTimeout(state.storyAdvanceTimer);
    state.storyPaused = false;
    state.activeStoryIndex = index;
    const story = state.activeStorySequence[index];
    if (story.deferredMedia) {
        const owner = state.signedInAccountId;
        const group = state.activeStoryGroups[state.activeStoryGroupIndex];
        const current = () => request === deferredStoryRequest && owner === state.signedInAccountId &&
            group === state.activeStoryGroups[state.activeStoryGroupIndex] && !document.querySelector('.story-viewer-backdrop').hidden;
        const stage = document.querySelector('.story-viewer-stage');
        stage.innerHTML = '<p role="status">Loading Story…</p>';
        void loadCloudStories({ storyId: story.id }).then(hydrated => {
            if (!current()) return;
            if (!hydrated) {
                showShareFeedback('This story is no longer available.');
                closeStoryViewer();
                return;
            }
            state.activeStorySequence[index] = hydrated;
            showStoryAtIndex(index);
        }).catch(() => {
            if (current()) {
                showShareFeedback('Could not load this Story. Open it again to retry.');
                closeStoryViewer();
            }
        });
        return;
    }
    const isOwner = story.handle === currentUser.handle;
    document.querySelector('.story-share-button').hidden = isOwner;
    if (!story.fromHighlight) {
        if (!(state.seenStoryIds instanceof Set)) state.seenStoryIds = new Set();
        if (!state.seenStoryIds.has(story.id)) {
            state.seenStoryIds.add(story.id);
            persistPreferences();
            const group = state.activeStoryGroups.find((item) => item.handle === story.handle);
            if ((isOwner && group) || group?.stories.every((item) => state.seenStoryIds.has(item.id))) renderStories();
        }
    }
    const replyForm = document.querySelector('.story-reply-form');
    replyForm.hidden = isOwner || Boolean(story.cloudContentId) || !state.storySettings.allowReplies;
    replyForm.reset();
    if (!isOwner && story.cloudContentId && !story.fromHighlight) {
        const owner = state.signedInAccountId;
        void cloudStoryAllowsReplies(story).then(allowed => {
            if (owner === state.signedInAccountId && state.activeStorySequence[state.activeStoryIndex] === story) {
                replyForm.hidden = !allowed;
            }
        }).catch(() => {});
    }
    document.querySelector('.story-direct-highlight').hidden = !isOwner;
    const viewersButton = document.querySelector('.story-viewers-button');
    viewersButton.hidden = !isOwner;
    const viewers = Array.isArray(story.viewers) ? story.viewers : [];
    renderStoryViewCount(viewersButton, story.cloudViewCount ?? viewers.length);
    const likeButton = document.querySelector('.story-like-button');
    likeButton.hidden = isOwner;
    story.likes = story.likes || [];
    if (!story.cloudContentId || story.fromHighlight) story.liked = story.likes.some(person => person.handle === currentUser.handle);
    renderStoryLikeButton(story);
    syncStoryEngagement(story, isOwner, viewersButton, likeButton);
    const reactionButton = document.querySelector('.story-reaction-trigger');
    reactionButton.hidden = isOwner;
    story.reactions = story.reactions || [];
    reactionButton.setAttribute('aria-pressed', 'false');
    reactionButton.setAttribute('aria-label', 'React to story');
    reactionButton.setAttribute('aria-expanded', 'false');
    reactionButton.firstChild.textContent = '☺';
    document.querySelector('.story-reaction-picker').hidden = true;
    const viewer = document.querySelector(".story-viewer");
    viewer.classList.toggle("story-viewer-fullscreen", !isOwner);
    const stage = viewer.querySelector(".story-viewer-stage");
    const isRepost = Boolean(story.repostedFromUser && story.repostedFromHandle);
    stage.classList.toggle('story-reposted-stage', isRepost);
    document.body.classList.toggle('story-repost-open', isRepost);
    stage.querySelectorAll('audio, video').forEach(media=>media.pause());
    const storySoundButton = viewer.querySelector(".story-sound-toggle");
    const storyOptionsToggle = viewer.querySelector(".story-options-toggle");
    const storySettingsToggle = viewer.querySelector(".story-settings-toggle");
    const storyOptionsMenu = viewer.querySelector(".story-options-menu");
    const highlight = state.activeStoryHighlightId ? state.storyHighlights.find((item) => item.id === state.activeStoryHighlightId)
        : null;
    const ownsActiveHighlight = Boolean(highlight && highlight.handle === currentUser.handle);
    storyOptionsMenu.hidden = true;
    storyOptionsToggle.setAttribute("aria-expanded", "false");
    storyOptionsToggle.hidden = false;
    storySettingsToggle.hidden = !isOwner || Boolean(story.fromHighlight);
    viewer.querySelector(".story-highlight-share").hidden = !ownsActiveHighlight;
    storyOptionsMenu.querySelectorAll("[data-story-option]").forEach((button) => {
        button.hidden = story.handle !== currentUser.handle || Boolean(story.fromHighlight);
    });
    storyOptionsMenu.querySelector('[data-story-option="share"]').hidden = true;
    storyOptionsMenu.querySelector('[data-story-option="copy-link"]').hidden = isOwner;
    storyOptionsMenu.querySelector('[data-story-option="repost"]').hidden = isOwner;
    storyOptionsMenu.querySelector('[data-story-option="mute"]').hidden = isOwner;
    storyOptionsMenu.querySelector('[data-story-option="mute"]').textContent = state.mutedStoryHandles.has(story.handle) ? 'Unmute stories' : 'Mute stories';
    storyOptionsMenu.querySelector('[data-story-option="report"]').hidden = isOwner;
    storyOptionsMenu.querySelectorAll("[data-highlight-option]").forEach((button) => {
        button.hidden = !ownsActiveHighlight;
    });
    const archiveButton = storyOptionsMenu.querySelector('[data-highlight-option="archive"]');
    if (archiveButton)
        archiveButton.textContent = highlight?.archived ? "Restore to highlights" : "Archive";
    stage.querySelector("video")?.pause();
    storySoundButton.hidden = story.type !== "video";
    updateSoundButton(storySoundButton, true, "story");
    viewer.querySelector(".story-viewer-avatar").src = story.avatar;
    viewer.querySelector(".story-viewer-avatar").alt = `${story.user} profile`;
    viewer.querySelector(".story-viewer-user").textContent = story.user;
    const profileLink=viewer.querySelector('.story-author-profile');
    profileLink.dataset.profileHandle=story.handle;
    profileLink.setAttribute('aria-label',`Open ${story.user}'s profile`);
    viewer.querySelector(".story-viewer-caption").textContent = isRepost ? '' : (story.caption || "");
    viewer.querySelector(".story-progress-list").innerHTML = state.activeStorySequence.map((item, itemIndex) => `
    <span class="story-progress-track"><span class="story-progress-fill ${itemIndex < index ? "complete" : ""}"></span></span>
  `).join("");
    const compositionStage = isRepost ? document.createElement('div') : stage;
    if (isRepost) {
        compositionStage.className = `story-reposted-card story-composition-stage${story.repostFullCanvas ? ' story-repost-full-canvas-card' : ''}`;
        if (story.repostPosition) {
            compositionStage.classList.add('story-repost-positioned');
            compositionStage.style.setProperty('--repost-x', `${story.repostPosition.x}%`);
            compositionStage.style.setProperty('--repost-y', `${story.repostPosition.y}%`);
        }
        compositionStage.style.setProperty('--repost-scale', String(story.repostScale || 1));
        compositionStage.style.setProperty('--repost-rotation', `${story.repostRotation || 0}deg`);
        compositionStage.tabIndex = 0;
        compositionStage.setAttribute('role', 'button');
        compositionStage.setAttribute('aria-label', `Shared ${story.repostedMediaType || 'story'} by ${story.repostedFromUser}. Open the original.`);
        compositionStage.addEventListener('keydown', event => {
            if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); compositionStage.click(); }
        });
    }
    if (story.type === "video") {
        const video = document.createElement("video");
        video.className = "story-viewer-video";
        video.src = story.media;
        video.poster = story.poster || "";
        video.autoplay = true;
        video.muted = true;
        video.playsInline = true;
        compositionStage.replaceChildren(video);
        video.play().catch((error) => {
            if (error.name !== "AbortError")
                showShareFeedback("This story video couldn't play.");
        });
        state.storyDurationMs = 15000;
        startStoryProgress(index);
        video.addEventListener("loadedmetadata", () => {
            if (isRepost && !story.repostFullCanvas) fitRepostMediaFrame(compositionStage, video);
            if (index !== state.activeStoryIndex || !Number.isFinite(video.duration) || video.duration <= 0)
                return;
            state.storyDurationMs = storyVideoRange(story, video.duration).duration * 1000;
            startStoryProgress(index);
        }, { once: true });
        video.addEventListener("ended", () => {
            if (index === state.activeStoryIndex)
                showStoryAtIndex(index + 1);
        }, { once: true });
        video.addEventListener("error", () => {
            if (index === state.activeStoryIndex)
                startStoryProgress(index);
        }, { once: true });
    }
    else {
        const image = document.createElement("img");
        image.className = "story-viewer-image";
        image.src = story.media;
        image.alt = story.caption || `${story.user}'s story`;
        if (isRepost && !story.repostFullCanvas) image.addEventListener('load', () => fitRepostMediaFrame(compositionStage, image), { once: true });
        compositionStage.replaceChildren(image);
        state.storyDurationMs = story.durationMs || 30000;
        startStoryProgress(index);
    }
    if (isRepost) stage.replaceChildren(compositionStage);
    if (isRepost) {
        applyStoryComposition(compositionStage, { ...story, edits: storyRepostSourceComposition(story) });
        compositionStage.append(createStoryRepostCredit(story));
        applyStoryComposition(stage, story);
    } else applyStoryComposition(stage, story);
    if (story.edits?.video?.muted) storySoundButton.hidden = true;
}

export function startStoryProgress(index) {
    if (index !== state.activeStoryIndex)
        return;
    clearTimeout(state.storyAdvanceTimer);
    state.storyProgressStartedAt = Date.now();
    state.storyRemainingMs = state.storyDurationMs;
    state.storyPaused = false;
    const fill = document.querySelectorAll(".story-progress-fill")[index];
    if (fill) {
        fill.classList.remove("complete");
        fill.style.transition = "none";
        fill.style.width = "0%";
        requestAnimationFrame(() => {
            fill.style.transition = `width ${state.storyDurationMs}ms linear`;
            fill.style.width = "100%";
        });
    }
    state.storyAdvanceTimer = window.setTimeout(() => showStoryAtIndex(index + 1), state.storyDurationMs);
}

export function closeStoryViewer({ fromHistory = false } = {}) {
    window.clearInterval?.(storyViewCountTimer);
    const wasHashtagViewer = Boolean(state.activeStoryHashtag);
    const returnToPreviousPage = storyHistoryEntryOpen && !fromHistory;
    storyHistoryEntryOpen = false;
    clearTimeout(state.storyAdvanceTimer);
    document.querySelector(".story-viewer-backdrop").hidden = true;
    document.querySelector(".story-viewer-stage video")?.pause();
    document.querySelectorAll('.story-viewer-stage audio').forEach(audio=>audio.pause());
    document.querySelector(".story-sound-toggle").hidden = true;
    document.querySelector(".story-viewer-stage").replaceChildren();
    document.body.classList.remove("story-overlay-open");
    document.body.classList.remove("story-repost-open");
    document.querySelector('.story-viewer-stage').classList.remove('story-reposted-stage');
    state.activeStorySequence = [];
    state.activeStoryGroups = [];
    state.activeStoryGroupIndex = -1;
    state.activeStoryIndex = -1;
    state.activeStoryHighlightId = null;
    state.activeStoryHashtag = null;
    const onClose = hashtagViewerClosed;
    hashtagViewerClosed = null;
    if (wasHashtagViewer && state.currentView === 'explore') onClose?.();
    if (returnToPreviousPage) window.history.back();
}

// Hold pauses both the visual progress and playback without restarting the story.
export function pauseStory() {
    if (state.storyPaused || !state.activeStorySequence.length) return;
    state.storyRemainingMs = Math.max(0, state.storyRemainingMs - (Date.now() - state.storyProgressStartedAt));
    state.storyPaused = true;
    clearTimeout(state.storyAdvanceTimer);
    const fill = document.querySelectorAll('.story-progress-fill')[state.activeStoryIndex];
    if (fill) {
        fill.style.transition = 'none';
        fill.style.width = `${100 * (1 - state.storyRemainingMs / state.storyDurationMs)}%`;
    }
    document.querySelector('.story-viewer-stage video')?.pause();
    document.querySelectorAll('.story-viewer-stage audio').forEach(audio=>audio.pause());
}
export function resumeStory() {
    if (state.deletionRequestedAt) { closeStoryViewer(); return; }
    if (!state.storyPaused || !state.activeStorySequence.length) return;
    state.storyPaused = false;
    state.storyProgressStartedAt = Date.now();
    const fill = document.querySelectorAll('.story-progress-fill')[state.activeStoryIndex];
    if (fill) requestAnimationFrame(() => {
        fill.style.transition = `width ${state.storyRemainingMs}ms linear`;
        fill.style.width = '100%';
    });
    document.querySelector('.story-viewer-stage video')?.play().catch(() => {});
    document.querySelectorAll('.story-viewer-stage audio').forEach(audio=>{
        if (!audio.ended && (!audio.dataset.segmentEnd || audio.currentTime<Number(audio.dataset.segmentEnd))) audio.play().catch(()=>{});
    });
    state.storyAdvanceTimer = window.setTimeout(() => showStoryAtIndex(state.activeStoryIndex + 1), state.storyRemainingMs);
}
