import { prepareNextReels, resetReelPrefetch } from './reel-prefetch.js';

// One owner for the feed's playback, including play promises that resolve after a swipe.
export function createReelPlayback(container, canPlay, onAutoplayMuted, environment = globalThis, renewSource) {
    const videos = new Set(container.querySelectorAll('.reel-card video'));
    const visibility = new Map();
    const manuallyPaused = new WeakSet();
    const listeners = [];
    let active = null;
    let pending = null;
    let revision = 0;
    let disposed = false;
    let loadingVideo = null;
    let loadingTimer;
    let timeoutTimer;

    function listen(target, type, callback) {
        target.addEventListener(type, callback);
        listeners.push(() => target.removeEventListener?.(type, callback));
    }

    function eligible(video) {
        return !disposed && !environment.document.hidden && video.isConnected && canPlay(video);
    }

    function isActive(video) {
        return active === video && eligible(video) && !manuallyPaused.has(video);
    }

    function showState(video, value) {
        const card = video.closest('.reel-card');
        card.dataset.playback = value;
        card.setAttribute('aria-busy', String(value === 'loading'));
        const loading = card.querySelector('[data-reel-loading]');
        const error = card.querySelector('[data-reel-error]');
        if (loading) loading.hidden = value !== 'loading';
        if (error) error.hidden = value !== 'error';
    }

    function clearLoading() {
        environment.clearTimeout(loadingTimer);
        environment.clearTimeout(timeoutTimer);
        loadingVideo = null;
    }

    function showError(video) {
        if (!isActive(video)) return;
        clearLoading();
        showState(video, 'error');
    }

    function beginLoading(video) {
        if (!isActive(video) || loadingVideo === video) return;
        clearLoading();
        loadingVideo = video;
        loadingTimer = environment.setTimeout(() => {
            if (isActive(video)) showState(video, 'loading');
        }, 250);
        timeoutTimer = environment.setTimeout(() => showError(video), 10000);
    }

    function requestPlay(video, allowMutedFallback = true) {
        if (!isActive(video)) return;
        const attempt = ++revision;
        pending = video;
        beginLoading(video);
        Promise.resolve(video.play()).then(() => {
            // A late completion must never restart a video left behind by a swipe.
            if (!isActive(video)) video.pause();
            if (attempt !== revision) return;
            pending = null;
            if (isActive(video) && !video.paused) {
                clearLoading();
                showState(video, 'playing');
            }
        }, error => {
            if (attempt !== revision || !isActive(video)) return;
            pending = null;
            if (allowMutedFallback && error.name === 'NotAllowedError' && !video.muted) {
                video.muted = true;
                onAutoplayMuted(video);
                requestPlay(video, false);
            } else if (error.name === 'AbortError' || error.name === 'NotAllowedError') {
                clearLoading();
                showState(video, 'paused');
            } else {
                showError(video);
            }
        });
    }

    function stopActive() {
        revision++;
        pending = null;
        clearLoading();
        const previous = active;
        active = null;
        if (previous) {
            previous.pause();
            previous.preload = 'none';
            showState(previous, 'paused');
        }
    }

    function suspend() {
        stopActive();
        resetReelPrefetch();
    }

    function selectVisible() {
        let next = null;
        let largest = 0.6;
        for (const [video, ratio] of visibility) {
            if (ratio >= largest && eligible(video)) {
                largest = ratio;
                next = video;
            }
        }
        if (!next) {
            // Keep the prepared window during the gap between two snapped cards.
            stopActive();
            return;
        }
        if (next === active) return;
        stopActive();
        active = next;
        active.preload = 'auto';
        if (!manuallyPaused.has(active)) requestPlay(active);
        // Warming is independent of successful autoplay and never plays future cards.
        prepareNextReels(active, canPlay, environment);
    }

    function toggle(video) {
        if (!videos.has(video)) return false;
        if (video !== active || !eligible(video)) return true;
        if (!video.paused || pending === video) {
            manuallyPaused.add(video);
            revision++;
            pending = null;
            clearLoading();
            video.pause();
            showState(video, 'paused');
        } else {
            manuallyPaused.delete(video);
            requestPlay(video);
        }
        return true;
    }

    function bindVideo(video) {
        listen(video, 'playing', () => {
            if (!isActive(video)) { video.pause(); return; }
            clearLoading();
            showState(video, 'playing');
        });
        listen(video, 'waiting', () => beginLoading(video));
        listen(video, 'stalled', () => beginLoading(video));
        listen(video, 'error', () => showError(video));
        const retry = video.closest('.reel-card').querySelector('[data-reel-video-retry]');
        if (retry) listen(retry, 'click', async () => {
            if (video !== active || !eligible(video)) return;
            manuallyPaused.delete(video);
            const attempt = ++revision;
            clearLoading();
            if (renewSource) {
                beginLoading(video);
                try {
                    const url = await renewSource(video);
                    if (attempt !== revision || !isActive(video)) return;
                    if (url) video.src = url;
                } catch {
                    if (attempt === revision) showError(video);
                    return;
                }
            }
            showState(video, 'paused');
            video.load();
            requestPlay(video);
        });
    }
    for (const video of videos) {
        if (video.dataset?.restoreManualPause === 'true') {
            manuallyPaused.add(video);
            delete video.dataset.restoreManualPause;
        }
        bindVideo(video);
    }

    const observer = environment.IntersectionObserver
        ? new environment.IntersectionObserver(entries => {
            for (const entry of entries) {
                if (entry.isIntersecting && entry.intersectionRatio >= 0.6) {
                    visibility.set(entry.target, entry.intersectionRatio);
                } else {
                    visibility.delete(entry.target);
                }
            }
            selectVisible();
        }, { root: container, threshold: [0, 0.25, 0.6, 1] })
        : null;
    if (observer) videos.forEach(video => observer.observe(video));
    else {
        // Older WebViews retain the same single-video behavior using scroll geometry.
        const updateVisibility = () => {
            const bounds = container.getBoundingClientRect();
            visibility.clear();
            for (const video of videos) {
                const rect = video.getBoundingClientRect();
                const overlap = Math.max(0, Math.min(rect.bottom, bounds.bottom) - Math.max(rect.top, bounds.top));
                const ratio = overlap / Math.max(1, rect.height);
                if (ratio >= 0.6) visibility.set(video, ratio);
            }
            selectVisible();
        };
        listen(container, 'scroll', updateVisibility);
        updateVisibility();
    }
    listen(environment.document, 'visibilitychange', () => {
        if (environment.document.hidden) suspend();
        else selectVisible();
    });
    listen(environment.window || environment, 'pagehide', suspend);
    listen(environment.window || environment, 'pageshow', selectVisible);

    return {
        toggle,
        isManuallyPaused: video => manuallyPaused.has(video),
        suspend,
        refresh: selectVisible,
        add(incoming) {
            if (disposed) return;
            for (const video of incoming) {
                if (videos.has(video)) continue;
                videos.add(video);
                bindVideo(video);
                observer?.observe(video);
            }
            if (active) prepareNextReels(active, canPlay, environment);
        },
        destroy() {
            disposed = true;
            observer?.disconnect();
            suspend();
            listeners.forEach(remove => remove());
            visibility.clear();
        },
    };
}
