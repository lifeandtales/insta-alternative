import { loadCloudReposts } from '../storage/cloud-reposts.js';
import { cloudPerson, fetchSocialConnections } from './cloud-people.js';
import { loadCloudChat, openCloudChat } from './cloud-chat.js';
import { renderMessages } from './messages.js';
import { deleteCloudImagePost, updateCloudImagePost } from '../storage/image-posts.js';
import { deleteCloudReel, updateCloudReelCaption } from '../storage/cloud-reels.js';
import { openProfileScanner, registerProfileScannerEvents } from './profile-scanner.js';
import qrcode from '../vendor/qrcode.js';
import { profileUrl } from '../core/profile-links.js';
export { profileUrl } from '../core/profile-links.js';
import { persistPreferences } from '../storage/preferences.js';
import { showHomePanel, closeHomePanel, openReportPanel } from './home-controls.js';

import { publishStoredReels } from './create.js';
import { persistSession } from '../storage/local-session.js';
import { showShareFeedback } from '../components/feedback.js';
import {
    exploreSearchInput,
    exploreSearchResults,
    mediaDeleteBackdrop,
    mediaEditBackdrop,
    profilePostViewer,
} from '../core/dom.js';
import { pushConversationHistory, setView } from '../core/navigation.js';
import { state } from '../core/state.js';
import { findEntity } from '../data/entities.js';
import { currentUser } from '../data/sample-data.js';
import { canViewAccount, getAccount, visibleAvatar, isFollowing, mayInteract } from '../core/social.js';
import { escapeHtml } from '../core/utils.js';
import { openStoryGroup, closeStoryViewer } from './stories.js';
import {
    closeMediaDeleteConfirmation,
    closeMediaEditor,
    closeProfileMedia,
    deleteProfileMedia,
    openProfileMedia,
    renderProfile,
    updateProfileMediaAfterEdit,
} from './profile.js';

const profileReturnStack = [];
function selectProfileSection(section, direction = 0) {
    if (section === state.activeProfileSection) return;
    const handle = state.profileHandle;
    state.activeProfileSection = section;
    renderProfile();
    if (direction && !window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) {
        document.querySelector('[data-profile-content="' + section + '"]')?.animate?.([
            { opacity: .7, transform: 'translateX(' + direction * 16 + 'px)' },
            { opacity: 1, transform: 'translateX(0)' },
        ], { duration: 180, easing: 'ease-out' });
    }
    if (section === 'reposts') {
        const target = handle === currentUser.handle ? state.signedInAccountId : cloudPerson(handle)?.id;
        if (target) void loadCloudReposts(target, handle).then(() => {
            if (state.currentView === 'profile' && state.profileHandle === handle && state.activeProfileSection === section) renderProfile();
        }).catch(() => {});
    }
}

export function handleProfileSectionClick(event) {
    const publishReels = event.target.closest('[data-publish-stored-reels]');
    if (publishReels) {
        if (publishReels.disabled) return true;
        const owner = state.signedInAccountId;
        publishReels.disabled = true;
        publishReels.textContent = 'Uploading Reels…';
        void publishStoredReels().then(({ published, failed, failure }) => {
            if (owner !== state.signedInAccountId) return;
            if (state.currentView === 'profile' && state.profileHandle === currentUser.handle) renderProfile();
            if (published && failed) showShareFeedback(`${published} published online. ${failed} still on this device. Tap Publish online to retry.`);
            else if (published) showShareFeedback(`${published} ${published === 1 ? 'Reel' : 'Reels'} published online.`);
            else if (failed) showShareFeedback(failure?.message || 'Could not publish Reels. Tap Publish online to retry.');
        }).finally(() => {
            publishReels.disabled = false;
            publishReels.textContent = 'Publish online';
        });
        return true;
    }
    const message = event.target.closest('[data-cloud-message]');
    if (message) {
        const person = cloudPerson(message.dataset.cloudMessage);
        if (!message.disabled && person?.followStatus === 'accepted' && mayInteract()) {
            message.disabled = true;
            void openCloudChat(person, { fromInbox: true }).then(chat => {
                if (state.currentView !== 'profile' || state.profileHandle !== person.handle) return;
                state.activeConversationHandle = chat.handle;
                setView('messages', { refresh: false });
                pushConversationHistory(chat.handle);
                return loadCloudChat(chat).then(() => {
                    if (state.currentView === 'messages' && state.activeConversationHandle === chat.handle) renderMessages();
                });
            }).catch(() => showShareFeedback('Could not open the chat. Check that you still have an accepted follow.'))
                .finally(() => { message.disabled = false; });
        }
        return true;
    }
    if (event.target.closest('[data-cloud-connections-more]')) {
        const dialog = document.querySelector('.profile-connections-dialog');
        if (!cloudConnectionPage?.loading) void loadConnectionPage(dialog, cloudConnectionPage);
        return true;
    }
    if (event.target.closest('[data-own-profile-qr]')) {
        showHomePanel('Profile QR code', '<div class="profile-options-list"><button type="button" data-show-own-qr>My QR code</button><button type="button" data-scan-profile-qr>Scan QR code</button></div>'); return true;
    }
    if (event.target.closest('[data-show-own-qr]')) {
        showHomePanel('My QR code', `<div class="profile-qr">${profileQrSvg(currentUser.handle)}<strong>${escapeHtml(currentUser.handle)}</strong><p>Scan to open my profile.</p><button type="button" data-scan-profile-qr>Scan QR code</button></div>`);return true;
    }
    if (event.target.closest('[data-scan-profile-qr]')) { closeHomePanel();openProfileScanner();return true; }
    if (event.target.closest('[data-profile-options]')) { openProfileOptions(); return true; }
    const action = event.target.closest('[data-profile-option]');
    if (action) { runProfileOption(action.dataset.profileOption, action.dataset.handle); return true; }
    if (event.target.closest('[data-profile-back]')) {
        const previous = profileReturnStack.pop();
        if (previous) {
            state.profileHandle = previous.handle;
            state.activeProfileSection = previous.section;
            state.activeConversationHandle = previous.conversation;
            setView(previous.view);
            if (previous.story) openStoryGroup(previous.story);
        } else setView('home');
        return true;
    }
    const connectionButton = event.target.closest('[data-profile-connections]');
    if (connectionButton) {
        openProfileConnections(connectionButton.dataset.profileConnections);
        return true;
    }
    const profileSectionButton = event.target.closest("[data-profile-section]");
    if (profileSectionButton) {
        selectProfileSection(profileSectionButton.dataset.profileSection);
        return true;
    }
    return false;
}

export function handleProfileMediaClick(event) {
    const profileMediaTile = event.target.closest("[data-profile-media-type][data-profile-media-id]");
    if (profileMediaTile) {
        if (!event.target.closest(".save-btn")) {
            if (profileMediaTile.closest('.saved-collection-media')) {
                closeHomePanel();
                openProfileMedia(profileMediaTile.dataset.profileMediaType, Number(profileMediaTile.dataset.profileMediaId), null, { singleItem: true });
                return true;
            }
            openProfileMedia(profileMediaTile.dataset.profileMediaType, Number(profileMediaTile.dataset.profileMediaId), profileMediaTile);
            return true;
        }
    }
    if (event.target.closest(".profile-post-viewer-close") || event.target === profilePostViewer) {
        closeProfileMedia();
        return true;
    }
    return false;
}

export function handleAuthorClick(event) {
    const profileButton = event.target.closest("[data-profile-handle]");
    if (profileButton) {
        profileReturnStack.push({ view: state.currentView, handle: state.profileHandle,
            section: state.activeProfileSection, conversation: state.activeConversationHandle,
            story: profileButton.closest('.story-viewer') ? profileButton.dataset.profileHandle : null });
        const connections = document.querySelector(".profile-connections-dialog");
        if (connections.open) connections.close();
        if (profileButton.closest('.story-viewer') || profileButton.closest('.story-text-mention')) closeStoryViewer({ fromHistory: true });
        if (!profilePostViewer.hidden)
            closeProfileMedia();
        exploreSearchResults.hidden = true;
        exploreSearchInput.setAttribute("aria-expanded", "false");
        state.profileHandle = profileButton.dataset.profileHandle;
        state.activeProfileSection = "posts";
        setView("profile");
        return true;
    }
    return false;
}

export function registerProfileEditorEvents() {
    document.getElementById('media-edit-cover').addEventListener('change', event => {
        const file = event.target.files?.[0];
        const preview = document.querySelector('.media-edit-cover-preview');
        preview.replaceChildren();
        preview.hidden = !file;
        if (file) {
            const image = document.createElement('img');
            image.src = URL.createObjectURL(file);
            image.alt = 'New square thumbnail preview';
            image.style.objectPosition = `${document.getElementById('media-edit-cover-x').value}% ${document.getElementById('media-edit-cover-y').value}%`;
            preview.append(image);
        }
    });
    for (const axis of ['x', 'y']) {
        document.getElementById(`media-edit-cover-${axis}`).addEventListener('input', () => {
            const image = document.querySelector('.media-edit-cover-preview img');
            if (image) image.style.objectPosition = `${document.getElementById('media-edit-cover-x').value}% ${document.getElementById('media-edit-cover-y').value}%`;
        });
    }
    document.querySelector(".media-edit-form").addEventListener("submit", async (event) => {
        event.preventDefault();
        if (!mayInteract() || !state.activeMediaEdit || state.profileHandle !== currentUser.handle)
            return;
        const entity = findEntity(state.activeMediaEdit.type, state.activeMediaEdit.id);
        if (!entity || entity.handle !== currentUser.handle) {
            closeMediaEditor();
            showShareFeedback("This media is no longer available to edit.");
            return;
        }
        const location = document.getElementById("media-edit-location").value.trim();
        const caption = document.getElementById("media-edit-caption").value.trim();
        if (entity.cloudImagePaths) {
            try { await updateCloudImagePost(entity, { location, caption }); }
            catch { showShareFeedback('Could not save your post changes. Try again.'); return; }
        }
        if (entity.reel && entity.cloudContentId) {
            try { await updateCloudReelCaption(entity, caption); }
            catch { showShareFeedback('Could not save your Reel changes. Try again.'); return; }
        }
        entity.location = location;
        entity.caption = caption;
        const coverFile = document.getElementById('media-edit-cover').files?.[0];
        if (coverFile) {
            try { entity.cover = await readSquareCover(coverFile, Number(document.getElementById('media-edit-cover-x').value), Number(document.getElementById('media-edit-cover-y').value)); }
            catch { showShareFeedback('This image could not be used as a thumbnail.'); return; }
        }
        const { type, id } = state.activeMediaEdit;
        closeMediaEditor();
        updateProfileMediaAfterEdit(type, id);
        try { await persistSession(); }
        catch { showShareFeedback('The post updated in this preview, but local storage could not save the thumbnail.'); return; }
        showShareFeedback(`${type === "reel" ? "Reel" : "Post"} updated.`);
    });
    const deleteButton = document.querySelector(".media-delete-confirm");
    const deleteCancel = document.getElementById("media-delete-cancel");
    deleteButton.addEventListener("click", async () => {
        const deletion = state.activeMediaDelete;
        if (!deletion || deleteButton.disabled) return;
        const { type, id, origin } = deletion;
        const entity = findEntity(type, id);
        const owner = state.signedInAccountId;
        const isCloudReel = entity?.reel && entity.cloudContentId && entity.handle === currentUser.handle;
        let cleanupWarning;
        deleteButton.disabled = deleteCancel.disabled = true;
        const label = deleteButton.textContent;
        deleteButton.textContent = 'Deleting…';
        try {
            if (entity?.cloudImagePaths && entity.handle === currentUser.handle) await deleteCloudImagePost(entity);
            if (isCloudReel && !await deleteCloudReel(entity)) {
                cleanupWarning = 'Reel removed. The video or thumbnail may still be in storage.';
            }
        } catch {
            if (owner === state.signedInAccountId) showShareFeedback(isCloudReel
                ? 'Could not delete the Reel. Try again.'
                : 'Could not delete the saved post. Try again.');
            return;
        } finally {
            deleteButton.disabled = deleteCancel.disabled = false;
            deleteButton.textContent = label;
        }
        if (owner !== state.signedInAccountId) return;
        closeMediaDeleteConfirmation();
        if (!deleteProfileMedia(type, id, { fromHome: origin === 'home', feedback: cleanupWarning })) {
            showShareFeedback(cleanupWarning || 'This media is no longer available to delete.');
            return;
        }
        try { await persistSession(); }
        catch {
            if (!cleanupWarning && owner === state.signedInAccountId) {
                showShareFeedback('Deleted in this preview, but saving failed. Keep this page open.');
            }
        }
    });
    document.querySelector(".media-edit-close").addEventListener("click", closeMediaEditor);
    document.querySelector(".media-edit-cancel").addEventListener("click", closeMediaEditor);
    mediaEditBackdrop.addEventListener("click", (event) => {
        if (event.target === mediaEditBackdrop)
            closeMediaEditor();
    });
    document.getElementById("media-delete-cancel").addEventListener("click", closeMediaDeleteConfirmation);
    mediaDeleteBackdrop.addEventListener("click", (event) => {
        if (event.target === mediaDeleteBackdrop)
            closeMediaDeleteConfirmation();
    });
}

export function registerProfileGridEvents() {
    registerProfileScannerEvents();
    const connections = document.querySelector('.profile-connections-dialog');
    connections.querySelector('.profile-connections-search').addEventListener('input', renderProfileConnectionResults);
    connections.addEventListener('click', event => {
        if (event.target.closest('[data-close-connections]') || event.target === connections) connections.close();
    });
    const view = document.getElementById("profile-view");
    let swipe;
    view.addEventListener('touchstart', event => {
        const section = event.target.closest('.profile-section-content');
        const touch = event.touches.length === 1 && event.touches[0];
        swipe = section && touch && !event.target.closest('input, textarea, select') ? {
            section, id: touch.identifier, x: touch.clientX, y: touch.clientY,
        } : null;
    }, { passive: true });
    view.addEventListener('touchcancel', () => { swipe = null; }, { passive: true });
    view.addEventListener('touchend', event => {
        const start = swipe;
        swipe = null;
        if (!start?.section.isConnected || state.currentView !== 'profile') return;
        const touch = Array.from(event.changedTouches).find(item => item.identifier === start.id);
        if (!touch) return;
        const dx = touch.clientX - start.x;
        const dy = touch.clientY - start.y;
        if (Math.abs(dx) < 48 || Math.abs(dx) < Math.abs(dy) * 1.5) return;
        event.preventDefault();
        const tabs = [...view.querySelectorAll('[data-profile-section]')].map(button => button.dataset.profileSection);
        const direction = dx < 0 ? 1 : -1;
        const next = tabs[tabs.indexOf(state.activeProfileSection) + direction];
        if (next) selectProfileSection(next, direction);
    }, { passive: false });
    view.addEventListener("keydown", (event) => {
        const tile = event.target.closest("[data-profile-media-type][data-profile-media-id]");
        if (!tile || event.target !== tile || (event.key !== "Enter" && event.key !== " "))
            return;
        event.preventDefault();
        openProfileMedia(tile.dataset.profileMediaType, Number(tile.dataset.profileMediaId), tile);
    });
}


function readSquareCover(file, cropX = 50, cropY = 50) {
    return new Promise((resolve, reject) => {
        const image = new Image();
        const objectUrl = URL.createObjectURL(file);
        image.onerror = () => { URL.revokeObjectURL(objectUrl); reject(new Error('Could not load thumbnail image.')); };
        image.onload = () => {
            try {
                const width = image.naturalWidth, height = image.naturalHeight, size = Math.min(width, height);
                const canvas = document.createElement('canvas'); canvas.width = 720; canvas.height = 720;
                canvas.getContext('2d').drawImage(image, (width - size) * cropX / 100, (height - size) * cropY / 100, size, size, 0, 0, 720, 720);
                URL.revokeObjectURL(objectUrl);
                resolve(canvas.toDataURL('image/jpeg', .85));
            } catch (error) { URL.revokeObjectURL(objectUrl); reject(error); }
        };
        image.src = objectUrl;
    });
}

export function getProfileConnections(handle, kind, query = '') {
    if (!['followers', 'following'].includes(kind) || !canViewAccount(handle)) return null;
    const account = getAccount(handle);
    const handles = handle === currentUser.handle && kind === 'following'
        ? [...state.followedAccountHandles] : account?.[kind] || [];
    return [...new Set(handles)].filter(value => !state.blockedHandles.has(value))
        .map(value => getAccount(value)).filter(Boolean)
        .filter(person => `${person.name || ''} ${person.handle}`.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase()))
        .sort((a, b) => Number(isFollowing(b.handle)) - Number(isFollowing(a.handle)));
}

let cloudConnectionPage;

async function loadConnectionPage(dialog, page) {
    if (!page || page.loading) return;
    page.loading = true;
    renderProfileConnectionResults();
    try {
        const people = await fetchSocialConnections(page.id, page.kind, page.people.length);
        if (cloudConnectionPage !== page) return;
        page.people.push(...people.slice(0, 50));
        page.more = people.length > 50;
        page.error = false;
    } catch {
        page.error = true;
    } finally {
        page.loading = false;
        if (cloudConnectionPage === page && dialog.open) renderProfileConnectionResults();
    }
}

export function openProfileConnections(kind) {
    const handle = state.profileHandle;
    const connected = cloudPerson(handle);
    const id = handle === currentUser.handle ? state.signedInAccountId : connected?.id;
    if (id) {
        const dialog = document.querySelector('.profile-connections-dialog');
        document.getElementById('profile-connections-title').textContent = kind === 'followers' ? 'Followers' : 'Following';
        dialog.dataset.handle = handle;
        dialog.dataset.kind = kind;
        dialog.querySelector('.profile-connections-search').value = '';
        cloudConnectionPage = { id, handle, kind, people: [], loading: false, more: false };
        if (!dialog.open) dialog.showModal();
        void loadConnectionPage(dialog, cloudConnectionPage);
        return true;
    }
    cloudConnectionPage = null;
    const people = getProfileConnections(state.profileHandle, kind);
    if (!people) return false;
    const dialog = document.querySelector('.profile-connections-dialog');
    document.getElementById('profile-connections-title').textContent = kind === 'followers' ? 'Followers' : 'Following';
    dialog.dataset.handle = state.profileHandle;
    dialog.dataset.kind = kind;
    const search = dialog.querySelector('.profile-connections-search');
    search.value = '';
    search.setAttribute('aria-label', `Search ${kind}`);
    renderProfileConnectionResults();
    dialog.showModal();
    return true;
}

export function renderProfileConnectionResults() {
    const dialog = document.querySelector('.profile-connections-dialog');
    const query = dialog.querySelector('.profile-connections-search').value;
    const page = cloudConnectionPage?.handle === dialog.dataset.handle && cloudConnectionPage.kind === dialog.dataset.kind ? cloudConnectionPage : null;
    const term = query.trim().toLocaleLowerCase();
    const people = page ? page.people.filter(person => `${person.name} ${person.handle}`.toLocaleLowerCase().includes(term))
        : getProfileConnections(dialog.dataset.handle, dialog.dataset.kind, query) || [];
    dialog.querySelector('.profile-connections-list').innerHTML = people.length ? people.map(person => `
      <button type="button" class="profile-connection" data-profile-handle="${escapeHtml(person.handle)}">
        <img src="${escapeHtml(visibleAvatar(person.handle, person.avatar))}" alt="" />
        <span><strong>${escapeHtml(person.name || person.handle)}</strong><small>${escapeHtml(person.handle)}</small></span>
      </button>`).join('') : (page?.loading || page?.error ? '' : `<p>${term ? 'No matching accounts.' : `No ${dialog.dataset.kind} yet.`}</p>`);
    if (page) {
        const results = dialog.querySelector('.profile-connections-list');
        if (page.loading) results.insertAdjacentHTML('beforeend', '<p role="status">Loading…</p>');
        else if (page.error || page.more) results.insertAdjacentHTML('beforeend',
            `<button type="button" data-cloud-connections-more>${page.error ? 'Retry' : 'Load more'}</button>`);
    }
}

export function profileQrSvg(handle) {
    const code = qrcode(0, 'M');
    code.addData(profileUrl(handle)); code.make();
    return code.createSvgTag({cellSize: 6, margin: 24, scalable: true});
}
export function openProfileOptions() {
    const handle = state.profileHandle;
    const option = (action, label) => `<button type="button" data-profile-option="${action}" data-handle="${escapeHtml(handle)}">${label}</button>`;
    showHomePanel('Profile options', `<div class="profile-options-list">
      ${option('mute-posts', state.mutedPostHandles.has(handle) ? 'Unmute posts' : 'Mute posts')}
      ${option('mute-stories', state.mutedStoryHandles.has(handle) ? 'Unmute stories' : 'Mute stories')}
      ${option('copy', 'Copy profile URL')}${option('share', 'Share profile')}${option('qr', 'QR code')}
      <button type="button" data-account-block="${escapeHtml(handle)}" ${state.blockedHandles.has(handle)?'disabled':''}>${state.blockedHandles.has(handle)?'Blocked':'Block'}</button>
      ${option('report', 'Report')}</div>`);
}
export async function runProfileOption(action, handle) {
    if (!getAccount(handle) && !cloudPerson(handle)) return;
    if (action.startsWith('mute-')) {
        if (!mayInteract()) return;
        const handles = action === 'mute-posts' ? state.mutedPostHandles : state.mutedStoryHandles;
        if (handles.has(handle)) handles.delete(handle); else handles.add(handle);
        persistPreferences(); openProfileOptions(); return;
    }
    if (action === 'report') { openReportPanel({ id: handle, cloudProfileId: cloudPerson(handle)?.id }, 'profile'); return; }
    if (action === 'qr') {
        showHomePanel('Profile QR code', `<div class="profile-qr">${profileQrSvg(handle)}<strong>${escapeHtml(handle)}</strong><p>Scan to open this profile.</p></div>`);return;
    }
    if (action === 'copy' || action === 'share') {
        const url = profileUrl(handle);
        try {
            if (action === 'share' && navigator.share) await navigator.share({title:handle,url});
            else if (navigator.clipboard?.writeText) { await navigator.clipboard.writeText(url); showShareFeedback('Profile link copied.'); }
            else { showHomePanel('Profile link', `<label>Copy this link<input readonly value="${escapeHtml(url)}" /></label>`);return; }
            closeHomePanel();
        } catch(error) { if(error.name !== 'AbortError') showShareFeedback('Could not share the profile. Try copying the link.'); }
    }
}
