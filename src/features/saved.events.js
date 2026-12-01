import { cloudSavedKey, forgetCollectionMembership, getNamedCollections, isMediaSaved, loadCloudSavedCollection, loadCloudSavedKeys, loadNamedCollections, saveToNamedCollection, savedEntityKey, setCloudSaved } from '../storage/cloud-saved-items.js';
import { showShareFeedback } from '../components/feedback.js';
import { state } from '../core/state.js';
import { findEntity } from '../data/entities.js';
import { currentUser } from '../data/sample-data.js';
import { getSavedCollection, renderProfile, renderSavedTile } from './profile.js';
import { getSavedItemKey, persistSavedItems } from '../storage/browser-storage.js';
import { mayInteract, canViewMedia } from '../core/social.js';
import { escapeHtml } from '../core/utils.js';
import { closeHomePanel, showHomePanel } from './home-controls.js';

const saveSelector = '[data-action="toggle-save"]';
let press;
let suppressHeldClick = false;

function collectionDraftName(collections) {
    const names = new Set(collections.map(item => item.name.toLowerCase()));
    let number = 1;
    while (names.has('collection ' + number)) number++;
    return 'Collection ' + number;
}

async function openCollectionPicker(button) {
    const type = button?.dataset.entityType;
    const entity = button && findEntity(type, Number(button.dataset.entityId));
    if (!mayInteract() || (button && (!entity || !canViewMedia(entity)))) return;
    const owner = state.signedInAccountId;
    showHomePanel(entity ? 'Save to collection' : 'Create collection', '<div class="saved-collection-picker"><p role="status">Loading collections…</p></div>');
    const picker = document.querySelector('.saved-collection-picker');
    const active = () => owner === state.signedInAccountId && picker.isConnected && !picker.closest('[hidden]');
    try { await loadNamedCollections(); }
    catch (error) {
        if (active()) picker.textContent = ['42P01', 'PGRST205'].includes(error.code)
            ? 'Named collections are unavailable until the server update is installed.'
            : 'Could not load collections. Reopen this panel to try again.';
        return;
    }
    if (!active()) return;
    const collections = getNamedCollections();
    const newId = crypto.randomUUID();
    const options = entity ? collections.map(item => `<button type="button" data-save-into="${escapeHtml(item.id)}">${escapeHtml(item.name)}</button>`).join('') : '';
    picker.innerHTML = `${options ? '<div class="saved-collection-choices">' + options + '</div>' : ''}
        <form class="saved-collection-form">
            <label>Collection name<input name="collectionName" maxlength="60" required value="${escapeHtml(collectionDraftName(collections))}"></label>
            <p role="status" data-collection-status></p>
            <div class="panel-actions"><button type="button" data-collection-cancel>Cancel</button>
            <button class="primary-btn" type="submit">Create${entity ? ' and save' : ''}</button></div>
        </form>`;
    let saving = false;
    async function submit(id, name) {
        if (saving || !active() || !mayInteract() || (entity && !canViewMedia(entity))) return;
        saving = true;
        const controls = [...picker.querySelectorAll('input, button')];
        controls.forEach(control => { control.disabled = true; });
        const message = picker.querySelector('[data-collection-status]');
        message.textContent = 'Saving…';
        try {
            if (!await saveToNamedCollection({ id, name, type, entity })) return;
            renderSavedChange();
            if (active()) closeHomePanel();
            showShareFeedback(entity ? 'Saved to collection.' : 'Collection created.');
        } catch (error) {
            message.textContent = error.code === '23505' ? 'You already have a collection with that name.' : 'Could not save this collection. Try again.';
        } finally {
            saving = false;
            controls.forEach(control => { control.disabled = false; });
        }
    }
    picker.addEventListener('click', event => {
        const choice = event.target.closest('[data-save-into]');
        if (choice) void submit(choice.dataset.saveInto);
        if (event.target.closest('[data-collection-cancel]')) closeHomePanel();
    });
    picker.querySelector('form').addEventListener('submit', event => {
        event.preventDefault();
        const input = event.target.elements.collectionName;
        if (input.value.trim()) void submit(newId, input.value.trim());
        else input.focus();
    });
}

function openSavedCollection(id) {
    const collection = getNamedCollections().find(item => item.id === id);
    if (!collection || state.profileHandle !== currentUser.handle) return;
    const keys = new Set(collection.keys);
    const media = getSavedCollection().filter(({ type, entity }) => keys.has(savedEntityKey(type, entity)));
    showHomePanel(collection.name, `<div class="media-grid profile-media-grid saved-collection-media">
        ${media.map(({ type, entity }) => renderSavedTile(type, entity)).join('') || '<p class="empty-profile-posts">No saved items in this collection yet.</p>'}</div>`);
}

export function registerSaveGestures() {
    function cancelPress() {
        if (!press) return;
        clearTimeout(press.timer);
        press = null;
    }
    document.addEventListener('pointerdown', event => {
        if (!event.isPrimary) return;
        cancelPress();
        suppressHeldClick = false;
        const button = event.target.closest?.(saveSelector);
        if (!button || button.disabled || event.button !== 0 || !mayInteract()) return;
        press = { id: event.pointerId, x: event.clientX, y: event.clientY, timer: setTimeout(() => {
            if (!button.isConnected || !button.getClientRects().length) return;
            suppressHeldClick = true;
            void openCollectionPicker(button);
        }, 700) };
    }, { passive: true });
    document.addEventListener('pointermove', event => {
        if (press?.id === event.pointerId && Math.hypot(event.clientX - press.x, event.clientY - press.y) > 10) cancelPress();
    }, { passive: true });
    for (const type of ['pointerup', 'pointercancel']) {
        document.addEventListener(type, event => { if (press?.id === event.pointerId) cancelPress(); }, { passive: true });
    }
    document.addEventListener('click', event => {
        if (!suppressHeldClick || event.detail === 0) return;
        suppressHeldClick = false;
        event.preventDefault();
        event.stopImmediatePropagation();
    }, { capture: true });
    document.addEventListener('keydown', event => {
        const button = event.target.closest?.(saveSelector);
        if (!button || (event.key !== 'ContextMenu' && !(event.shiftKey && event.key === 'F10'))) return;
        event.preventDefault();
        void openCollectionPicker(button);
    });
}

export function syncVisibleSaveButtons() {
    document.querySelectorAll('[data-action="toggle-save"]').forEach(button => {
        const type = button.dataset.entityType;
        const entity = findEntity(type, Number(button.dataset.entityId));
        if (!entity) return;
        const saved = isMediaSaved(type, entity);
        button.classList.toggle('saved', saved);
        button.setAttribute('aria-pressed', String(saved));
        button.setAttribute('aria-label', `${saved ? 'Remove from' : 'Save to'} your collection`);
        button.title = saved ? 'Remove from saved' : 'Save';
    });
}

function renderSavedChange() {
    if (state.currentView === 'profile' && state.profileHandle === currentUser.handle && state.activeProfileSection === 'saved') renderProfile();
    syncVisibleSaveButtons();
}

export async function refreshSavedState() {
    const refreshes = [loadCloudSavedKeys()];
    if (state.currentView === 'profile' && state.profileHandle === currentUser.handle) refreshes.push(loadCloudSavedCollection(), loadNamedCollections().catch(() => {}));
    await Promise.all(refreshes);
    renderSavedChange();
}

const pending = new Set();

async function saveConnectedMedia(entity, desired, key, button) {
    if (pending.has(key)) return;
    pending.add(key);
    button.disabled = true;
    try {
        await setCloudSaved(entity, desired);
        renderSavedChange();
        showShareFeedback(desired ? 'Added to your private Saved collection.' : 'Removed from your Saved collection.');
    } catch {
        showShareFeedback('Could not update Saved. Try again.');
    } finally {
        pending.delete(key);
        button.disabled = false;
    }
}

export function handleSaveClick(event) {
    const create = event.target.closest('[data-create-saved-collection]');
    if (create) { void openCollectionPicker(); return true; }
    const collection = event.target.closest('[data-open-saved-collection]');
    if (collection) { openSavedCollection(collection.dataset.openSavedCollection); return true; }
    const button = event.target.closest(saveSelector);
    if (!button) return false;
    const type = button.dataset.entityType;
    const entity = findEntity(type, Number(button.dataset.entityId));
    if (!entity || !mayInteract() || !canViewMedia(entity)) return true;
    const desired = !isMediaSaved(type, entity);
    const cloudKey = cloudSavedKey(entity);
    if (state.signedInAccountId && cloudKey) {
        void saveConnectedMedia(entity, desired, cloudKey, button);
        return true;
    }
    const key = getSavedItemKey(type, entity.id);
    if (desired) state.savedItems.add(key);
    else {
        state.savedItems.delete(key);
        forgetCollectionMembership(key);
    }
    const persisted = persistSavedItems();
    renderSavedChange();
    const action = desired ? 'Added to your saved collection.' : 'Removed from your saved collection.';
    showShareFeedback(persisted ? action : `${action} It will last for this session only because browser storage is unavailable.`);
    return true;
}
