import { refreshOpenImageLikers } from './likes.js';
import { refreshOpenCloudComments } from './comments.js';
import { state } from '../core/state.js';
import { loadCloudInbox } from './cloud-chat.js';
import { refreshConnectedView } from '../core/navigation.js';
import { cloudPerson, rememberCloudPerson } from './cloud-people.js';
import { currentUser, reels } from '../data/sample-data.js';
import { renderExplore, refreshVisibleExplorePeople } from './explore.js';
import { loadCloudStories } from '../storage/cloud-stories.js';
import { renderStories } from './stories.js';
import { getSupabaseClient } from '../storage/supabase.js';
import { handleHomeNotificationEvent, refreshHomeNotifications } from './notifications.js';

let liveOwner;
let channel;
let refreshTimer;
let storyRefreshTimer;
let inboxRefreshTimer;
let liveStatus;

export function socialUpdatesConnected() {
    return liveOwner === state.signedInAccountId && liveStatus === 'SUBSCRIBED';
}

export async function subscribeToSocialUpdates(owner) {
    if (liveOwner === owner) return;
    const client = await getSupabaseClient();
    if (state.signedInAccountId !== owner || liveOwner === owner || typeof client.channel !== 'function') return;
    if (channel) await client.removeChannel(channel);
    liveOwner = owner;
    liveStatus = null;
    const next = client.channel('connected-social-' + owner);
    for (const event of ['INSERT', 'UPDATE']) {
        next.on('postgres_changes', { event, schema: 'public', table: 'app_notifications', filter: 'recipient_id=eq.' + owner }, change => {
            if (owner === state.signedInAccountId && !document.hidden) handleHomeNotificationEvent(change.new, event === 'INSERT');
        });
    }
    for (const table of ['media_comments', 'comment_replies']) {
        next.on('postgres_changes', { event: 'INSERT', schema: 'public', table }, () => {
            if (state.signedInAccountId === owner && !document.hidden) void refreshOpenCloudComments().catch(() => {});
        });
    }
    for (const [table, column] of [['group_invitations', 'recipient_id'], ['group_members', 'user_id']]) {
        next.on('postgres_changes', { event: 'INSERT', schema: 'public', table, filter: column + '=eq.' + owner }, () => {
            if (owner === state.signedInAccountId && !document.hidden && state.currentView === 'messages') {
                void refreshConnectedView('messages').catch(() => {});
            }
        });
    }
    for (const table of ['profiles', 'account_follows', 'messages', 'image_posts', 'media_content', 'image_post_comments', 'conversation_preferences', 'message_reactions']) {
        for (const event of ['media_content', 'message_reactions', 'messages', 'account_follows'].includes(table) ? ['INSERT', 'UPDATE', 'DELETE'] : ['INSERT', 'UPDATE']) next.on('postgres_changes', { event, schema: 'public', table }, change => {
            if (owner !== state.signedInAccountId) return;
            const view = state.currentView;
            const profile = table === 'profiles' ? change.new : null;
            const previousPrivacy = profile?.username
                ? (profile.id === owner ? currentUser.isPrivate : cloudPerson('@' + profile.username)?.isPrivate)
                : undefined;
            if (profile?.username && typeof profile.is_private === 'boolean') {
                const handle = '@' + profile.username;
                const previous = previousPrivacy;
                rememberCloudPerson(profile);
                if (profile.id === owner) currentUser.isPrivate = profile.is_private;
                if (view === 'explore' && !document.hidden && (previous !== profile.is_private ||
                    (profile.is_private && state.activeExplorePosts.some(post => post.handle === handle)))) renderExplore();
            }
            if (document.hidden) return;
            if (view === 'reels' && document.querySelector('#reels-feed .reel-card')) {
                // Revalidate items already in the queue when their access or content changes.
                const queued = new Set(state.reelFeedSelection?.ids || []);
                if (table === 'media_content' && !queued.has(change.new?.id || change.old?.id)) return;
                if (profile && (!reels.some(reel => queued.has(reel.cloudContentId) && reel.cloudOwnerId === profile.id)
                    || previousPrivacy === profile.is_private)) return;
                if (table === 'account_follows' && event !== 'DELETE' &&
                    (change.new?.follower_id !== owner || !reels.some(reel => queued.has(reel.cloudContentId) &&
                        reel.cloudOwnerId === change.new.followed_id))) return;
            }
            if (table === 'messages' && view !== 'messages') {
                clearTimeout(inboxRefreshTimer);
                inboxRefreshTimer = setTimeout(() => {
                    if (state.signedInAccountId === owner && !document.hidden && state.currentView !== 'messages') {
                        void loadCloudInbox().catch(() => {});
                    }
                }, 180);
            }
            const relevant = table === 'profiles' || table === 'account_follows'
                || (['messages', 'conversation_preferences', 'message_reactions'].includes(table) && view === 'messages')
                || (table === 'image_posts' && ['home', 'profile', 'explore'].includes(view))
                || (table === 'image_post_comments' && ['home', 'profile', 'explore'].includes(view))
                || (table === 'media_content' && ['home', 'reels', 'messages'].includes(view));
            if (!relevant) return;
            clearTimeout(refreshTimer);
            refreshTimer = setTimeout(() => {
                if (state.signedInAccountId !== owner || state.currentView !== view) return;
                if (view === 'explore') refreshVisibleExplorePeople();
                void refreshConnectedView(view, { background: true }).then(() => Promise.all([refreshOpenCloudComments(), refreshOpenImageLikers()])).catch(() => {});
            }, 180);
        });
    }
    channel = next.subscribe(status => {
        if (owner !== liveOwner || owner !== state.signedInAccountId) return;
        liveStatus = status;
        if (status === 'SUBSCRIBED') {
            void refreshHomeNotifications().catch(() => {});
            if (state.currentView === 'messages') void refreshConnectedView('messages').catch(() => {});
            else void loadCloudInbox().catch(() => {});
        }
    });
    window.clearInterval?.(storyRefreshTimer);
    storyRefreshTimer = window.setInterval?.(() => {
        if (state.signedInAccountId !== owner || state.currentView !== 'home' || document.hidden) return;
        void loadCloudStories({ iconsOnly: true }).then(() => {
            if (state.signedInAccountId === owner && state.currentView === 'home') renderStories();
        }).catch(() => {});
    }, 60000);
}
