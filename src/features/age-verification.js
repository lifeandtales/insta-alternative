import { state } from '../core/state.js';
import { getSupabaseClient } from '../storage/supabase.js';

const statusLabels = new Map([
    ['awaiting_proof', 'Guest Mode · Awaiting age proof.'],
    ['pending', 'Guest Mode · Your proof is pending review.'],
    ['rejected', 'Guest Mode · Verification denied. You can submit another image to try again.'],
    ['approved', 'Your account is verified.'],
    ['legacy', 'This account has no verification record.'],
]);
const verifiedRanges = new Map([
    ['under_13', 'Under 13'],
    ['13_17', 'Ages 13–17'],
    ['adult', '18 or older'],
]);
const pngSignature = [137, 80, 78, 71, 13, 10, 26, 10];
let statusRequest = 0;

export function verifiedAccountBadge(verified) {
    return verified ? '<span class="account-verified-badge" role="img" aria-label="Verified account" title="Verified account">✓</span>' : '';
}

export function ageDecisionMessage(outcome) {
    return outcome === 'approved'
        ? 'Your account verification was approved.'
        : 'Your account verification was denied. You can try again.';
}

async function ownerRequest(client, owner, method, parameters, isActive = () => true) {
    const { data, error } = await client.auth.getSession();
    const session = data?.session;
    if (error || !owner || session?.user?.id !== owner || !session.access_token) {
        throw new Error('Sign in again to continue with verification.');
    }
    if (!isActive()) return {};
    // Pin this request to the selected account even if another tab signs in.
    return client.rpc(method, parameters).setHeader('Authorization', 'Bearer ' + session.access_token);
}

export async function readAgeVerification(client, owner) {
    const { data, error } = await ownerRequest(client, owner, 'my_age_verification');
    if (error || !statusLabels.has(data?.status) || (data.status === 'approved' && !verifiedRanges.has(data.range))) {
        throw new Error('Could not check verification status. Try again.');
    }
    return data;
}

export async function ageProofMime(file) {
    if (!file || file.size < 16) throw new Error('Choose a JPG or PNG image.');
    const header = new Uint8Array(await file.slice(0, 8).arrayBuffer());
    const png = pngSignature.every((byte, index) => header[index] === byte);
    const jpeg = header[0] === 255 && header[1] === 216 && header[2] === 255;
    const mime = png ? 'image/png' : jpeg ? 'image/jpeg' : null;
    if (!mime || (file.type && file.type !== mime && file.type !== 'application/octet-stream')) {
        throw new Error('Choose a valid JPG or PNG image.');
    }
    return mime;
}

function readImageBase64(file) {
    return new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(reader.result.slice(reader.result.indexOf(',') + 1));
        reader.onerror = () => reject(new Error('Could not read this image. Choose it again.'));
        reader.readAsDataURL(file);
    });
}

export async function submitAgeProof(client, owner, file, isActive = () => true) {
    const mime = await ageProofMime(file);
    const encoded_image = await readImageBase64(file);
    if (!isActive()) return;
    const { error } = await ownerRequest(client, owner, 'submit_age_proof', { encoded_image, mime }, isActive);
    if (error?.code === '55000') throw new Error('A proof is already pending. Refresh your verification status.');
    if (error?.code === '42501' || error?.code === 'PGRST301') {
        throw new Error('Verification submission is unavailable. Sign in and check your status.');
    }
    if (error) throw new Error('Could not submit the image. Choose it again and retry.');
}

export function renderAccountAccessNotice() {
    const notice = document.getElementById('account-access-notice');
    const guest = state.ageVerification?.guest_mode === true;
    notice.hidden = !state.deletionRequestedAt && !guest && state.verificationStatus === 'approved';
    notice.innerHTML = state.deletionRequestedAt
        ? 'Deletion request pending. <button type="button" data-settings-page="deletion">Review request</button>'
        : guest
            ? 'Guest Mode · <button type="button" data-settings-page="verification">Verify your account</button>'
            : 'Verification pending · browsing only. <button type="button" data-settings-page="verification">Check status</button>';
}

export function applyAgeVerification(verification) {
    if (!verification) return;
    if (state.ageVerification?.status === 'approved' && verification.status !== 'approved') return;
    const previous = state.ageVerification;
    state.ageVerification = verification;
    if (verification.status === 'approved') {
        state.viewerAgeBand = verification.range === 'adult' ? 'adult' : 'minor';
        state.viewerReportsUnder13 = verification.range === 'under_13';
        const community = document.querySelector('.explore-community-button');
        if (community) community.hidden = state.currentView !== 'explore' || !state.signedInAccountId || state.viewerReportsUnder13;
        if (previous && (previous.status !== verification.status || previous.range !== verification.range)) {
            document.dispatchEvent?.(new Event('verified-age-band-change'));
        }
    }
    renderAccountAccessNotice();
}

export async function refreshAgeVerification() {
    const owner = state.signedInAccountId;
    if (!owner) return;
    const request = ++statusRequest;
    const result = await readAgeVerification(await getSupabaseClient(), owner);
    if (request === statusRequest && owner === state.signedInAccountId) applyAgeVerification(result);
}

export function mountAgeVerification(root, owner, { onStatus = () => {}, initialStatus = null } = {}) {
    root.innerHTML = `
        <p data-age-status role="status"></p>
        <p data-age-range hidden></p>
        <form data-age-proof-form hidden>
          <label>Proof image <input type="file" accept="image/jpeg,image/png,.jpg,.jpeg,.png" aria-describedby="${root.id}-help" required></label>
          <p id="${root.id}-help">Choose a JPG or PNG. Cover details the reviewer does not need.</p>
          <button type="submit">Submit for review</button>
        </form>
        <p data-age-feedback role="alert"></p>
        <button type="button" data-age-refresh hidden>Try again</button>
        <h3>Verification notices</h3>
        <p data-age-notice-status role="status"></p>
        <ul data-age-notices></ul>`;
    const status = root.querySelector('[data-age-status]');
    const verifiedRange = root.querySelector('[data-age-range]');
    const form = root.querySelector('[data-age-proof-form]');
    const fileInput = form.querySelector('input');
    const submitButton = form.querySelector('[type="submit"]');
    const refreshButton = root.querySelector('[data-age-refresh]');
    const feedback = root.querySelector('[data-age-feedback]');
    const noticeStatus = root.querySelector('[data-age-notice-status]');
    const notices = root.querySelector('[data-age-notices]');
    const isActive = () => status.isConnected && !root.closest('[hidden]');

    function display(result) {
        status.textContent = statusLabels.get(result?.status) || 'Checking verification status…';
        const band = result?.status === 'approved' ? verifiedRanges.get(result.range) : null;
        verifiedRange.hidden = !band;
        verifiedRange.textContent = band ? 'Verified age band: ' + band : '';
        form.hidden = !['awaiting_proof', 'rejected'].includes(result?.status);
        submitButton.textContent = result?.status === 'rejected' ? 'Upload document again' : 'Submit for review';
    }

    async function loadStatus(client) {
        try {
            const result = await readAgeVerification(client, owner);
            if (!isActive()) return;
            refreshButton.hidden = true;
            display(result);
            onStatus(result);
        } catch {
            if (isActive()) { status.textContent = 'Could not check verification status.'; refreshButton.hidden = false; }
        }
    }

    async function loadNotices(client) {
        try {
            const { data, error } = await ownerRequest(client, owner, 'my_age_verification_notices');
            if (error) throw error;
            if (!isActive()) return;
            noticeStatus.textContent = data.length ? '' : 'No verification notices yet.';
            notices.replaceChildren(...data.map(notice => {
                const item = document.createElement('li');
                const message = document.createElement('strong');
                message.textContent = notice.message || ageDecisionMessage(notice.outcome);
                item.append(message);
                if (notice.note) {
                    const note = document.createElement('p');
                    note.textContent = notice.note;
                    item.append(note);
                }
                return item;
            }));
        } catch {
            if (isActive()) {
                notices.replaceChildren();
                noticeStatus.textContent = 'Could not load verification notices.';
            }
        }
    }

    async function run(work) {
        if (refreshButton.disabled) return;
        refreshButton.disabled = submitButton.disabled = fileInput.disabled = true;
        feedback.textContent = '';
        try {
            await work(await getSupabaseClient());
        } catch (error) {
            if (isActive()) feedback.textContent = error.message || 'Could not continue with verification.';
        } finally {
            refreshButton.disabled = submitButton.disabled = fileInput.disabled = false;
        }
    }

    const reload = client => Promise.all([loadStatus(client), loadNotices(client)]);
    refreshButton.addEventListener('click', () => { void run(reload); });
    form.addEventListener('submit', event => {
        event.preventDefault();
        const file = fileInput.files[0];
        fileInput.value = '';
        void run(async client => {
            await submitAgeProof(client, owner, file, isActive);
            if (!isActive()) return;
            fileInput.value = '';
            display({ status: 'pending' });
            await reload(client);
        });
    });
    display(initialStatus);
    void run(reload);
    const poll = () => window.setTimeout(() => {
        if (!isActive()) return;
        if (!document.hidden) void run(reload);
        if (form.hidden && !verifiedRange.hidden) return;
        poll();
    }, 30000);
    poll();
}
