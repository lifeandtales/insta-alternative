import { loadLiveData } from '../storage/live-broadcasts.js';
import { loadCloudReposts } from '../storage/cloud-reposts.js';
import { loadCloudSavedCollection, loadCloudSavedKeys, loadNamedCollections } from '../storage/cloud-saved-items.js';
import { syncVisibleSaveButtons } from '../features/saved.events.js';
import { syncVisibleImageLikes } from '../features/likes.js';
import { cloudPerson, fetchSocialProfile, loadCloudFollowing } from '../features/cloud-people.js';
import { loadCloudInbox, loadCloudChat } from '../features/cloud-chat.js';
import { loadCloudImagePosts } from '../storage/image-posts.js';
import { refreshExploreMedia } from '../storage/explore-media.js';
import { loadCloudReels } from '../storage/cloud-reels.js';
import { loadCloudHighlights } from '../storage/cloud-highlights.js';
import { loadInboxStories, loadCloudStories } from '../storage/cloud-stories.js';
import { conversations, currentUser } from '../data/sample-data.js';
import { renderNotificationsPage, restoreNotificationFocus, updateNotificationBadge } from '../features/notifications.js';
import { renderPostCards } from '../components/post-card.js';
import { appShell, viewHeading, viewSections } from './dom.js';
import { discoveryScope, state } from './state.js';
import { renderExplore } from '../features/explore.js';
import { cacheHomePhotos, saveStartupCache } from '../storage/startup-cache.js';
import { accountIsPublic, mediaNeedsWarning } from './social.js';
import { getHomeFeedItems } from '../features/home.js';
import { refreshReadReceiptLabel, renderMessages } from '../features/messages.js';
import { renderProfile } from '../features/profile.js';
import { canShowReelInFeed, getReelQueueIds, getReelRefreshExclusions, rememberReelPosition, renderReels, renderReelsStatus, resumeReelFeed } from '../features/reels.js';
import { renderStories } from '../features/stories.js';
import { syncDeletionLock } from './account-lock.js';
import { findEntity } from '../data/entities.js';
import { canViewMedia } from './social.js';
import { suspendReelPlayback } from '../media/video.js';
import { showShareFeedback } from '../components/feedback.js';
import { renderAccountAccessNotice } from '../features/age-verification.js';

const currentAppHistory = () => window.history.state && typeof window.history.state === 'object'
    ? window.history.state : {};

const mobileTabs = ['home', 'messages', 'reels', 'explore', 'profile'];
let pageSlide;

function slideToView(previousView, view, fromHistory) {
    if (!document.documentElement.classList.contains('android-app') || previousView === view) return;

    pageSlide?.cancel();
    if (document.hidden || appShell.hidden || window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;

    const previousTab = mobileTabs.indexOf(previousView);
    const nextTab = mobileTabs.indexOf(view);
    const backwards = fromHistory || (previousTab >= 0 && nextTab >= 0 && nextTab < previousTab)
        || previousView === 'notifications' || previousView === 'shared-post';
    const surface = appShell.querySelector('.main-area');
    pageSlide = surface?.animate?.(
        [{ transform: `translateX(${backwards ? -28 : 28}px)` }, { transform: 'translateX(0)' }],
        { duration: 220, easing: 'cubic-bezier(.18,.84,.28,1)' }
    );
}

function writeAppHistory(view, conversation = null, replace = false, groupProfile = null, postId = null) {
    const next = { ...currentAppHistory(), instaApp: { view, conversation, ...(groupProfile ? { groupProfile } : {}), ...(postId !== null ? { postId } : {}) } };
    window.history[replace ? 'replaceState' : 'pushState'](next, '', window.location.href);
}

export function pushConversationHistory(handle) {
    writeAppHistory('messages', handle);
}

export function openSharedPostPage(postId) {
    const conversation = state.activeConversationHandle;
    const route = currentAppHistory().instaApp;
    if (route?.view !== 'messages' || route.conversation !== conversation) writeAppHistory('messages', conversation, true);
    writeAppHistory('shared-post', null, false, null, postId);
    setView('shared-post', { fromHistory: true });
}

function renderSharedPostPage() {
    const page = viewSections['shared-post'][0];
    const content = page.querySelector('.shared-post-content');
    const post = findEntity('post', currentAppHistory().instaApp?.postId);
    if (post && canViewMedia(post)) renderPostCards([post], content);
    else content.textContent = 'This post is no longer available.';
    content.scrollTop = 0;
    page.querySelector('[data-shared-post-back]').focus({ preventScroll: true });
}

export function pushGroupProfileHistory(handle) {
    writeAppHistory('messages', state.activeConversationHandle, false, handle);
}

export function returnToConversationList(handle) {
    const route = currentAppHistory().instaApp;
    if (route?.view === 'messages' && route.conversation === handle) {
        window.history.back();
        return true;
    }
    return false;
}

window.addEventListener('popstate', event => {
    const route = event.state?.instaApp;
    const view = viewSections[route?.view] ? route.view : 'home';
    const conversation = view === 'messages' ? route?.conversation || null : null;
    state.activeGroupProfileHandle = view === 'messages' ? route?.groupProfile || null : null;
    if (state.activeConversationHandle !== conversation)
        state.activeConversationHandle = conversation;
    if (state.currentView !== view) setView(view, { fromHistory: true });
    else if (view === 'messages') {
        renderMessages();
        if (state.signedInAccountId) void refreshConnectedView('messages').catch(() => {});
    }
});

export function setView(view, { fromHistory = false, refresh = true } = {}) {
    if (syncDeletionLock()) return;
    if (!viewSections[view])
        return;
    const previousView = state.currentView;
    if (!fromHistory) {
        if (previousView !== view) writeAppHistory(view, null);
        else if (!currentAppHistory().instaApp) writeAppHistory(view, state.activeConversationHandle, true);
    }
    if (previousView !== view) {
        if (previousView === 'reels') {
            rememberReelPosition();
            suspendReelPlayback();
        }
        document.querySelectorAll('video').forEach(video => video.pause());
        if (state.pendingVideoTap) { clearTimeout(state.pendingVideoTap.timer); state.pendingVideoTap = null; }
        if (view !== 'messages') {
            state.activeConversationHandle = null;
            state.activeGroupProfileHandle = null;
        }
    }
    state.currentView = view;
    document.body.classList.toggle('notifications-open',view==='notifications');
    if(previousView==='notifications'&&view!=='notifications')restoreNotificationFocus();
    renderAccountAccessNotice();
    appShell.className = `app-shell view-${view}`;
    const communityButton = document.querySelector('.explore-community-button');
    if (communityButton) communityButton.hidden = view !== 'explore' || !state.signedInAccountId || state.viewerReportsUnder13;
    document.querySelectorAll("[data-view]").forEach((button) => {
        const isActive = button.dataset.view === view;
        if (button.matches(".nav-item, .mobile-nav-item"))
            button.classList.toggle("active", isActive);
        if (button.matches(".nav-item, .mobile-nav-item")) {
            if (isActive)
                button.setAttribute("aria-current", "page");
            else
                button.removeAttribute("aria-current");
        }
    });
    Object.entries(viewSections).forEach(([name, sections]) => {
        sections.forEach((section) => { section.hidden = name !== view; });
    });
    updateNotificationBadge();
    const titles = { explore: "Explore public posts", reels: "Reels", messages: "Messages", profile: "Profile" };
    viewHeading.hidden = view === 'home' || view === 'messages' || view === 'profile' || view === 'notifications' || view === 'shared-post';
    viewHeading.textContent = titles[view] || "";
    if (view === "notifications") renderNotificationsPage();
    if (view === "home") {
        renderStories();
        renderPostCards(getHomeFeedItems());
    }
    if (view === "explore" && previousView !== "explore")
        state.explorePostOrder = null;
    if (view === "explore")
        renderExplore();
    let reelResume = null;
    if (view === "reels") {
        const status = refresh && state.signedInAccountId && previousView !== view ? 'loading' : 'ready';
        if (previousView === view) rememberReelPosition();
        reelResume = resumeReelFeed();
        if (!reelResume && status === 'loading') renderReelsStatus(status);
        else if (!reelResume) renderReels();
    }
    if (view === "messages")
        renderMessages();
    if (view === "shared-post")
        renderSharedPostPage();
    if (view === "profile")
        renderProfile();
    slideToView(previousView, view, fromHistory);
    if (refresh && !state.offlinePreview && reelResume !== 'warm' && state.signedInAccountId && (view === 'profile' || previousView !== view)) {
        void refreshConnectedView(view, { background: reelResume === 'stale' }).catch(() => {});
    }
}

const connectedLoads = new Map();

export function refreshReelsFeed() {
    if (!state.signedInAccountId) {
        const changed = renderReels({ excludeIds: getReelRefreshExclusions(), preserveOnEmpty: true });
        if (!changed) showShareFeedback('No new Reels right now. Your current feed is still available.');
        return Promise.resolve();
    }
    return refreshConnectedView('reels', { freshReels: true });
}

export function refreshConnectedView(view = state.currentView, { freshReels = false, startupReels = false, background = false } = {}) {
    const owner = state.signedInAccountId;
    if (!owner || state.offlinePreview) return Promise.resolve();
    const handle = state.profileHandle;
    const activeChat = state.activeConversationHandle;
    const baseKey = [owner, view, discoveryScope(), view === 'profile' ? handle : view === 'messages' ? activeChat : ''].join(':');
    const key = freshReels ? baseKey + ':fresh' : baseKey;
    if (connectedLoads.has(key)) return connectedLoads.get(key);
    if (!freshReels && connectedLoads.has(baseKey + ':fresh')) return connectedLoads.get(baseKey + ':fresh');
    const previous = freshReels && connectedLoads.get(baseKey);
    const load = () => refreshViewData(view, owner, handle, activeChat, freshReels, startupReels, background);
    const pending = (previous ? previous.then(load) : load())
        .finally(() => connectedLoads.delete(key));
    connectedLoads.set(key, pending);
    return pending;
}

async function refreshViewData(view, owner, handle, activeChat, freshReels, startupReels, background) {
    if (state.signedInAccountId !== owner) return;
    const stillVisible = () => state.currentView === view && state.signedInAccountId === owner;
    if (view === 'profile') {
        const target = handle === currentUser.handle ? owner : cloudPerson(handle)?.id;
        if (!target) return;
        const person = await fetchSocialProfile(target);
        if (state.signedInAccountId !== owner) return;
        if (person) {
            if (target === owner) {
                currentUser.name = person.name;
                currentUser.bio = person.bio;
                currentUser.isPrivate = person.isPrivate;
                const { postCount, followers, following } = person;
                state.startupProfileCounts = { owner, postCount, followers, following };
                saveStartupCache('ownProfile', { postCount, followers, following });
            }
            const followed = state.cloudFollowingIds ||= new Set();
            if (person.followStatus === 'accepted') followed.add(target);
            else followed.delete(target);
            const accessible = target === owner || !person.isPrivate || person.followStatus === 'accepted';
            const loads = accessible ? [
                loadCloudImagePosts(target), loadCloudReels(target).catch(() => {}),
                loadCloudImagePosts(null, person.handle).catch(() => {}),
                loadCloudHighlights(target, person.handle).catch(() => {}),
            ] : [];
            if (!accessible) {
                state.cloudTaggedPosts?.delete(person.handle);
                if (state.cloudReposts?.handle === handle) state.cloudReposts = null;
            }
            if (accessible && state.activeProfileSection === 'reposts' && state.profileHandle === handle) {
                loads.push(loadCloudReposts(target, handle));
            }
            if (target === owner) {
                loads.push(loadCloudSavedKeys(), loadCloudSavedCollection(), loadNamedCollections().catch(() => {}));
            }
            await Promise.all(loads);
        }
        if (stillVisible() && state.profileHandle === handle) {
            if (!person) document.getElementById('profile-view').textContent = 'This profile is no longer available.';
            else { renderProfile(); syncVisibleImageLikes(); syncVisibleSaveButtons(); }
        }
    } else if (view === 'messages') {
        const chat = conversations.find(item => item.handle === activeChat && item.cloudId);
        const sameConversation = () => stillVisible() && state.activeConversationHandle === activeChat && !state.activeGroupProfileHandle;
        if (chat) {
            const changed = await loadCloudChat(chat);
            if (sameConversation()) {
                if (changed) renderMessages({ preserveComposer: true });
                else refreshReadReceiptLabel(chat);
            }
        } else {
            await Promise.all([
                loadCloudInbox().then(() => {
                    if (!activeChat && sameConversation()) renderMessages();
                }),
                loadInboxStories().then(() => {
                    if (!activeChat && sameConversation()) renderMessages();
                }).catch(() => {}),
            ]);
        }
    } else if (view === 'reels') {
        if (stillVisible() && !document.querySelector('#reels-feed .reel-card')) renderReelsStatus('loading');
        void loadCloudSavedKeys().then(() => { if (stillVisible()) syncVisibleSaveButtons(); }).catch(() => {});
        try {
            const excludeIds = freshReels ? getReelRefreshExclusions() : [];
            const following = loadCloudFollowing().catch(() => {});
            if (freshReels) await following;
            if (state.signedInAccountId !== owner) return;
            const [result] = await Promise.all([
                loadCloudReels(null, { excludeIds, preserveQueue: background,
                    include: freshReels ? canShowReelInFeed : undefined }),
                following,
            ]);
            if (stillVisible()) {
                if (result?.changed === false) showShareFeedback('No new Reels right now. Your current feed is still available.');
                else if (!background || result?.changed) renderReels({ preservePosition: background });
            } else if (startupReels && owner === state.signedInAccountId && result?.changed) {
                renderReels({ startup: true, preserveOnEmpty: true });
            }
        } catch {
            if (stillVisible()) {
                if (getReelQueueIds().length) showShareFeedback('Could not refresh Reels. Check your connection and try again.');
                else renderReelsStatus('error');
            }
        }
    } else if (view === 'explore') {
        await refreshExploreMedia(() => { if (stillVisible()) renderExplore(); });
    } else if (view === 'home') {
        const imagePosts = loadCloudFollowing().then(() => {
            if (state.signedInAccountId === owner) return loadCloudImagePosts();
        });
        const drawPosts = () => { if (stillVisible()) renderPostCards(getHomeFeedItems()); };
        const drawStories = () => { if (stillVisible()) renderStories(); };
        void loadCloudSavedKeys().then(() => { if (stillVisible()) syncVisibleSaveButtons(); }).catch(() => {});
        void loadCloudStories({ iconsOnly: true }).then(drawStories).catch(() => {});
        void loadLiveData().catch(() => {});
        await imagePosts;
        if (state.signedInAccountId !== owner) return;
        state.startupHomePosts = null;
        drawPosts();
        void cacheHomePhotos(getHomeFeedItems(), item => item.public === true && accountIsPublic(item.handle) && !mediaNeedsWarning(item));
    }
}
