import { verifiedAccountBadge } from './age-verification.js';
import { getRepostedMedia, repostLoadStatus } from '../storage/cloud-reposts.js';
import { cloudSavedEntities, cloudSavedKey, getNamedCollections, isMediaSaved, savedEntityKey } from '../storage/cloud-saved-items.js';
import { cloudFollowLabel, cloudPerson } from './cloud-people.js';
import { persistSession, unexpiredDrafts } from '../storage/local-session.js';
import { setView } from '../core/navigation.js';
import { showShareFeedback } from '../components/feedback.js';
import { renderPostCards } from '../components/post-card.js';
import {
    mediaDeleteBackdrop,
    mediaEditBackdrop,
    profilePostViewer,
    profilePostViewerContent,
} from '../core/dom.js';
import { state } from '../core/state.js';
import { escapeHtml, normalizeHandle } from '../core/utils.js';
import { findEntity } from '../data/entities.js';
import { currentUser, posts, reels } from '../data/sample-data.js';
import { getSearchableAccounts, renderExplore } from './explore.js';
import { getExploreMedia } from '../storage/explore-media.js';
import { isAccountFollowed } from './follows.js';
import { getStoredReels } from './create.js';
import { renderProfileHighlights } from './highlights.js';
import { getSavedItemKey, persistSavedItems } from '../storage/browser-storage.js';
import { canViewMedia, canViewAccount, getAccount, visibleAvatar, mediaNeedsWarning, mayInteract } from '../core/social.js';
import { loadProfileLiveBroadcast, profileLiveBroadcastFor } from '../storage/live-broadcasts.js';

window.addEventListener('live-broadcasts-updated', () => {
    if (state.currentView === 'profile') renderProfile();
});

export function renderSavedTile(type, entity) {
    return `
    <article class="profile-media-tile" data-profile-media-type="${type}" data-profile-media-id="${entity.id}" tabindex="0" role="button" aria-label="View ${escapeHtml(entity.user)}'s saved ${type}">
      ${renderProfileMedia(type, entity)}
    </article>
  `;
}

export function getSavedCollection() {
    if (state.profileHandle !== currentUser.handle) return [];
    const results = [];
    for (const [type, items] of [['post', posts], ['reel', reels]]) {
        const unique = new Map([...cloudSavedEntities(type), ...items].map(item => [item.id, item]));
        for (const entity of unique.values()) {
            if (isMediaSaved(type, entity) && canViewMedia(entity)) results.push({ type, entity });
        }
    }
    const localOrder = new Map([...state.savedItems].map((key, index) => [key, index]));
    const savedAt = entity => state.cloudSavedDates?.get(cloudSavedKey(entity)) ?? entity.createdAt ?? 0;
    return results.sort((left, right) => !cloudSavedKey(left.entity) && !cloudSavedKey(right.entity)
        ? localOrder.get(savedEntityKey(right.type, right.entity)) - localOrder.get(savedEntityKey(left.type, left.entity))
        : savedAt(right.entity) - savedAt(left.entity));
}

function renderSavedCollections(saved) {
    const items = new Map(saved.map(item => [savedEntityKey(item.type, item.entity), item]));
    return '<button class="profile-collection-tile profile-collection-new" type="button" data-create-saved-collection><strong aria-hidden="true">+</strong><span>Create collection</span></button>' +
        getNamedCollections().map(collection => {
            const cover = collection.keys.map(key => items.get(key)).find(Boolean);
            return `<button type="button" class="profile-collection-tile" data-open-saved-collection="${escapeHtml(collection.id)}" aria-label="${escapeHtml(collection.name)}">
                ${cover ? renderProfileMedia(cover.type, cover.entity) : '<strong aria-hidden="true">▤</strong>'}
                <span>${escapeHtml(collection.name)}</span></button>`;
        }).join('');
}

function profileTaggedPosts() {
    const remote = state.cloudTaggedPosts?.get(state.profileHandle) || [];
    const candidates = new Map([...posts, ...remote].map(post => [post.id, post]));
    return [...candidates.values()].filter(post => canViewMedia(post) &&
        (post.taggedUsers || []).some(handle => normalizeHandle(handle) === normalizeHandle(state.profileHandle)));
}

export function getProfileMediaCollection() {
    if (state.activeMediaViewerItems)
        return state.activeMediaViewerItems;
    if (state.activeProfileSection === 'reposts') return getRepostedMedia();
    const ownPosts = posts.filter((post) => post.handle === state.profileHandle && canViewMedia(post));
    const ownReels = reels.filter((reel) => reel.handle === state.profileHandle && canViewMedia(reel));
    const savedCollection = getSavedCollection();
    const taggedCollection = [
        ...profileTaggedPosts().map((entity) => ({ type: "post", entity })),
        ...reels.filter((reel) => (reel.taggedUsers || []).some(handle => normalizeHandle(handle) === normalizeHandle(state.profileHandle))).map((entity) => ({ type: "reel", entity }))
    ];
    const collection = state.activeProfileSection === "reels"
        ? ownReels.map((entity) => ({ type: "reel", entity }))
        : state.activeProfileSection === "saved"
            ? savedCollection
            : state.activeProfileSection === "tags"
                ? taggedCollection
                : ownPosts.map((entity) => ({ type: "post", entity }));
    return collection.filter(item => canViewMedia(item.entity) && canViewAccount(state.profileHandle));
}

export function renderProfileViewerAt(type, id) {
    const collection = getProfileMediaCollection();
    const selectedIndex = collection.findIndex((item) => item.type === type && item.entity.id === id);
    const viewerItems = collection.map(({ type: itemType, entity: item }) => ({ ...item, reel: itemType === "reel" }));
    document.getElementById("profile-post-viewer-title").textContent = type === "reel" ? "Reels" : "Posts";
    renderPostCards(viewerItems, profilePostViewerContent);
    if (selectedIndex < 0)
        return -1;
    const selectedCard = profilePostViewerContent.children[selectedIndex];
    profilePostViewerContent.scrollTop = selectedCard.getBoundingClientRect().top
        - profilePostViewerContent.getBoundingClientRect().top
        + profilePostViewerContent.scrollTop;
    return selectedIndex;
}

export function openProfileMedia(type, id, trigger, options = {}) {
    const fromReposts = Boolean(trigger?.closest('[data-profile-content="reposts"]'));
    const entity = fromReposts ? getRepostedMedia().find(item => item.type === type && item.entity.id === id)?.entity
        : findEntity(type, id);
    if (state.deletionRequestedAt || !entity || !canViewMedia(entity))
        return;
    state.activeProfileMediaTrigger = trigger;
    const isSharedMedia = Boolean(trigger?.closest(".chat-shared-post"));
    const isExploreMedia = Boolean(trigger?.closest("#explore-grid, #community-view"));
    profilePostViewer.classList.toggle("square-media", isExploreMedia);
    state.activeMediaViewerItems = options.singleItem || fromReposts || isSharedMedia || (!trigger && state.currentView === 'profile') ? [{ type, entity }] : isExploreMedia
        ? state.activeExplorePosts.map((post) => ({ type: "post", entity: post }))
        : null;
    if (renderProfileViewerAt(type, id) < 0)
        return;
    profilePostViewer.hidden = false;
    document.body.classList.add("profile-post-viewer-open");
    profilePostViewer.querySelector(".profile-post-viewer-close").focus();
}

export function closeProfileMedia() {
    profilePostViewer.hidden = true;
    profilePostViewer.classList.remove("square-media");
    profilePostViewerContent.replaceChildren();
    document.body.classList.remove("profile-post-viewer-open");
    if (state.activeProfileMediaTrigger?.isConnected)
        state.activeProfileMediaTrigger.focus();
    state.activeProfileMediaTrigger = null;
    state.activeMediaViewerItems = null;
}

export function renderProfileMedia(type, entity) {
    if (mediaNeedsWarning(entity) && !state.revealedMediaKeys.has(`${type}:${entity.id}`)) return `<div class="sensitive-thumbnail"><img class="profile-thumbnail" src="${escapeHtml(entity.cover || entity.poster || entity.media || '')}" alt="Sensitive content obscured" /><span>Sensitive content</span></div>`;
    const videoUrl = type === "reel"
        ? entity.video
        : entity.mediaType === "video" ? entity.videoUrl : "";
    const mediaUrl = type === "reel" ? (entity.cover || entity.poster) : (entity.cover || entity.media);
    const alt = `${entity.user}'s ${type === "reel" ? "reel" : "post"}`;
    return entity.cover || !videoUrl
        ? `<img class="profile-thumbnail" src="${escapeHtml(mediaUrl)}" alt="${escapeHtml(alt)}" />`
        : `<video class="profile-thumbnail" src="${escapeHtml(videoUrl)}" muted playsinline preload="metadata" aria-label="${escapeHtml(alt)}"></video>`;
}

export function getProfileUser(handle) {
    const person = getAccount(handle);
    const connected = cloudPerson(handle);
    if (connected && handle !== currentUser.handle) return {
        ...connected, bio: connected.bio || '', followers: connected.followers ?? '—', following: connected.following ?? '—',
        postCount: connected.postCount, isFollowing: connected.followStatus === 'accepted', links: []
    };
    if (handle === currentUser.handle) {
        const cached = state.startupProfileCounts?.owner === state.signedInAccountId ? state.startupProfileCounts : null;
        return { ...currentUser,
            followers: state.signedInAccountId ? connected?.followers ?? cached?.followers ?? '—' : person?.followers?.length || 0,
            following: state.signedInAccountId ? connected?.following ?? cached?.following ?? '—' : state.followedAccountHandles.size,
            postCount: state.offlinePreview || !connected ? cached?.postCount : undefined,
            isFollowing: false };
    }
    const post = posts.find((item) => item.handle === handle);
    const reel = reels.find((item) => item.handle === handle);
    const account = getSearchableAccounts().find((item) => item.handle === handle);
    const user = post || reel;
    const userMedia = [...posts, ...reels].filter((item) => item.handle === handle);
    return {
        name: person?.name || user?.user || account?.name || handle,
        handle,
        avatar: state.blockedHandles.has(handle) ? visibleAvatar(handle) : person?.avatar || user?.avatar || account?.avatar || currentUser.avatar,
        bio: person?.bio || "Welcome to my profile.",
        links: person?.links || [],
        followers: person?.followers?.length || 0,
        following: person?.following?.length || 0,
        postCount: posts.filter(post => post.handle === handle).length,
        isPrivate: person?.isPrivate ?? (userMedia.length > 0 && userMedia.every((item) => !item.public)),
        isFollowing: isAccountFollowed(handle)
    };
}

export function renderProfileLiveAvatar(user, live = null) {
    const photo = `<img class="profile-avatar" src="${escapeHtml(user.avatar)}" alt="${escapeHtml(user.name)} profile photo" />`;
    if (!live) return photo;
    return `<button class="profile-live-avatar" type="button" data-open-live="${escapeHtml(live.id)}" data-live-title="${escapeHtml(user.name)}" aria-label="Watch ${escapeHtml(user.handle)} live">${photo}<span class="profile-live-badge">LIVE</span></button>`;
}

export function renderProfile() {
    const person = cloudPerson(state.profileHandle);
    const user = getProfileUser(state.profileHandle);
    if (person?.deletionState && state.profileHandle !== currentUser.handle) {
        document.getElementById('profile-view').innerHTML = `
            <div class="profile-topbar"><button class="profile-back" type="button"
              data-profile-back aria-label="Back to previous screen">←</button></div>
            <section class="profile-deleted-state" role="status">
              <h2>Account deleted</h2><p>This profile is unavailable.</p>
            </section>`;
        return;
    }
    const profileHostId = state.profileHandle === currentUser.handle ? state.signedInAccountId : person?.id;
    const profileLive = profileLiveBroadcastFor(profileHostId);
    if (state.signedInAccountId && profileHostId) void loadProfileLiveBroadcast(profileHostId).catch(() => {});
    const accessible = person
        ? !state.blockedHandles.has(state.profileHandle) && (!person.isPrivate || person.followStatus === 'accepted' || state.profileHandle === currentUser.handle)
        : canViewAccount(state.profileHandle);
    const connectionControl = (kind) => `<button type="button" data-profile-connections="${kind}" ${accessible ? '' : 'disabled'}><strong>${user[kind]}</strong><span>${kind}</span></button>`;
    const ownPosts = posts.filter((post) => post.handle === state.profileHandle && canViewMedia(post));
    const ownReels = reels.filter((reel) => reel.handle === state.profileHandle && canViewMedia(reel));
    const taggedPosts = accessible ? profileTaggedPosts() : [];
    const taggedReels = reels.filter((reel) => accessible && canViewMedia(reel) && (reel.taggedUsers || []).some(handle => normalizeHandle(handle) === normalizeHandle(state.profileHandle)));
    const isOwnProfile = state.profileHandle === currentUser.handle;
    const storedReels = isOwnProfile ? getStoredReels().length : 0;
    if(state.activeProfileSection==='drafts')state.activeProfileSection='posts';
    const count = user.postCount ?? (accessible ? ownPosts.length : '—');
    const savedCollection = getSavedCollection();
    const reposted = accessible ? getRepostedMedia() : [];
    const repostStatus = repostLoadStatus();
    document.getElementById("profile-view").innerHTML = `
    <div class="profile-topbar">
      ${isOwnProfile ? '<span aria-hidden="true"></span>' : '<button type="button" class="profile-back" data-profile-back aria-label="Back to previous screen">←</button>'}
      <h2>${escapeHtml(user.handle)}${verifiedAccountBadge(isOwnProfile ? state.ageVerification?.status === 'approved' : person?.verificationApproved)}</h2>
      ${isOwnProfile
        ? '<div class="profile-own-actions"><button type="button" class="profile-qr-button" data-own-profile-qr aria-label="Profile QR code" title="Profile QR code"><svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><path d="M3 3h6v6H3zM15 3h6v6h-6zM3 15h6v6H3zM15 15h3v3h3v3h-6zM12 3v9H3m9 3v6m3-9h6"/></svg></button><button class="profile-settings-button" type="button" aria-label="Settings" title="Settings">⚙</button></div>'
        : `<button type="button" class="profile-options-button" data-profile-options aria-label="Profile options">⋯</button>`}
    </div>
    <header class="profile-header">
      ${renderProfileLiveAvatar(user, accessible ? profileLive : null)}
      <div class="profile-details">
        <div class="profile-name-row">
          <div><h3>${escapeHtml(user.name)}</h3></div>
          ${isOwnProfile
        ? '<button class="profile-action" type="button" data-edit-profile>Edit profile</button>'
        : person?.followStatus === 'accepted' ? '<span class="profile-action secondary">Following</span>'
        : `<button class="profile-action ${user.isFollowing ? "secondary" : ""}" type="button" data-follow-kind="account" data-follow-value="${escapeHtml(state.profileHandle)}" aria-pressed="${user.isFollowing}" ${state.blockedHandles.has(state.profileHandle) ? 'disabled' : ''}>${person ? cloudFollowLabel(person) : state.followRequests.includes(state.profileHandle) ? 'Cancel request' : user.isFollowing ? 'Following' : 'Follow'}</button>`}
        </div>
        <div class="profile-stats">
          <span><strong>${count}</strong><span>posts</span></span>
          ${connectionControl('followers')}${connectionControl('following')}
        </div>
        ${!isOwnProfile && person?.followStatus === 'accepted' ? `<div class="profile-cloud-actions">
          <button class="profile-action secondary" type="button" data-follow-kind="account" data-follow-value="${escapeHtml(person.handle)}">Unfollow</button>
          <button class="profile-action" type="button" data-cloud-message="${escapeHtml(person.handle)}">Message</button>
        </div>` : ''}
        ${accessible ? `<p>${escapeHtml(user.bio)}</p>
        <div class="profile-links">${(user.links || []).map(link => `<button type="button" data-profile-link="${escapeHtml(link)}">${escapeHtml(link)}</button>`).join('')}</div>` : ''}
        ${isOwnProfile ? `<button class="profile-create-button" type="button" aria-label="Create a post or reel"><span aria-hidden="true">+</span> post</button>` : ""}
      </div>
    </header>
    ${accessible ? `
    ${renderProfileHighlights(state.profileHandle, isOwnProfile)}
    <nav class="profile-section-tabs" aria-label="Profile sections">
      <button class="profile-section-tab ${state.activeProfileSection === "posts" ? "active" : ""}" type="button" data-profile-section="posts" aria-pressed="${state.activeProfileSection === "posts"}">Posts</button>
      <button class="profile-section-tab ${state.activeProfileSection === "reels" ? "active" : ""}" type="button" data-profile-section="reels" aria-pressed="${state.activeProfileSection === "reels"}">Reels</button>
      ${isOwnProfile ? `<button class="profile-section-tab ${state.activeProfileSection === "saved" ? "active" : ""}" type="button" data-profile-section="saved" aria-pressed="${state.activeProfileSection === "saved"}">Saved</button>` : ""}
      <button class="profile-section-tab ${state.activeProfileSection === "tags" ? "active" : ""}" type="button" data-profile-section="tags" aria-pressed="${state.activeProfileSection === "tags"}">Tags</button>
      <button class="profile-section-tab ${state.activeProfileSection === 'reposts' ? 'active' : ''}" type="button" data-profile-section="reposts" aria-pressed="${state.activeProfileSection === 'reposts'}">Reposts</button>
    </nav>
    <section class="profile-section-content" data-profile-content="reposts" ${state.activeProfileSection === 'reposts' ? '' : 'hidden'}>
      <div class="media-grid profile-media-grid">
        ${reposted.map(({ type, entity }) => `<article class="profile-media-tile" data-profile-media-type="${type}" data-profile-media-id="${entity.id}" tabindex="0" role="button" aria-label="View ${escapeHtml(entity.user)}'s ${type}">${renderProfileMedia(type, entity)}</article>`).join('')
        || (repostStatus === 'loading' ? '<p class="empty-profile-posts" role="status">Loading reposts…</p>'
          : repostStatus === 'failed' ? '' : '<p class="empty-profile-posts">No reposts yet.</p>')}
        ${repostStatus === 'failed' ? '<p class="empty-profile-posts" role="status">Could not load all reposts. Tap Reposts to retry.</p>' : ''}
      </div>
    </section>
    <section class="profile-section-content" data-profile-content="posts" ${state.activeProfileSection === "posts" ? "" : "hidden"}>
      <div class="media-grid profile-media-grid">
        ${ownPosts.length ? ownPosts.map((post) => `<article class="profile-media-tile" data-profile-media-type="post" data-profile-media-id="${post.id}" tabindex="0" role="button" aria-label="View ${escapeHtml(post.user)}'s post">${renderProfileMedia("post", post)}</article>`).join("") : '<p class="empty-profile-posts">No posts yet.</p>'}
      </div>
    </section>
    <section class="profile-section-content" data-profile-content="reels" ${state.activeProfileSection === "reels" ? "" : "hidden"}>
      ${storedReels ? `<div class="profile-reel-recovery">
        <p>${storedReels} ${storedReels === 1 ? 'Reel is' : 'Reels are'} saved on this device and waiting to publish.</p>
        <button class="primary-btn" type="button" data-publish-stored-reels>Publish online</button>
      </div>` : ''}
      <div class="media-grid profile-media-grid">
        ${ownReels.length ? ownReels.map((reel) => `<article class="profile-media-tile" data-profile-media-type="reel" data-profile-media-id="${reel.id}" tabindex="0" role="button" aria-label="View ${escapeHtml(reel.user)}'s reel">${renderProfileMedia("reel", reel)}</article>`).join("") : '<p class="empty-profile-posts">No reels yet.</p>'}
      </div>
    </section>
    ${isOwnProfile ? `<section class="profile-section-content" data-profile-content="saved" ${state.activeProfileSection === "saved" ? "" : "hidden"}>
      <div class="media-grid profile-media-grid">
        ${mayInteract() ? renderSavedCollections(savedCollection) : ''}
        ${savedCollection.map(({ type, entity }) => renderSavedTile(type, entity)).join("")}
      </div>
    </section>` : ""}
    <section class="profile-section-content" data-profile-content="tags" ${state.activeProfileSection === "tags" ? "" : "hidden"}>
      <div class="media-grid profile-media-grid">
        ${[...taggedPosts.map((post) => ({ type: "post", entity: post })), ...taggedReels.map((reel) => ({ type: "reel", entity: reel }))]
        .map(({ type, entity }) => `<article class="profile-media-tile" data-profile-media-type="${type}" data-profile-media-id="${entity.id}" tabindex="0" role="button" aria-label="View ${escapeHtml(entity.user)}'s ${type}">${renderProfileMedia(type, entity)}</article>`).join("")
        || '<p class="empty-profile-posts">Photos and reels you are tagged in will appear here.</p>'}
      </div>
    </section>
    ` : `<section class="private-profile-note" aria-label="${state.blockedHandles.has(state.profileHandle) ? 'Blocked account' : 'Private account'}">
      <svg viewBox="0 0 24 24" width="26" height="26" fill="none" stroke="currentColor" stroke-width="1.7" aria-hidden="true"><rect x="5" y="10" width="14" height="11" rx="2"/><path d="M8 10V7a4 4 0 0 1 8 0v3"/></svg>
      <h3>${state.blockedHandles.has(state.profileHandle) ? 'Blocked account' : 'Private account'}</h3>
      <p>${state.blockedHandles.has(state.profileHandle) ? 'Unblock this account from Settings.' : 'Send a follow request to see their posts, reels, tags, reposts and highlights.'}</p>
    </section>`}
  `;
}

export function canManageProfileMedia(type, entity, control) {
    return mayInteract() && canViewMedia(entity) && !profilePostViewer.hidden &&
        profilePostViewerContent.contains(control) &&
        state.profileHandle === currentUser.handle &&
        entity.handle === currentUser.handle &&
        (type === "post" || type === "reel");
}

export function openMediaEditor(type, entity) {
    if (!mayInteract() || !canViewMedia(entity)) return;
    const card = profilePostViewerContent.querySelector(`[data-id="${entity.id}"]`);
    state.activeMediaEdit = {
        type,
        id: entity.id,
        trigger: card?.querySelector('[data-action="post-options"]') || null
    };
    document.getElementById("media-edit-title").textContent = type === "reel" ? "Edit reel" : "Edit post";
    document.getElementById("media-edit-location").value = entity.location || "";
    document.getElementById("media-edit-caption").value = entity.caption || "";
    document.getElementById('media-edit-cover').value = '';
    document.getElementById('media-edit-cover-x').value = 50;
    document.getElementById('media-edit-cover-y').value = 50;
    const preview = document.querySelector('.media-edit-cover-preview');
    preview.hidden = !entity.cover;
    preview.replaceChildren();
    if (entity.cover) { const image = document.createElement('img'); image.src = entity.cover; image.alt = 'Current square thumbnail'; preview.append(image); }
    mediaEditBackdrop.hidden = false;
    document.body.classList.add("media-edit-open");
    document.getElementById("media-edit-location").focus();
}

export function closeMediaEditor() {
    mediaEditBackdrop.hidden = true;
    const previewImage = document.querySelector('.media-edit-cover-preview img');
    if (previewImage?.src.startsWith('blob:')) URL.revokeObjectURL(previewImage.src);
    document.querySelector('.media-edit-cover-preview').replaceChildren();
    document.querySelector('.media-edit-cover-preview').hidden = true;
    const trigger = state.activeMediaEdit?.trigger;
    state.activeMediaEdit = null;
    document.body.classList.remove("media-edit-open");
    if (trigger?.isConnected)
        trigger.focus();
}

export function openMediaDeleteConfirmation(type, entity, { fromHome = false } = {}) {
    if (!mayInteract() || !canViewMedia(entity) || entity.handle!==currentUser.handle) return;
    state.activeMediaDelete = { type, id: entity.id, origin:fromHome?'home':'profile' };
    document.getElementById("media-delete-title").textContent = type === "reel" ? "Delete reel?" : "Delete post?";
    document.getElementById("media-delete-message").textContent = type === "reel"
        ? "This can't be undone. The Reel will be removed from your profile and the Reels feed."
        : "This can't be undone. The media will be removed from your profile, Home, and saved collection.";
    mediaDeleteBackdrop.hidden = false;
    document.getElementById("media-delete-cancel").focus();
}

export function closeMediaDeleteConfirmation() {
    if (document.querySelector(".media-delete-confirm").disabled) return;
    mediaDeleteBackdrop.hidden = true;
    state.activeMediaDelete = null;
}

export function updateProfileMediaAfterEdit(type, id) {
    renderProfile();
    const trigger = document.querySelector(`#profile-view [data-profile-media-type="${type}"][data-profile-media-id="${id}"]`);
    state.activeProfileMediaTrigger = trigger;
    renderProfileViewerAt(type, id);
}

export function deleteProfileMedia(type, id, { fromHome = false, feedback } = {}) {
    if (!mayInteract()) return false;
    const entity = findEntity(type, id);
    if (!entity || entity.handle !== currentUser.handle || (fromHome ? state.currentView!=='home' : state.profileHandle !== currentUser.handle))
        return false;
    const collection = type === "reel" ? reels : posts;
    const previousIndex = getProfileMediaCollection().findIndex((item) => item.type === type && item.entity.id === id);
    const entityIndex = collection.findIndex((item) => item.id === id);
    const exploreMedia = type === 'post' ? getExploreMedia() : null;
    const inExplore = exploreMedia?.posts.some(post => post.id === id);
    if (entityIndex < 0 && !inExplore)
        return false;
    if (entityIndex >= 0) collection.splice(entityIndex, 1);
    if (inExplore) exploreMedia.posts = exploreMedia.posts.filter(post => post.id !== id);
    if (state.activeMediaViewerItems) {
        state.activeMediaViewerItems = state.activeMediaViewerItems.filter(item => item.type !== type || item.entity.id !== id);
    }
    state.savedItems.delete(getSavedItemKey(type, id));
    const persisted = persistSavedItems();
    const deleted = fromHome ? 'Your post was deleted' : 'Your media was deleted';
    const message = feedback || (persisted ? `${deleted}.` : `${deleted}, but saved collection storage couldn't be updated.`);
    if (fromHome) {
        setView('home');
        showShareFeedback(message);
        return true;
    }
    if (state.currentView === 'explore') {
        closeProfileMedia();
        renderExplore();
        showShareFeedback(message);
        return true;
    }
    renderProfile();
    const nextCollection = getProfileMediaCollection();
    if (!nextCollection.length) {
        state.activeProfileMediaTrigger = null;
        closeProfileMedia();
        showShareFeedback(message);
        return true;
    }
    const nextItem = nextCollection[Math.min(Math.max(previousIndex, 0), nextCollection.length - 1)];
    state.activeProfileMediaTrigger = document.querySelector(`#profile-view [data-profile-media-type="${nextItem.type}"][data-profile-media-id="${nextItem.entity.id}"]`);
    renderProfileViewerAt(nextItem.type, nextItem.entity.id);
    showShareFeedback(message);
    return true;
}

export function draftFromPublishedMedia(type, entity, now=Date.now()) {
    const items=entity.mediaItems?.length?entity.mediaItems.map(item=>({...item})):[{type:type==='reel'||entity.mediaType==='video'?'video':'image',url:type==='reel'?entity.video:entity.mediaType==='video'?entity.videoUrl:entity.media,fit:'contain',x:50,y:50,ratio:'original',layout:type==='reel'?'reel':'post'}];
    return {id:`draft-${type}-${entity.id}-${now}`,type,savedAt:now,sourceId:entity.id,items,coverIndex:Math.min(entity.coverIndex||0,items.length-1),caption:entity.caption||'',location:entity.location||'',tags:(entity.taggedUsers||entity.taggedHandles||[]).join(','),thumbnail:entity.cover||entity.poster||'',schedule:''};
}
export async function movePublishedMediaToDraft(type,id,{fromHome=false}={}) {
    if(!mayInteract()||state.movingMediaToDraft)return false;
    const entity=findEntity(type,id);
    if(!entity||entity.handle!==currentUser.handle||!canViewMedia(entity)||(fromHome?state.currentView!=='home':state.profileHandle!==currentUser.handle))return false;
    const collection=type==='reel'?reels:posts,index=collection.indexOf(entity),previousDrafts=state.draftItems;
    if(index<0)return false;
    state.movingMediaToDraft=true;
    state.draftItems=[...unexpiredDrafts(previousDrafts),draftFromPublishedMedia(type,entity)];collection.splice(index,1);
    try {await persistSession();}
    catch {collection.splice(index,0,entity);state.draftItems=previousDrafts;state.movingMediaToDraft=false;showShareFeedback('Could not save the draft. Your published post is unchanged.');return false;}
    state.movingMediaToDraft=false;state.savedItems.delete(getSavedItemKey(type,id));persistSavedItems();
    closeProfileMedia();setView(state.currentView);
    showShareFeedback('Moved to drafts. Find it on your profile; saved for 7 days.');return true;
}
