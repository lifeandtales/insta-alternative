import test from 'node:test';
import assert from 'node:assert/strict';
import { loadApp } from './helpers/app-harness.js';

test('completed verification is excluded from notification rows and the unread badge', async () => {
    const app = await loadApp();
    const { state } = app.exportsOf('src/core/state.js');
    const notifications = app.exportsOf('src/features/notifications.js');
    state.signedInAccountId = 'owner';
    state.offlinePreview = true;
    const rows = [
        { id: 'approval', kind: 'age_verification', payload: { outcome: 'approved' } },
        { id: 'rejection', kind: 'age_verification', payload: { outcome: 'rejected' } },
        { id: 'report', kind: 'moderation', payload: { message: 'Report reviewed' } },
    ].map(row => ({ ...row, created_at: '2026-11-30T00:00:00Z', read: false }));
    notifications.restoreNotificationCache('owner', { items: rows, unread: 3 });
    const badge = app.element('.home-notifications .notification-badge');
    const content = app.element('.notifications-content');
    notifications.renderNotificationsPage();
    assert.equal(badge.textContent, '2');
    assert.match(content.innerHTML, /rejection/);
    assert.doesNotMatch(content.innerHTML, /approval/);
    state.ageVerification = { status: 'approved', range: 'adult' };
    notifications.renderNotificationsPage();
    assert.equal(badge.textContent, '1');
    assert.doesNotMatch(content.innerHTML, /Account verification/);
    assert.match(content.innerHTML, /Report reviewed/);
});

test('opening the bell marks existing notices read, persists them, and keeps the list',async()=>{
    const app=await loadApp(),{state}=app.exportsOf('src/core/state.js'),{currentUser}=app.exportsOf('src/data/sample-data.js');
    const notifications=app.exportsOf('src/features/notifications.js');
    state.localStoryNotifications=[
        {recipient:currentUser.handle,storyId:'one',actor:'@aribloom',read:false,demo:false},
        {recipient:currentUser.handle,storyId:'two',actor:'@noahvale',read:false,kind:'story-mention'},
        {recipient:'@noahvale',storyId:'other',actor:'@aribloom',read:false}
    ];
    const badge=app.element('.home-notifications .notification-badge');notifications.updateNotificationBadge();assert.equal(badge.textContent,'2');
    notifications.openNotifications(app.element('.home-notifications'));
    assert.equal(badge.hidden,true);assert.equal(badge.textContent,'');assert.equal(app.element('.home-notifications').getAttribute('aria-label'),'Notifications');
    assert.equal(state.localStoryNotifications[0].read,true);assert.equal(state.localStoryNotifications[1].read,true);assert.equal(state.localStoryNotifications[2].read,false);
    assert.match(app.element('.notifications-content').innerHTML,/data-story-notice="one"/);assert.match(app.element('.notifications-content').innerHTML,/data-story-notice="two"/);
    const saved=JSON.parse(app.storage.get('insta-preferences-v1'));assert.equal(saved.localStoryNotifications[0].read,true);
    notifications.closeNotifications();notifications.openNotifications(app.element('.home-notifications'));assert.equal(badge.hidden,true);
    notifications.recordIncomingStoryLike({id:'new',handle:currentUser.handle},{handle:'@aribloom',name:'Ari Bloom'});
    assert.equal(badge.hidden,false);assert.equal(badge.textContent,'1');
    notifications.closeNotifications();notifications.openNotifications(app.element('.home-notifications'));assert.equal(badge.hidden,true);
});

test('Notifications is a page in browser history and Back restores Home',async()=>{
    const app=await loadApp(),{state}=app.exportsOf('src/core/state.js');
    const notifications=app.exportsOf('src/features/notifications.js');
    notifications.openNotifications(app.element('.home-notifications'));
    assert.equal(state.currentView,'notifications');assert.equal(app.element('#notifications-page').hidden,false);assert.equal(app.element('#feed').hidden,true);
    assert.equal(app.context.window.history.state.instaApp.view,'notifications');assert.equal(app.element('body').classList.contains('notifications-open'),true);
    notifications.closeNotifications();assert.equal(state.currentView,'home');assert.equal(app.element('#notifications-page').hidden,true);assert.equal(app.element('#feed').hidden,false);
    assert.equal(app.element('body').classList.contains('notifications-open'),false);
});

test('a notification Story opens over the page and browser Back returns to the notification list',async()=>{
    const app=await loadApp(),{state}=app.exportsOf('src/core/state.js');
    const notifications=app.exportsOf('src/features/notifications.js');app.element('.story-reply-form').reset=()=>{};
    notifications.openNotifications(app.element('.home-notifications'));
    const click=app.listeners.find(l=>l.key==='#notifications-page'&&l.type==='click').callback;
    click({target:{closest:selector=>selector==='[data-story-notice]'?{dataset:{storyNotice:'ari-story-mention-demo'}}:null}});
    assert.equal(state.currentView,'notifications');assert.equal(app.element('.story-viewer-backdrop').hidden,false);
    app.context.window.history.back();assert.equal(app.element('.story-viewer-backdrop').hidden,true);assert.equal(state.currentView,'notifications');assert.equal(app.element('#notifications-page').hidden,false);
    notifications.closeNotifications();assert.equal(state.currentView,'home');
});

test('New and Earlier sections preserve newest-first order and put missing times last',async()=>{
    const app=await loadApp(),{state}=app.exportsOf('src/core/state.js'),{currentUser,conversations}=app.exportsOf('src/data/sample-data.js');
    conversations.forEach(chat=>chat.unread=false);
    state.incomingFollowRequests=['@aribloom'];state.localApprovalNotices=[{recipient:currentUser.handle,createdAt:300}];
    state.localStoryNotifications=[{recipient:currentUser.handle,actor:'@aribloom',storyId:'older',createdAt:100},{recipient:currentUser.handle,actor:'@noahvale',storyId:'latest',createdAt:1792738800000-60000}];
    const notifications=app.exportsOf('src/features/notifications.js'),items=notifications.availableLocalNotifications();
    assert.equal(items[0].storyId,'latest');assert.equal(items[1].title,'Follow request approved');assert.equal(items[2].storyId,'older');
    notifications.openNotifications(app.element('.home-notifications'));
    assert.match(app.element('.notifications-content').innerHTML,
        /<h2>New<\/h2>[\s\S]*data-story-notice="latest"[\s\S]*<h2>Earlier<\/h2>[\s\S]*data-story-notice="older"[\s\S]*Follow requests/);
});

test('notification ages switch from now to minutes, hours and days at the requested boundaries',async()=>{
    const app=await loadApp(),{formatNotificationAge}=app.exportsOf('src/features/notifications.js');
    const now=1792738800000;
    for(const [seconds,label]of [[0,'Just now'],[59,'Just now'],[60,'1 minute ago'],[120,'2 minutes ago'],[3599,'59 minutes ago'],[3600,'1 hour ago'],[7200,'2 hours ago'],[86399,'23 hours ago'],[86400,'1 day ago'],[259200,'3 days ago']])assert.equal(formatNotificationAge(now-seconds*1000,now),label);
    assert.equal(formatNotificationAge(0,now),'');assert.equal(formatNotificationAge(now+60000,now),'Just now');
});

test('Story notices show the actor, inline relative time, and a trailing media link',async()=>{
    const app=await loadApp(),{state}=app.exportsOf('src/core/state.js'),{currentUser}=app.exportsOf('src/data/sample-data.js');
    state.localStoryNotifications=[{recipient:currentUser.handle,storyId:'ari-story-mention-demo',actor:'@aribloom',actorName:'Ari Bloom',kind:'story-mention',createdAt:1792738800000-120000,demo:true}];
    app.exportsOf('src/features/notifications.js').openNotifications(app.element('.home-notifications'));
    const html=app.element('.notifications-content').innerHTML;
    assert.match(html,/<img class="notification-avatar"[^>]*alt=""/);
    assert.match(html,/<strong>Ari Bloom<\/strong> mentioned you in their story\. <time[^>]*>2 minutes ago<\/time>/);
    assert.match(html,/data-story-notice="ari-story-mention-demo"[^>]*><img/);
    assert.doesNotMatch(html,/>View story<\/button>/);
});

test('an incoming Story like notifies once and retains that exact Story thumbnail after removal',async()=>{
    const app=await loadApp(),{state}=app.exportsOf('src/core/state.js'),{currentUser}=app.exportsOf('src/data/sample-data.js');
    state.localStoryNotifications=[];
    const notifications=app.exportsOf('src/features/notifications.js');
    const story={id:'liked-photo',handle:currentUser.handle,user:currentUser.name,type:'image',media:'liked-photo.jpg',expiresAt:1792738800000+3600000};
    state.stories.push(story);
    assert.equal(notifications.recordIncomingStoryLike(story,{handle:'@noahvale',name:'Noah Vale'}),true);
    assert.equal(notifications.recordIncomingStoryLike(story,{handle:'@noahvale',name:'Noah Vale'}),false);
    assert.equal(state.localStoryNotifications.length,1);assert.equal(state.localStoryNotifications[0].storyPreview.media,'liked-photo.jpg');
    notifications.openNotifications(app.element('.home-notifications'));
    let html=app.element('.notifications-content').innerHTML;
    assert.match(html,/data-story-notice="liked-photo"[^>]*><img src="liked-photo.jpg"/);
    state.stories=state.stories.filter(item=>item.id!==story.id);
    notifications.renderNotificationsPage();html=app.element('.notifications-content').innerHTML;
    assert.match(html,/data-story-notice="liked-photo"[^>]*disabled><img src="liked-photo.jpg"/);
    const saved=JSON.parse(app.storage.get('insta-preferences-v1'));assert.equal(saved.localStoryNotifications[0].storyPreview.media,'liked-photo.jpg');
});

test('likes group by exact content and unique people while mentions always remain separate',async()=>{
    const app=await loadApp(),{state}=app.exportsOf('src/core/state.js'),{currentUser}=app.exportsOf('src/data/sample-data.js');
    const notifications=app.exportsOf('src/features/notifications.js');
    app.exportsOf('src/data/sample-data.js').conversations.forEach(chat=>chat.unread=false);state.incomingFollowRequests=[];state.localApprovalNotices=[];
    const notice=(actor,storyId,createdAt,extra={})=>({recipient:currentUser.handle,actor,actorName:actor,storyId,createdAt,read:false,...extra});
    state.localStoryNotifications=[
        notice('Ari','same',100),notice('Noah','same',200),notice('Noah','same',150),notice('Ava','same',250),notice('Theo','same',300),notice('Lena','same',350),
        notice('Ari','different',400),
        notice('Ari',undefined,500,{kind:'post-like',postId:'same'}),notice('Noah',undefined,550,{kind:'post-like',postId:'same'}),
        notice('Ari','mention-a',600,{kind:'story-mention'}),notice('Noah','mention-a',650,{kind:'story-mention'}),notice('Ari','mention-b',700,{kind:'story-mention'})
    ];
    const items=notifications.availableLocalNotifications();
    assert.equal(items.length,7);
    const story=items.find(item=>item.storyId==='same');assert.equal(story.otherCount,4);assert.equal(story.actor,'Lena');assert.equal(story.createdAt,350);
    assert.equal(items.find(item=>item.storyId==='different').otherCount,0);
    assert.equal(items.filter(item=>item.kind==='post-like').length,2);
    assert.equal(items.filter(item=>item.kind==='story-mention').length,3);
    notifications.updateNotificationBadge();assert.equal(app.element('.home-notifications .notification-badge').textContent,'7');
    notifications.openNotifications(app.element('.home-notifications'));assert.match(app.element('.notifications-content').innerHTML,/<strong>Lena and 4 others<\/strong> liked your story/);
    assert.equal(app.element('.home-notifications .notification-badge').hidden,true);
});

test('a new liker updates the existing card and unread count without duplicating the card',async()=>{
    const app=await loadApp(),{state}=app.exportsOf('src/core/state.js'),{currentUser}=app.exportsOf('src/data/sample-data.js');
    const notifications=app.exportsOf('src/features/notifications.js');
    state.localStoryNotifications=[{recipient:currentUser.handle,storyId:'one',actor:'@aribloom',actorName:'Ari',createdAt:100,read:true}];
    notifications.recordIncomingStoryLike({id:'one',handle:currentUser.handle,type:'image',media:'one.jpg'},{handle:'@noahvale',name:'Noah'});
    const items=notifications.availableLocalNotifications().filter(item=>item.storyId==='one');assert.equal(items.length,1);assert.equal(items[0].otherCount,1);assert.equal(items[0].read,false);
    assert.equal(app.element('.home-notifications .notification-badge').textContent,'1');
});

test('unread chats stay in Messages even when a conversation is unmuted', async () => {
    const app = await loadApp();
    const { currentUser, conversations } = app.exportsOf('src/data/sample-data.js');
    const { availableLocalNotifications } = app.exportsOf('src/features/notifications.js');
    const chat = {
        handle: '@mute-test-group', user: 'Muted group test', isGroup: true,
        members: [currentUser.handle], unread: true, unreadCount: 4, muted: true,
    };
    conversations.push(chat);
    const hasAlert = () => availableLocalNotifications().some(item => item.text === 'You have unread messages in Muted group test.');
    assert.equal(hasAlert(), false);
    assert.equal(chat.unreadCount, 4);
    chat.muted = false;
    assert.equal(hasAlert(), false);
    assert.equal(chat.unreadCount, 4);
});

test('50 distinct likes collapse into a single post alert without mixing post and Reel identifiers', async () => {
    const app = await loadApp();
    const { groupLikeNotifications } = app.exportsOf('src/features/notifications.js');
    const notices = Array.from({ length: 50 }, (_, index) => ({
        recipient: 'owner', actor: 'viewer' + index, kind: 'post-like', entityType: 'post',
        postId: 19, createdAt: 100 + index, read: index !== 49,
    }));
    notices.push({ ...notices[0] }, { ...notices[0], entityType: 'reel' });
    const result = groupLikeNotifications(notices);
    assert.equal(result.length, 2);
    assert.equal(result[0].actor, 'viewer49');
    assert.equal(result[0].otherCount, 49);
    assert.equal(result[0].read, false);
    assert.equal(result[1].entityType, 'reel');
});

test('notification refresh keeps a previously loaded older page', async () => {
    const app = await loadApp();
    const create = app.document.createElement;
    app.document.createElement = tag => Object.assign(create(tag), { remove() {} });
    app.document.head = { append: script => script.onload() };
    const { state } = app.exportsOf('src/core/state.js');
    state.signedInAccountId = 'viewer';
    state.currentView = 'notifications';
    const calls = [];
    app.context.window.supabase = { createClient: () => ({ async rpc(name, args) {
        if (name === 'mark_home_notifications_read') return { data: null };
        assert.equal(name, 'home_notification_history');
        const offset = args.page_offset;
        calls.push(offset);
        return { data: { items: [{ id: offset ? 'old-notice' : 'recent-notice', kind: 'age_verification',
            payload: {}, created_at: '2026-10-20T00:00:00Z', read: true }], total: 2, unread: 0 } };
    } }) };
    const { refreshHomeNotifications } = app.exportsOf('src/features/notifications.js');
    await refreshHomeNotifications();
    await refreshHomeNotifications({ older: true });
    await refreshHomeNotifications();
    assert.match(app.element('.notifications-content').innerHTML, /old-notice/);
    assert.deepEqual(calls, [0, 1, 0]);
});
