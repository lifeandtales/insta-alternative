import assert from 'node:assert/strict';
import test from 'node:test';
import { loadApp } from './helpers/app-harness.js';

test('Community downloads use the Android download bridge without fetching the file into JavaScript', async () => {
    const app = await loadApp();
    app.context.crypto = { randomUUID: () => 'test-download' };
    app.context.fetch = () => assert.fail('Native download must not fetch the file through JavaScript');
    let sent;
    const native = { postMessage(raw) { sent = JSON.parse(raw); native.onmessage({data: JSON.stringify({id:sent.id,ok:true})}); } };
    app.context.window.InstaCommunityDownloads = native;
    const { downloadCommunityAttachment } = app.exportsOf('src/storage/community-download.js');
    await downloadCommunityAttachment('https://test.invalid/private-photo','community-photo.png','image/png');
    assert.equal(sent.action,'download');assert.equal(sent.name,'community-photo.png');assert.equal(sent.mime,'image/png');
});

test('A refused Android Community download reports failure instead of pretending it saved', async () => {
    const app = await loadApp();
    app.context.crypto = { randomUUID: () => 'refused-download' };
    const native = { postMessage(raw) { const sent=JSON.parse(raw);native.onmessage({data:JSON.stringify({id:sent.id,ok:false})}); } };
    app.context.window.InstaCommunityDownloads = native;
    const { downloadCommunityAttachment } = app.exportsOf('src/storage/community-download.js');
    await assert.rejects(()=>downloadCommunityAttachment('https://unavailable.invalid/file','file.png','image/png'), /Could not start/);
});
