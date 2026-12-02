import test from 'node:test';
import assert from 'node:assert/strict';
import { loadApp } from './helpers/app-harness.js';

test('viewing UI suppresses native copy menus while editors retain native editing', async () => {
    const app = await loadApp();
    const handler = app.listeners.find(item => item.type === 'contextmenu' && item.callback.toString().includes('editor.readOnly')).callback;
    for (const item of [
        { name: 'Home label', editor: null, editable: false, blocked: true },
        { name: 'message viewing text', editor: null, editable: false, blocked: true },
        { name: 'message composer', editor: { readOnly: false, disabled: false }, blocked: false },
        { name: 'search field', editor: { readOnly: false, disabled: false }, blocked: false },
        { name: 'readonly field', editor: { readOnly: true, disabled: false }, blocked: true },
        { name: 'disabled field', editor: { readOnly: false, disabled: true }, blocked: true },
        { name: 'rich editor child', editor: null, editable: true, blocked: false },
    ]) {
        let blocked = false;
        handler({ target: { closest: () => item.editor, isContentEditable: item.editable }, preventDefault() { blocked = true; }, stopPropagation() { throw Error('Must preserve app press-and-hold actions'); } });
        assert.equal(blocked, item.blocked, item.name);
    }
});
