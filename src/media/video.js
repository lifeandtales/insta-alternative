import { actionIcon } from '../components/action-icons.js';
import { showShareFeedback } from '../components/feedback.js';
import { videoFullscreenBackdrop, videoFullscreenStage } from '../core/dom.js';
import { state } from '../core/state.js';
import { doubleTapLike } from '../features/likes.js';
import { openProfileMedia } from '../features/profile.js';
import { reels as reelItems } from '../data/sample-data.js';
import { findEntity } from '../data/entities.js';
import { canViewMedia, mediaNeedsWarning } from '../core/social.js';
import { observeQualifiedVideoView } from './video-views.js';
import { renewCloudReelVideo } from '../storage/cloud-reels.js';
import { createReelPlayback } from './reel-playback.js';

let reelPlayback = null;
let reelPlaybackContainer = null;
const observedPostVideos = new WeakMap();
const inlineVideoSelector = '.likeable-media video, video[data-visible-video]';
export const videoSoundButton = '<button class="video-sound-toggle" type="button" data-video-sound aria-label="Turn video sound on" aria-pressed="false">🔇</button>';

export function suspendReelPlayback() {
    reelPlayback?.suspend();
}

export function refreshReelPlayback() {
    reelPlayback?.refresh();
}

export function reelWasManuallyPaused(video) {
    return reelPlayback?.isManuallyPaused(video) === true;
}

export function releaseReelPlayback() {
    reelPlayback?.destroy();
    reelPlayback = null;
    reelPlaybackContainer = null;
}

export function canPlayInlineVideo(video) {
    if (state.deletionRequestedAt || !video || video.closest('.reel-gated')) return false;
    const media = video.closest('.likeable-media');
    if (!media?.dataset?.likeableId) return true;
    const type = media.dataset.likeableType || 'post';
    const entity = findEntity(type, Number(media.dataset.likeableId));
    return Boolean(entity && canViewMedia(entity) && (!mediaNeedsWarning(entity) || state.revealedMediaKeys.has(`${type}:${entity.id}`)));
}

export function observePostVideos(container) {
    if (container.querySelectorAll('.reel-card video').length) {
        if (reelPlayback && reelPlaybackContainer === container) {
            reelPlayback.add(container.querySelectorAll('.reel-card video'));
        } else {
            releaseReelPlayback();
            reelPlaybackContainer = container;
            reelPlayback = createReelPlayback(container,
                video => state.currentView === 'reels' && canPlayInlineVideo(video),
                video => {
                    const sound = video.closest('.reel-card').querySelector('[data-video-sound]');
                    if (sound) updateSoundButton(sound, true, 'video');
                }, globalThis, async video => {
                    const reel = findEntity('reel', Number(video.closest('.reel-card').dataset.reelId));
                    if (!reel?.cloudContentId) return;
                    const url = await renewCloudReelVideo(reel);
                    if (!url) throw new Error('Could not renew the Reel link');
                    return url;
                });
        }
    }
    const previouslyObserved = observedPostVideos.get(container);
    const currentVideos = new Set();
    container.querySelectorAll(inlineVideoSelector).forEach((video) => {
        if (video.closest('.likeable-media')) observeQualifiedVideoView(video, canPlayInlineVideo);
        if (video.dataset.originalAudioMuted === 'true' && !video.dataset.originalMuteBound) {
            video.dataset.originalMuteBound = 'true'; video.muted = true;
            video.addEventListener('volumechange', () => { if (!video.muted) video.muted = true; });
        }
        const card = video.closest('.reel-card');
        if (card && !video.dataset.watchTracked) {
            video.dataset.watchTracked = 'true'; video.muted = video.dataset.originalAudioMuted === 'true' || state.reelMuted;
            let lastMediaTime = video.currentTime || 0;
            const button = card.querySelector('[data-reel-play]');
            const updatePlaybackControl = () => {
                card.dataset.paused = String(video.paused);
                if (button) { button.textContent = video.paused ? '▶' : 'Ⅱ'; button.setAttribute('aria-label', video.paused ? 'Play reel' : 'Pause reel'); }
            };
            updatePlaybackControl();
            video.addEventListener('pause', updatePlaybackControl);
            video.addEventListener('playing', () => {
                updatePlaybackControl(); lastMediaTime = video.currentTime;
            });
            video.addEventListener('timeupdate', () => {
                const elapsed = video.currentTime - lastMediaTime; lastMediaTime = video.currentTime;
                // Seeking and loop resets are not watch time.
                if (!video.paused && !video.seeking && elapsed > 0 && elapsed <= 2) {
                    const item = reelItems.find(value => value.id === Number(card.dataset.reelId));
                    if (item) item.watchTimeSeconds = (item.watchTimeSeconds ?? (item.views || 0) * 4) + elapsed;
                }
            });
        }
        if (!card && postVideoObserver) {
            currentVideos.add(video);
            if (!previouslyObserved?.has(video)) postVideoObserver.observe(video);
        }
    });
    for (const video of previouslyObserved || []) {
        if (!currentVideos.has(video) && !video.isConnected) postVideoObserver?.unobserve(video);
    }
    observedPostVideos.set(container, currentVideos);
}

export function updateSoundButton(button, muted, subject) {
    if (button.classList.contains('reel-sound-toggle')) button.innerHTML = actionIcon(muted ? 'sound-off' : 'sound-on');
    else button.textContent = muted ? "🔇" : "🔊";
    button.setAttribute("aria-label", `Turn ${subject} sound ${muted ? "on" : "off"}`);
    button.setAttribute("aria-pressed", String(!muted));
}

export function openVideoFullscreen(video) {
    if (state.fullscreenVideo || !video?.isConnected || !canPlayInlineVideo(video))
        return;
    const wrapper = video.closest(".likeable-media");
    if (!wrapper)
        return;
    state.fullscreenVideo = video;
    state.fullscreenVideoWasPlaying = !video.paused && !video.ended;
    state.fullscreenVideoWrapper = wrapper;
    state.fullscreenVideoOriginalParent = wrapper.parentElement;
    state.fullscreenVideoOriginalNextSibling = wrapper.nextSibling;
    videoFullscreenStage.replaceChildren(wrapper);
    videoFullscreenBackdrop.hidden = false;
    document.body.classList.add("video-fullscreen-open");
    if (state.fullscreenVideoWasPlaying) {
        video.play().catch((error) => {
            if (error.name !== "AbortError")
                showShareFeedback("This video couldn't continue in fullscreen.");
        });
    }
    document.querySelector(".video-fullscreen-exit").focus();
}

export function closeVideoFullscreen() {
    if (!state.fullscreenVideoWrapper || !state.fullscreenVideoOriginalParent)
        return;
    const video = state.fullscreenVideo;
    const shouldResume = video && !video.paused && !video.ended;
    if (state.fullscreenVideoOriginalNextSibling?.parentElement === state.fullscreenVideoOriginalParent) {
        state.fullscreenVideoOriginalParent.insertBefore(state.fullscreenVideoWrapper, state.fullscreenVideoOriginalNextSibling);
    }
    else {
        state.fullscreenVideoOriginalParent.append(state.fullscreenVideoWrapper);
    }
    videoFullscreenBackdrop.hidden = true;
    videoFullscreenStage.replaceChildren();
    document.body.classList.remove("video-fullscreen-open");
    state.fullscreenVideo = null;
    state.fullscreenVideoWasPlaying = false;
    state.fullscreenVideoWrapper = null;
    state.fullscreenVideoOriginalParent = null;
    state.fullscreenVideoOriginalNextSibling = null;
    if (shouldResume) {
        video.play().catch((error) => {
            if (error.name !== "AbortError")
                showShareFeedback("This video couldn't resume inline.");
        });
    }
    video?.focus();
}

export function toggleFullscreenVideoPlayback() {
    if (!state.fullscreenVideo || !canPlayInlineVideo(state.fullscreenVideo))
        return;
    if (state.fullscreenVideo.paused) {
        state.fullscreenVideo.play().catch((error) => {
            if (error.name !== "AbortError")
                showShareFeedback("This video couldn't resume.");
        });
    }
    else {
        state.fullscreenVideo.pause();
    }
}

export function handleReelTap(video) {
    if (!canPlayInlineVideo(video)) return;
    if (state.pendingVideoTap?.video === video) {
        clearTimeout(state.pendingVideoTap.timer);
        state.pendingVideoTap = null;
        doubleTapLike(video.closest('.likeable-media'));
        return;
    }
    if (state.pendingVideoTap) clearTimeout(state.pendingVideoTap.timer);
    const timer = window.setTimeout(() => {
        state.pendingVideoTap = null;
        if (video.isConnected && state.currentView === 'reels') toggleInlinePlayback(video);
    }, 300);
    state.pendingVideoTap = { video, timer };
}

export function handleVideoTap(video) {
    if (!canPlayInlineVideo(video)) return;
    if (state.suppressNextVideoClick) {
        state.suppressNextVideoClick = false;
        return;
    }
    if (video.closest('.reel-card')) {
        toggleInlinePlayback(video);
        return;
    }
    if (state.fullscreenVideo === video) {
        toggleFullscreenVideoPlayback();
        return;
    }
    if (state.pendingVideoTap?.video === video) {
        clearTimeout(state.pendingVideoTap.timer);
        state.pendingVideoTap = null;
        doubleTapLike(video.closest(".likeable-media"));
        return;
    }
    if (state.pendingVideoTap)
        clearTimeout(state.pendingVideoTap.timer);
    const timer = window.setTimeout(() => {
        state.pendingVideoTap = null;
        const exploreTile = video.closest(".explore-thumbnail");
        if (exploreTile)
            openProfileMedia("post", Number(exploreTile.dataset.id), exploreTile);
        else
            openVideoFullscreen(video);
    }, 320);
    state.pendingVideoTap = { video, timer };
}

export function toggleInlinePlayback(video) {
    if (!canPlayInlineVideo(video)) return;
    if (video.closest('.reel-card') && reelPlayback?.toggle(video)) return;
    if (video.paused) video.play().catch(() => showShareFeedback('This video could not play. Check your connection and try again.'));
    else video.pause();
}

export function startVideoHold(video) {
    if (!canPlayInlineVideo(video)) return;
    if (!video.closest(".likeable-media") || state.fullscreenVideo === video)
        return;
    clearTimeout(state.videoHoldTimer);
    state.heldVideo = null;
    state.heldVideoWasPlaying = false;
    state.videoHoldTimer = window.setTimeout(() => {
        state.heldVideo = video;
        state.heldVideoWasPlaying = !video.paused && !video.ended;
        video.pause();
    }, 180);
}

export function endVideoHold() {
    clearTimeout(state.videoHoldTimer);
    state.videoHoldTimer = 0;
    if (!state.heldVideo)
        return;
    const video = state.heldVideo;
    const shouldResume = state.heldVideoWasPlaying;
    state.heldVideo = null;
    state.heldVideoWasPlaying = false;
    state.suppressNextVideoClick = true;
    window.setTimeout(() => { state.suppressNextVideoClick = false; }, 500);
    if (shouldResume && canPlayInlineVideo(video)) {
        video.play().catch((error) => {
            if (error.name !== "AbortError")
                showShareFeedback("This video couldn't resume.");
        });
    }
}
let postVideoObserver = null;

export function initializeVideoObserver() {
    document.addEventListener('visibilitychange', () => {
        if (document.hidden) document.querySelectorAll(inlineVideoSelector).forEach(video => video.pause());
    });
    postVideoObserver = "IntersectionObserver" in window
        ? new IntersectionObserver((entries) => {
            entries.forEach((entry) => {
                const video = entry.target;
                if (!video.isConnected) { postVideoObserver.unobserve(video); return; }
                if (video.closest('.reel-card')) return;
                if (document.hidden) { video.pause(); return; }
                if (entry.isIntersecting && entry.intersectionRatio >= 0.6) {
                    if (!canPlayInlineVideo(video)) { video.pause(); return; }
                    video.play().catch(error => {
                        if (error.name === 'AbortError') return;
                        if (error.name === 'NotAllowedError' && !video.muted) {
                            video.muted = true;
                            const sound = video.closest('.likeable-media, [data-inline-video-player]')?.querySelector('[data-video-sound]');
                            if (sound) updateSoundButton(sound, true, 'video');
                            video.play().catch(() => {});
                            return;
                        }
                        if (error.name === 'NotAllowedError') showShareFeedback("Tap the video to play it.");
                    });

                }
                else if (video !== state.fullscreenVideo) {
                    video.pause();
                }
            });
        }, { threshold: 0.6 })
        : null;
}

