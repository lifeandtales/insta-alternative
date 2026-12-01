import { state } from '../core/state.js';

export function showShareFeedback(message, { retry } = {}) {
    if (state.deletionRequestedAt) return;
    const feedback = document.getElementById("share-feedback");
    feedback.textContent = message;
    if (retry) {
        const button = document.createElement('button');
        button.type = 'button';
        button.textContent = 'Retry';
        button.addEventListener('click', () => {
            feedback.hidden = true;
            return retry();
        }, { once: true });
        feedback.append(button);
    }
    feedback.hidden = false;
    window.clearTimeout(state.shareFeedbackTimeout);
    if (!retry) state.shareFeedbackTimeout = window.setTimeout(() => {
        feedback.hidden = true;
    }, 3200);
}
