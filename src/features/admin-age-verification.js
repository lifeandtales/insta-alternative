const ageBands = new Map([
    ['under_13', 'Under 13'],
    ['13_17', 'Ages 13–17'],
    ['adult', '18 or older'],
]);
const validImageTypes = new Set(['image/jpeg', 'image/png']);
const dateFormat = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' });

function element(tag, text) {
    const node = document.createElement(tag);
    node.textContent = text;
    return node;
}

function createProofPreview(proof) {
    if (!validImageTypes.has(proof.mime) || typeof proof.image !== 'string' || !proof.image) return null;
    const bytes = typeof Uint8Array.fromBase64 === 'function'
        ? Uint8Array.fromBase64(proof.image)
        : Uint8Array.from(atob(proof.image), character => character.charCodeAt(0));
    return URL.createObjectURL(new Blob([bytes], { type: proof.mime }));
}

export function setupAdminAgeVerification(client, root) {
    const find = selector => root.querySelector(selector);
    const queue = find('#age-review-queue');
    const queueStatus = find('#age-review-status');
    const proofStatus = find('#age-proof-status');
    const submission = find('#age-review-submission');
    const applicant = find('#age-review-applicant');
    const reported = find('#age-review-reported');
    const proofImage = find('#age-review-proof');
    const form = find('#age-review-form');
    const { decision, ageRange, note } = form.elements;
    const approve = form.querySelector('[value="approved"]');
    const deny = form.querySelector('[value="rejected"]');
    const save = form.querySelector('[type="submit"]');
    const rangeLabel = find('#age-review-range-label');
    const retryHelp = find('#age-review-retry-help');
    const formStatus = find('#age-review-form-status');
    let queueVersion = 0;
    let proofRequest;
    let selected;
    let previewUrl;

    function updateDecisionFields() {
        rangeLabel.hidden = decision.value !== 'approved';
        ageRange.disabled = rangeLabel.hidden || Boolean(selected?.saving);
        ageRange.required = !rangeLabel.hidden;
        retryHelp.hidden = decision.value !== 'rejected';
    }

    function clearReview() {
        proofRequest?.abort();
        proofRequest = undefined;
        selected = undefined;
        for (const button of queue.querySelectorAll('button')) button.setAttribute('aria-pressed', 'false');
        proofImage.onload = proofImage.onerror = null;
        proofImage.removeAttribute('src');
        proofImage.hidden = true;
        if (previewUrl) URL.revokeObjectURL(previewUrl);
        previewUrl = undefined;
        submission.hidden = true;
        applicant.textContent = reported.textContent = formStatus.textContent = '';
        form.reset();
        approve.disabled = true;
        deny.disabled = note.disabled = save.disabled = false;
        updateDecisionFields();
        proofStatus.textContent = 'Select a submission to view its proof.';
    }

    function reset() {
        queueVersion++;
        clearReview();
        queue.replaceChildren();
        queueStatus.textContent = '';
    }

    async function openProof(row, button) {
        clearReview();
        button.setAttribute('aria-pressed', 'true');
        proofStatus.textContent = 'Loading private proof…';
        const request = new AbortController();
        proofRequest = request;
        try {
            const { data, error } = await client.rpc('admin_age_review_proof', { target: row.account_id }).abortSignal(request.signal);
            if (request.signal.aborted) return;
            if (error) throw error;
            if (!data?.submitted_at) {
                await load('This submission is no longer pending.');
                return;
            }
            selected = { accountId: row.account_id, submittedAt: data.submitted_at, imageReady: false, saving: false };
            const opened = selected;
            applicant.textContent = row.username ? '@' + row.username : 'Applicant';
            reported.textContent = 'Self-reported age band: ' + (ageBands.get(row.reported_range) || 'Unknown');
            submission.hidden = false;
            applicant.focus();
            const showUnreadable = () => {
                proofImage.hidden = true;
                proofStatus.textContent = 'This image could not be displayed. You can deny the submission and ask the applicant to try again.';
            };
            try {
                previewUrl = createProofPreview(data);
            } catch {
                showUnreadable();
                return;
            }
            if (!previewUrl) {
                showUnreadable();
                return;
            }
            proofImage.onload = () => {
                if (selected !== opened) return;
                opened.imageReady = true;
                approve.disabled = opened.saving;
                proofImage.hidden = false;
                proofStatus.textContent = '';
            };
            proofImage.onerror = () => {
                if (selected === opened) showUnreadable();
            };
            proofImage.src = previewUrl;
        } catch (error) {
            if (request.signal.aborted) return;
            proofStatus.textContent = error.code === '42501'
                ? 'Admin access is required to view this proof.'
                : 'Could not open the proof. Select the submission to try again.';
        } finally {
            if (proofRequest === request) proofRequest = undefined;
        }
    }

    async function load(message = '') {
        reset();
        const version = queueVersion;
        queueStatus.textContent = message || 'Loading pending submissions…';
        try {
            const { data, error } = await client.rpc('admin_age_review_queue');
            if (version !== queueVersion) return;
            if (error) throw error;
            for (const row of data) {
                const button = element('button', row.username ? 'Review @' + row.username : 'Review applicant');
                button.type = 'button';
                button.setAttribute('aria-pressed', 'false');
                button.addEventListener('click', () => void openProof(row, button));
                const time = element('time', dateFormat.format(new Date(row.submitted_at)));
                time.dateTime = row.submitted_at;
                const item = element('li', '');
                item.append(button, time);
                queue.append(item);
            }
            queueStatus.textContent = [message, data.length ? '' : 'No submissions awaiting review.'].filter(Boolean).join(' ');
        } catch (error) {
            if (version !== queueVersion) return;
            const failure = error.code === '42501' ? 'Admin access is required to view submissions.' : 'Could not load pending submissions. Use Refresh to try again.';
            queueStatus.textContent = [message, failure].filter(Boolean).join(' ');
        } finally {
            if (message && version === queueVersion) queueStatus.focus();
        }
    }

    form.addEventListener('change', updateDecisionFields);
    form.addEventListener('submit', async event => {
        event.preventDefault();
        const review = selected;
        const outcome = decision.value;
        if (!review || review.saving || !['approved', 'rejected'].includes(outcome)) return;
        const range = outcome === 'approved' ? ageRange.value : null;
        if (outcome === 'approved' && (!review.imageReady || !ageBands.has(range))) return;
        review.saving = true;
        const message = note.value.trim() || null;
        approve.disabled = deny.disabled = save.disabled = note.disabled = true;
        updateDecisionFields();
        formStatus.textContent = 'Saving decision…';
        try {
            const { error } = await client.rpc('admin_decide_age_verification', {
                target: review.accountId, submission_time: review.submittedAt,
                decision: outcome, age_range: range, review_note: message,
            });
            if (selected !== review) return;
            if (error) throw error;
            await load(outcome === 'approved' ? 'Account approved.' : 'Verification denied.');
        } catch (error) {
            if (selected !== review) return;
            if (error.code === '55000') {
                await load('This submission is no longer pending. The queue has been refreshed.');
                return;
            }
            if (error.code === '42501') {
                clearReview();
                queueStatus.textContent = 'Admin access is required to save a decision.';
                return;
            }
            formStatus.textContent = 'Could not save the decision. Try again.';
            review.saving = false;
            approve.disabled = !review.imageReady;
            deny.disabled = save.disabled = note.disabled = false;
            updateDecisionFields();
        }
    });

    return { load, reset, clearReview };
}
