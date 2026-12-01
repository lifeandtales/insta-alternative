import { checkDeletionAfterLogin, deletionWaitingMessage } from './src/features/account-deletion-request.js';
import { loadCloudInbox } from './src/features/cloud-chat.js';
import { syncCloudGroupInvitationPreference } from './src/features/cloud-chat.js';
import { registerSignupValidation, resetSignupFeedback, pauseSignupValidation } from './src/features/signup-validation.js';
import { readAuthEmail, checkSignupEmailResponse } from './src/features/auth-email.js';
import { ageProofMime, applyAgeVerification, mountAgeVerification, readAgeVerification, refreshAgeVerification, submitAgeProof } from './src/features/age-verification.js';
import { registerLiveEvents } from './src/features/live-broadcasts.js';
import { registerCommunityEvents } from './src/features/communities.js';
import { registerInAppCallControls } from './src/features/in-app-calls.js';
import { loadCloudSavedKeys, subscribeToSavedChanges } from './src/storage/cloud-saved-items.js';
import { socialUpdatesConnected, subscribeToSocialUpdates } from './src/features/social-updates.js';
import { enableAndroidPush } from './src/features/android-push.js';
import { readOwnCloudAvatar } from './src/storage/cloud-avatars.js';
import { syncOwnAvatarImages } from './src/features/account-model.js';
import { loadCloudFollowing } from './src/features/cloud-people.js';
import { loadMoreExplorePosts } from './src/storage/explore-media.js';
import { renderExplore } from './src/features/explore.js';
import { renderPostCards } from './src/components/post-card.js';
import { loadCloudImagePosts, loadMoreHomePosts } from './src/storage/image-posts.js';
import { loadCloudStories } from './src/storage/cloud-stories.js';
import { loadLiveData } from './src/storage/live-broadcasts.js';
import { renderStories } from './src/features/stories.js';
import { getHomeFeedItems, registerHomePullToRefresh } from './src/features/home.js';
import { currentUser, demoContentEnabled, conversations, posts } from './src/data/sample-data.js';
import { accountIsPublic, DEFAULT_AVATAR, mediaNeedsWarning } from './src/core/social.js';
import { registerStoryShortcutEvents } from './src/features/story-shortcuts.js';
import { processScheduledPosts } from './src/features/create.js';
import { registerStoryExportEvents } from './src/features/story-export.js';
import { closeHomePanel, registerHomeControlEvents } from './src/features/home-controls.js';
import { registerAccountSettingsEvents, openAccountSettings } from './src/features/account-settings.js';
import { loadSession, persistSession } from './src/storage/local-session.js';
// Entry point: initialize storage, media observation, event routing, then Home.
import { discoveryScope, state } from './src/core/state.js';
import { cacheHomePhotos, clearStartupCache, readCachedHome, readCachedIdentity, readCachedOwnAvatar, readStartupCache, saveCachedOwnAvatar, saveStartupCache } from './src/storage/startup-cache.js';
import { loadSavedItems, loadJoinedCommunities, loadStoryHighlights } from './src/storage/browser-storage.js';
import { registerPostPhotoEvents } from './src/media/post-photos.js';
import { initializeVideoObserver } from './src/media/video.js';
import { refreshConnectedView, refreshReelsFeed, setView } from './src/core/navigation.js';
import { showShareFeedback } from './src/components/feedback.js';
import {
    handleVideoExitClick,
    handleVideoClick,
    handleMediaSoundClick,
    registerVideoPointerEvents,
} from './src/media/video.events.js';
import { handleFollowClick } from './src/features/follows.events.js';
import { handleMessageClick, registerMessageFormEvents, refreshChatAttachmentExpiry } from './src/features/messages.events.js';
import { dismissOpenMenus, registerControlContextMenu, registerKeyboardEvents } from './src/core/events.js';
import {
    handleStoryMenuClick,
    handleStoryOwnerClick,
    handleStoryClick,
    registerStoryGestureEvents,
    registerStoryUploadEvents,
} from './src/features/stories.events.js';
import { handleNavigationClick, handlePlaceholderClick, registerMobileNavigationGestures } from './src/core/navigation.events.js';
import {
    handleProfileSectionClick,
    handleProfileMediaClick,
    handleAuthorClick,
    registerProfileEditorEvents,
    registerProfileGridEvents,
} from './src/features/profile.events.js';
import { handleHighlightClick, registerHighlightEvents } from './src/features/highlights.events.js';
import {
    handleOpenCreateClick,
    handleCreateUploadClick,
    registerMediaUploadEvents,
} from './src/features/create.events.js';
import { handleExploreClick, registerExploreSearchEvents } from './src/features/explore.events.js';
import { handlePostOptionsClick } from './src/features/media-options.events.js';
import { handleLikeClick, handleLikersClick, registerMediaLikeEvents } from './src/features/likes.events.js';
import { syncVisibleSaveButtons, handleSaveClick, refreshSavedState, registerSaveGestures } from './src/features/saved.events.js';
import {
    handleCommentClick,
    registerCommentEvents,
    registerCommentComposerEvents,
} from './src/features/comments.events.js';
import { handleSharingClick } from './src/features/sharing.events.js';
import { loadPreferences, persistPreferences } from './src/storage/preferences.js';
import { registerDeletionLock, syncDeletionLock } from './src/core/account-lock.js';
import { openMediaFromHash } from './src/core/media-links.js';
import { registerNotificationEvents, updateNotificationBadge, syncIncomingPostMentions, syncIncomingStoryMentions, refreshHomeNotifications, restoreNotificationCache } from './src/features/notifications.js';
import { getSupabaseClient, hasStoredSupabaseSession, setSupabaseSessionPersistence, startTemporarySupabaseSession, storedSessionAccount } from './src/storage/supabase.js';
import { ensureSupabaseProfile, profileDetails, signOutAccount } from './src/features/account-auth.js';
import { registerStoryToolEvents } from './src/features/story-tools.js';
import { registerStoryOptionEvents } from './src/features/story-options.js';

const welcomeScreen = document.getElementById('welcome-screen');
const welcomeMessage = document.getElementById('welcome-message');
const welcomeEntry = document.getElementById('welcome-entry');
const welcomeForms = [...document.querySelectorAll('[data-entry-form]')];
const welcomeStatus = document.getElementById('welcome-auth-status');
const welcomeSessionChoice = document.getElementById('welcome-session-choice');
const signupForm = document.getElementById('signup-form');
const minorAgeFieldset = document.getElementById('signup-minor-age');
const minorAgeError = document.getElementById('signup-minor-age-error');
const welcomeVerification = document.getElementById('welcome-age-verification');
const verifyBeforeProfile = document.querySelector('[data-welcome-action="verify"]');
let pendingProfileUser;
let pendingLogin;
let authBusy = false;

function signalAndroidStartupReady(waitForPhoto = false) {
    const bridge = window.InstaStartup;
    if (!bridge) return;
    const photo = waitForPhoto ? document.querySelector('#feed img[data-post-photo]:not([hidden])') : null;
    if (photo?.decode) void photo.decode().catch(() => {}).then(() => bridge.postMessage('ready'));
    else bridge.postMessage('ready');
}

function showAndroidCachedHome() {
    if (!document.documentElement.classList.contains('android-app')) return;
    const owner = storedSessionAccount();
    if (!owner) return;
    const cached = readCachedHome(owner);
    state.offlinePreview = true;
    state.startupHomePosts = cached;
    document.querySelector('.app-shell').hidden = false;
    document.querySelector('.mobile-nav').hidden = false;
    setView('home', { refresh: false });
    if (cached.some(post => post.media)) signalAndroidStartupReady(true);
}

function clearAndroidCachedHome() {
    if (!state.startupHomePosts) return;
    state.startupHomePosts = null;
    state.offlinePreview = false;
    document.querySelector('.app-shell').hidden = true;
    document.querySelector('.mobile-nav').hidden = true;
}

function setMinorAgeVisibility(show) {
    minorAgeFieldset.hidden = !show;
    minorAgeFieldset.disabled = !show;
    if (!show) {
        for (const option of minorAgeFieldset.querySelectorAll('input')) option.checked = false;
    }
    minorAgeError.hidden = true;
}

signupForm.addEventListener('reset', () => setMinorAgeVisibility(false));
signupForm.addEventListener('change', event => {
    if (event.target.name === 'ageBand') setMinorAgeVisibility(event.target.value === 'minor');
    if (event.target.name === 'minorAgeBand') minorAgeError.hidden = true;
});

document.addEventListener('verified-age-band-change', () => {
    if (!welcomeScreen.hidden || !['home', 'explore', 'reels', 'profile', 'shared-post'].includes(state.currentView)) return;
    setView(state.currentView, { fromHistory: true, refresh: false });
    if (['explore', 'reels'].includes(state.currentView)) void refreshConnectedView().catch(() => {});
});

function showWelcomeForm(mode, status = '') {
    welcomeScreen.dataset.entryMode = mode || '';
    welcomeMessage.hidden = Boolean(mode);
    welcomeEntry.hidden = !mode;
    welcomeSessionChoice.hidden = mode !== 'remember';
    welcomeVerification.hidden = true;
    welcomeVerification.replaceChildren();
    verifyBeforeProfile.hidden = true;
    verifyBeforeProfile.setAttribute('aria-expanded', 'false');
    welcomeStatus.textContent = status;
    welcomeStatus.hidden = !status;
    for (const form of welcomeForms) {
        resetSignupFeedback(form);
        form.reset();
        form.hidden = form.dataset.entryForm !== mode;
        form.querySelector('.welcome-form-error').hidden = true;
        const emailError = form.querySelector('[data-email-error]');
        if (emailError) { emailError.hidden = true; emailError.textContent = ''; }
        form.elements.email?.removeAttribute?.('aria-invalid');
        for (const input of form.querySelectorAll('.welcome-password-wrap input')) input.type = 'password';
        for (const button of form.querySelectorAll('[data-toggle-password]')) {
            button.textContent = 'Show';
            button.setAttribute('aria-label', 'Show password');
            button.setAttribute('aria-pressed', 'false');
        }
    }
    const titles = { signup: 'Create account', login: 'Log in', profile: 'Complete your profile', remember: 'Keep me logged in?' };
    document.getElementById('welcome-entry-title').textContent = titles[mode] || '';
    document.getElementById('welcome-entry-eyebrow').textContent = '';
    document.getElementById('welcome-entry-description').textContent = '';
    if (mode === 'login' || mode === 'signup') {
        window.scrollTo?.(0, 0);
        document.getElementById('welcome-entry-title').focus({ preventScroll: true });
    } else if (mode === 'remember') document.getElementById('welcome-entry-title').focus();
    else welcomeForms.find(form => form.dataset.entryForm === mode)?.querySelector('input')?.focus();
}

function loadAccountPreferences() {
    loadPreferences();
    currentUser.avatar ||= DEFAULT_AVATAR;
    state.savedItems = loadSavedItems();
    state.joinedCommunityIds = loadJoinedCommunities();
}

function renderAccountIdentity() {
    syncOwnAvatarImages();
    document.querySelectorAll('.profile-card strong, .mini-profile strong')
        .forEach(label => { label.textContent = currentUser.name; });
}

async function loadAccountContent() {
    const owner = state.signedInAccountId;
    const local = Promise.allSettled([loadSession()]);
    if (owner && !state.deletionRequestedAt) {
        void refreshConnectedView('messages').catch(() => {});
        if (!navigator.connection?.saveData && !/^(slow-)?2g$/.test(navigator.connection?.effectiveType || ''))
            void refreshConnectedView('reels', { startupReels: true }).catch(() => {});
    }
    // Local Story restoration must not hold up the first network request for posts.
    void Promise.allSettled([loadStoryHighlights()]);
    const following = Promise.allSettled([loadCloudFollowing()]);
    const [sessionResult] = await local;
    if (demoContentEnabled && sessionResult.status === 'rejected') return;
    if (owner !== state.signedInAccountId) return;
    if (owner && state.currentView === 'home' && !state.deletionRequestedAt) {
        void loadCloudStories({ iconsOnly: true }).then(() => {
            if (owner !== state.signedInAccountId || state.deletionRequestedAt) return;
            syncIncomingStoryMentions();
            if (state.currentView === 'home') renderStories();
        }).catch(() => {});
        void loadLiveData().catch(() => {});
    }
    void loadCloudSavedKeys().then(() => {
        if (owner === state.signedInAccountId) syncVisibleSaveButtons();
    }).catch(() => {});
    const [imageResult] = await Promise.allSettled([following.then(([result]) => {
        if (result.status === 'rejected') throw result.reason;
        if (owner !== state.signedInAccountId) return;
        return loadCloudImagePosts();
    })]);
    if (owner !== state.signedInAccountId) return;
    if (imageResult.status === 'fulfilled') state.startupHomePosts = null;
    if (imageResult.status === 'rejected') showShareFeedback('Could not load your saved image posts. Pull down on Home to retry.');
    refreshChatAttachmentExpiry();
    processScheduledPosts();
    syncIncomingStoryMentions();
    syncIncomingPostMentions();
    if (state.currentView === 'home') setView('home', { refresh: false });
    signalAndroidStartupReady(state.currentView === 'home');
    if (imageResult.status === 'fulfilled') void cacheHomePhotos(getHomeFeedItems(),
        item => item.public === true && accountIsPublic(item.handle) && !mediaNeedsWarning(item));
    if (state.currentView === 'explore') void refreshConnectedView('explore').catch(() => {});
    updateNotificationBadge();
}

async function enterAccount(user, profile, verification, feedback) {
    state.exploreMedia = null;
    state.reelFeedSelection = null;
    state.reelPaging = null;
    state.signedInAccountId = user.id;
    state.offlinePreview = false;
    const identity = { handle: '@' + profile.username, name: profile.display_name, bio: profile.bio || '', isPrivate: Boolean(profile.is_private), links: profile.links || [] };
    Object.assign(currentUser, identity);
    loadAccountPreferences();
    Object.assign(currentUser, identity);
    const avatarPath = profile.avatar_path || null;
    const cachedAvatar = readCachedOwnAvatar(user.id, avatarPath);
    currentUser.avatarPath = avatarPath;
    currentUser.avatar = cachedAvatar || DEFAULT_AVATAR;
    state.profileHandle = currentUser.handle;
    const account = state.accountDirectory.find(item => item.id === user.id || item.id === 'local-owner');
    if (account) Object.assign(account, { id: user.id, ...identity, avatar: currentUser.avatar });
    state.viewerAgeBand = user.user_metadata?.age_band === 'adult' ? 'adult' : 'minor';
    state.viewerReportsUnder13 = state.viewerAgeBand === 'minor' && user.user_metadata?.minor_age_band === 'under_13';
    state.ageVerification = null;
    applyAgeVerification(verification);
    restoreStartupContent(user.id);
    if (verification) saveStartupCache('identity', { identity, verification });
    if (cachedAvatar) saveCachedOwnAvatar(user.id, avatarPath, cachedAvatar);
    else {
        saveCachedOwnAvatar(user.id, null, '');
        if (avatarPath) void readOwnCloudAvatar(avatarPath).then(avatar => {
            if (state.signedInAccountId !== user.id || currentUser.avatarPath !== avatarPath || !avatar) return;
            currentUser.avatar = avatar;
            if (account) account.avatar = avatar;
            saveCachedOwnAvatar(user.id, avatarPath, avatar);
            renderAccountIdentity();
        }).catch(() => {});
    }
    renderAccountIdentity();
    for (const form of welcomeForms) form.reset();
    pendingProfileUser = null;
    welcomeVerification.replaceChildren();
    welcomeScreen.hidden = true;
    const locked = syncDeletionLock();
    if (!locked) {
        document.querySelector('.app-shell').hidden = false;
        document.querySelector('.mobile-nav').hidden = false;
        setView('home', { refresh: false });
        if (feedback) showShareFeedback(feedback);
    } else signalAndroidStartupReady();
    void enableAndroidPush({ sync: true }).catch(() => {});
    void syncCloudGroupInvitationPreference(user.id).catch(() => {});
    await loadAccountContent();
    void refreshHomeNotifications().catch(() => {});
    void subscribeToSocialUpdates(user.id).catch(() => {});
    void subscribeToSavedChanges(user.id, refreshSavedState).catch(() => {});
    if (!syncDeletionLock()) openMediaFromHash();
}

async function continueWithUser(client, user, details, proof) {
    const deletion = await checkDeletionAfterLogin(client);
    if (deletion.status === 'pending' || deletion.status === 'deleting') {
        clearStartupCache();
        clearAndroidCachedHome();
        signalAndroidStartupReady();
        await client.auth.signOut({ scope: 'local' });
        welcomeScreen.hidden = false;
        showWelcomeForm('login', deletion.status === 'pending'
            ? deletionWaitingMessage(deletion.delete_after) : 'The waiting period has ended. Account deletion is in progress.');
        return;
    }
    let feedback = '';
    if (proof) {
        try {
            await submitAgeProof(client, user.id, proof);
            feedback = 'Age proof submitted for review.';
        } catch {
            feedback = 'Could not send the proof. Open Verify your account to retry.';
        }
    }
    const [profile, verification] = await Promise.all([
        ensureSupabaseProfile(client, user, details),
        readAgeVerification(client, user.id).catch(() => null),
    ]);
    if (profile) {
        await enterAccount(user, profile, verification, feedback);
    } else {
        clearAndroidCachedHome();
        pendingProfileUser = user;
        welcomeScreen.hidden = false;
        showWelcomeForm('profile', ['Choose an available username to finish creating your profile.', feedback].filter(Boolean).join(' '));
        verifyBeforeProfile.hidden = verification?.status === 'legacy';
        const form = welcomeForms.find(item => item.dataset.entryForm === 'profile');
        if (form) form.elements.displayName.value = details?.display_name || user.user_metadata?.display_name || '';
        signalAndroidStartupReady();
    }
}

async function finishLogin(remember) {
    if (!pendingLogin || authBusy) return;
    authBusy = true;
    const buttons = welcomeSessionChoice.querySelectorAll('button');
    buttons.forEach(button => { button.disabled = true; });
    try {
        setSupabaseSessionPersistence(remember);
        await continueWithUser(pendingLogin.client, pendingLogin.user);
        pendingLogin = undefined;
    } catch {
        showWelcomeForm('remember', 'Could not continue. Try again or choose No to use this session only.');
    } finally {
        authBusy = false;
        buttons.forEach(button => { button.disabled = false; });
    }
}

document.addEventListener('click', event => {
    const toggle = event.target.closest('[data-toggle-password]');
    if (toggle) {
        const input = document.getElementById(toggle.dataset.togglePassword);
        const showing = input.type === 'password';
        input.type = showing ? 'text' : 'password';
        toggle.textContent = showing ? 'Hide' : 'Show';
        toggle.setAttribute('aria-label', `${showing ? 'Hide' : 'Show'} password`);
        toggle.setAttribute('aria-pressed', String(showing));
        return;
    }
    const action = event.target.closest('[data-welcome-action]')?.dataset.welcomeAction;
    if (!action || authBusy) return;
    if (action === 'signup' || action === 'login') showWelcomeForm(action);
    else if (action === 'back') showWelcomeForm();
    else if (action === 'remember-yes' || action === 'remember-no') void finishLogin(action === 'remember-yes');
    else if (action === 'verify' && pendingProfileUser) {
        welcomeVerification.hidden = !welcomeVerification.hidden;
        verifyBeforeProfile.setAttribute('aria-expanded', String(!welcomeVerification.hidden));
        if (welcomeVerification.hidden) welcomeVerification.replaceChildren();
        else mountAgeVerification(welcomeVerification, pendingProfileUser.id);
    }
    else if (action === 'signout') void signOutAccount().catch(() => showWelcomeForm('profile', 'Could not log out. Try again.'));
});

document.addEventListener('account-deletion-requested', async event => {
    const client = await getSupabaseClient();
    clearStartupCache();
    state.startupHomePosts = null;
    state.signedInAccountId = null;
    state.ageVerification = null;
    state.viewerReportsUnder13 = false;
    document.querySelector('.app-shell').hidden = true;
    document.querySelector('.mobile-nav').hidden = true;
    closeHomePanel();
    document.body.classList.remove('story-overlay-open');
    await client.auth.signOut({ scope: 'local' });
    welcomeScreen.hidden = false;
    showWelcomeForm('login', deletionWaitingMessage(event.detail.delete_after));
});

document.addEventListener('submit', async event => {
    const form = event.target.closest('[data-entry-form]');
    if (!form) return;
    event.preventDefault();
    if (authBusy) return;
    pauseSignupValidation(form);
    const mode = form.dataset.entryForm;
    const errorElement = form.querySelector('.welcome-form-error');
    const submit = form.querySelector('button[type="submit"]');
    errorElement.hidden = true;
    const emailError = form.querySelector('[data-email-error]');
    if (emailError) { emailError.hidden = true; emailError.textContent = ''; }
    form.elements.email?.removeAttribute?.('aria-invalid');
    authBusy = true;
    submit.disabled = true;
    try {
        const details = mode !== 'login' ? profileDetails(form) : undefined;
        if (mode === 'profile') {
            if (!pendingProfileUser) throw new Error('Log in again to finish setting up your profile.');
            await continueWithUser(await getSupabaseClient(), pendingProfileUser, details);
            return;
        }
        const identifier = form.elements.email.value.trim().toLowerCase();
        const useUsername = mode === 'login' && !identifier.includes('@');
        if (useUsername && !/^[a-z0-9._]{3,30}$/.test(identifier)) {
            throw Object.assign(new Error('Enter your email or username.'), { field: 'email' });
        }
        const email = useUsername ? null : readAuthEmail(form.elements.email);
        const password = form.elements.password.value;
        if (!password) throw new Error('Enter your password.');
        if (mode === 'signup') {
            if (password.length < 8 || /\s/.test(password)) throw new Error('Use at least 8 characters without spaces in your password.');
            if (password !== form.elements.confirmPassword.value) throw new Error('The passwords do not match.');
            const ageBand = form.elements.ageBand.value;
            if (!['minor', 'adult'].includes(ageBand)) throw new Error('Choose your age band.');
            const ageMetadata = { age_band: ageBand };
            if (ageBand === 'minor') {
                const minorAgeBand = form.elements.minorAgeBand.value;
                if (minorAgeBand !== 'under_13' && minorAgeBand !== '13_17') {
                    minorAgeError.textContent = 'Choose Under 13 or Ages 13–17.';
                    minorAgeError.hidden = false;
                    minorAgeFieldset.querySelector('input').focus();
                    return;
                }
                // Self-reported user metadata must never grant access to age-separated media.
                ageMetadata.minor_age_band = minorAgeBand;
            }
            const proofInput = form.elements.ageProof;
            const proof = proofInput?.files?.[0];
            if (proof) {
                proofInput.value = '';
                await ageProofMime(proof);
            }
            const client = await getSupabaseClient();
            const { data, error } = await client.auth.signUp({
                email, password,
                options: {
                    data: { ...details, ...ageMetadata },
                    emailRedirectTo: 'https://lifeandtales.github.io/insta-alternative/',
                },
            });
            checkSignupEmailResponse({ data, error });
            if (data.session && data.user) await continueWithUser(client, data.user, details, proof);
            else showWelcomeForm('login', 'Check your email to confirm your account, then log in. Submit your age proof from Profile → Settings → Verify your account.');
        } else {
            const client = await getSupabaseClient();
            startTemporarySupabaseSession();
            let result;
            if (useUsername) {
                const login = await client.functions.invoke('username-login', { body: { username: identifier, password } });
                if (login.error) {
                    const denied = login.error.context?.status === 401;
                    throw new Error(denied ? 'Invalid username or password.' : 'Username login is unavailable. Try logging in with your email.');
                }
                result = await client.auth.setSession(login.data);
            } else {
                result = await client.auth.signInWithPassword({ email, password });
            }
            const { data, error } = result;
            if (error) throw error;
            pendingLogin = { client, user: data.user };
            showWelcomeForm('remember');
        }
    } catch (error) {
        const target = error.field === 'email' && emailError ? emailError : errorElement;
        target.textContent = error.message || 'Could not continue. Try again.';
        target.hidden = false;
        target.setAttribute?.('data-state', 'invalid');
        if (error.field === 'email') {
            form.elements.email.setAttribute?.('aria-invalid', 'true');
            form.elements.email.focus?.();
        }
    } finally {
        authBusy = false;
        submit.disabled = false;
    }
});

function restoreStartupContent(owner) {
    const cached = readStartupCache(owner);
    state.startupProfileCounts = cached?.ownProfile ? { ...cached.ownProfile, owner } : null;
    state.startupHomePosts = document.documentElement.classList.contains('android-app') ? cached?.home : null;
    if (!cached) return;
    if (state.offlinePreview) {
        posts.splice(0, posts.length, ...(cached.home || []));
        state.exploreMedia = { owner, age: discoveryScope(), status: 'ready', posts: cached.explore || [], stories: [] };
    }
    const existing = new Set(conversations.map(chat => chat.cloudId).filter(Boolean));
    for (const chat of cached.inbox || []) {
        if (existing.has(chat.cloudId)) continue;
        conversations.push({ ...chat, avatar: DEFAULT_AVATAR, messages: cached.chats?.[chat.cloudId] || [] });
    }
    restoreNotificationCache(owner, cached.notifications);
}

function openOfflineAccount() {
    if (navigator.onLine !== false) return false;
    const owner = storedSessionAccount();
    const cached = owner && readCachedIdentity(owner);
    if (!cached) return false;
    state.signedInAccountId = owner;
    state.offlinePreview = true;
    loadAccountPreferences();
    Object.assign(currentUser, cached.identity);
    currentUser.avatar = readCachedOwnAvatar(owner) || DEFAULT_AVATAR;
    state.profileHandle = currentUser.handle;
    state.ageVerification = null;
    applyAgeVerification(cached.verification);
    restoreStartupContent(owner);
    renderAccountIdentity();
    welcomeScreen.hidden = true;
    document.querySelector('.app-shell').hidden = false;
    document.querySelector('.mobile-nav').hidden = false;
    setView('home', { refresh: false });
    signalAndroidStartupReady(true);
    showShareFeedback('Offline · Showing recently saved content.');
    window.addEventListener('online', () => window.location.reload(), { once: true });
    return true;
}

async function restoreAccount() {
    const client = await getSupabaseClient();
    const { data, error } = await client.auth.getSession();
    if (error) throw error;
    if (data.session) {
        const verified = await client.auth.getUser();
        if (verified.error) throw verified.error;
        await continueWithUser(client, verified.data.user);
    } else {
        clearAndroidCachedHome();
        welcomeScreen.hidden = false;
        signalAndroidStartupReady();
    }
    client.auth.onAuthStateChange((event) => {
        if (event === 'SIGNED_OUT' && state.signedInAccountId) window.location.reload();
    });
}

if (demoContentEnabled) {
    loadAccountPreferences();
    renderAccountIdentity();
}
registerDeletionLock(() => { setView('home'); openMediaFromHash(); });
syncDeletionLock();
initializeVideoObserver();
registerPostPhotoEvents();
// Preserve the original click priority: a handled action stops dispatch.
const clickHandlers = [
    handleVideoExitClick,
    handleFollowClick,
    handleMessageClick,
    dismissOpenMenus,
    handleVideoClick,
    handleStoryMenuClick,
    handleNavigationClick,
    handleProfileSectionClick,
    handleHighlightClick,
    handleProfileMediaClick,
    handleStoryOwnerClick,
    handleMediaSoundClick,
    handleOpenCreateClick,
    handlePlaceholderClick,
    handleCreateUploadClick,
    handleStoryClick,
    handleExploreClick,
    handleAuthorClick,
    handlePostOptionsClick,
    handleLikeClick,
    handleSaveClick,
    handleLikersClick,
    handleCommentClick,
    handleSharingClick
];
document.addEventListener('click', event => {
    const more = event.target.closest('[data-feed-more]');
    if (more) {
        const view = more.dataset.feedMore;
        if (more.disabled || state.currentView !== view || state.offlinePreview) return;
        const owner = state.signedInAccountId;
        more.disabled = true;
        const load = view === 'home' ? loadMoreHomePosts : loadMoreExplorePosts;
        void load().then(() => {
            if (owner !== state.signedInAccountId || state.currentView !== view || !more.isConnected) return;
            if (view === 'home') renderPostCards(getHomeFeedItems(), undefined, { append: true });
            else renderExplore();
        }).catch(() => {
            more.dataset.manualRetry = 'true';
            if (more.isConnected) showShareFeedback('Could not load more posts. Try again.');
        }).finally(() => { more.disabled = false; });
        return;
    }
    for (const handleClick of clickHandlers) {
        if (handleClick(event))
            return;
    }
});
registerHomeControlEvents();
registerMobileNavigationGestures(document.querySelector('.mobile-nav'));
registerNotificationEvents();
registerLiveEvents();
registerAccountSettingsEvents();
registerProfileEditorEvents();
registerVideoPointerEvents();
registerStoryGestureEvents();
registerStoryShortcutEvents();
registerCommentEvents();
registerKeyboardEvents();
registerControlContextMenu();
registerMessageFormEvents();
registerCommunityEvents();
registerInAppCallControls();
registerExploreSearchEvents();
registerCommentComposerEvents();
registerHighlightEvents();
registerProfileGridEvents();
registerSaveGestures();
registerStoryUploadEvents();
registerStoryToolEvents();
registerStoryExportEvents();
registerStoryOptionEvents();
registerMediaUploadEvents();
registerMediaLikeEvents();
const refreshShell = document.querySelector('.app-shell');
registerHomePullToRefresh(refreshShell, document.getElementById('home-refresh-status'), async view => {
    try {
        if (view === 'reels') { await refreshReelsFeed(); return; }
        if (view === 'home') {
            await loadSession();
            processScheduledPosts();
            syncIncomingPostMentions();
        }
        if (state.signedInAccountId) await refreshConnectedView(view);
        if (state.currentView === view && (view === 'home' || !state.signedInAccountId)) setView(view, { refresh: false });
    } catch {
        showShareFeedback('Could not refresh this screen. Try again.');
    }
}, target => {
    if (target?.closest?.('input, textarea, select, dialog')) return null;
    switch (state.currentView) {
        case 'reels': return target?.closest?.('.reels-feed') || null;
        case 'messages':
            if (state.activeGroupProfileHandle) return null;
            return state.activeConversationHandle
                ? target?.closest?.('.chat-history') || null
                : document.querySelector('.conversation-list') || refreshShell;
        case 'home':
        case 'explore':
        case 'profile': return refreshShell;
        default: return null;
    }
}, target => {
    if (state.currentView === 'reels' || (state.currentView === 'messages' && state.activeConversationHandle)) return target;
    return refreshShell.querySelector('.main-area') || target;
});
document.addEventListener('visibilitychange', () => {
    if (state.signedInAccountId && !state.offlinePreview && !document.hidden) void refreshSavedState().catch(() => {});
    if (state.signedInAccountId && !state.offlinePreview && !document.hidden) {
        void refreshHomeNotifications().catch(() => {});
        if (state.currentView === 'messages') void refreshConnectedView('messages').catch(() => {});
        else void loadCloudInbox().catch(() => {});
    }
    if (!state.offlinePreview && !document.hidden && state.ageVerification?.status !== 'approved' && state.ageVerification?.status !== 'legacy') {
        void refreshAgeVerification().catch(() => {});
    }
});
if (typeof window.setInterval === 'function') {
    let refreshingFooter = false;
    window.setInterval(async () => {
        if (!state.signedInAccountId || state.offlinePreview || document.hidden || refreshingFooter || socialUpdatesConnected()) return;
        refreshingFooter = true;
        try {
            await Promise.allSettled([
                state.currentView === 'messages' ? refreshConnectedView('messages') : loadCloudInbox(),
                refreshHomeNotifications(),
            ]);
        } finally {
            refreshingFooter = false;
        }
    }, 8000);
}
setView("home");
if (demoContentEnabled) {
    if (document.documentElement.classList.contains('android-app')) {
        welcomeScreen.hidden = true;
        document.querySelector('.app-shell').hidden = false;
        document.querySelector('.mobile-nav').hidden = false;
    } else {
        welcomeScreen.hidden = false;
    }
    void loadAccountContent().then(() => openMediaFromHash());
} else {
    if (hasStoredSupabaseSession()) showAndroidCachedHome();
    else {
        welcomeScreen.hidden = false;
        signalAndroidStartupReady();
    }
    if (!openOfflineAccount()) void restoreAccount().catch(() => {
        if (openOfflineAccount()) return;
        clearAndroidCachedHome();
        welcomeScreen.hidden = false;
        showWelcomeForm('login', 'Sign in to connect to your account.');
        signalAndroidStartupReady();
    });
}
window.addEventListener?.('hashchange', () => openMediaFromHash());
document.addEventListener('scroll', () => {
    const view = state.currentView;
    if (view !== 'home' && view !== 'explore') return;
    const button = document.querySelector(`[data-feed-more="${view}"]`);
    if (!button || button.disabled || button.dataset.manualRetry) return;
    const bounds = button.getBoundingClientRect();
    if (bounds.height && bounds.top < window.innerHeight + 200 && bounds.bottom > 0) button.click();
}, { capture: true, passive: true });
let localSaveTimer;
for (const eventName of ['click', 'submit', 'change']) document.addEventListener(eventName, event => {
    // Welcome actions do not mutate local content or trigger a session write.
    if ((!state.signedInAccountId && !demoContentEnabled) || event.target.closest('#welcome-screen')) return;
    if (event.target.closest('.notifications-backdrop, .home-notifications')) return;
    clearTimeout(localSaveTimer);
    localSaveTimer = window.setTimeout(() => persistSession().catch(() => showShareFeedback('Your latest changes could not be saved on this device.')), 300);
});

registerSignupValidation(welcomeScreen);
