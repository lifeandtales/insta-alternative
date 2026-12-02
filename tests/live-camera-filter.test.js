import test from 'node:test';
import assert from 'node:assert/strict';
import { LiveCameraFilter } from '../src/features/live-camera-filter.js';

test('camera filter draws only its input camera and cleans up its output on restart/exit', async () => {
    const saved = { document: globalThis.document, MediaStream: globalThis.MediaStream };
    let outputStops = 0, inputStops = 0, draws = 0;
    const input = { getSettings: () => ({ width: 1280, height: 720 }), stop: () => inputStops++ };
    const context = { filter: 'none', drawImage: () => draws++ };
    const videos = [];
    globalThis.MediaStream = class { constructor(tracks) { this.tracks = tracks; } };
    globalThis.document = { createElement(kind) {
        if (kind === 'canvas') return { getContext: () => context, captureStream: () => ({ getVideoTracks: () => [{ stop: () => outputStops++ }] }) };
        const video = { videoWidth: 1280, videoHeight: 720, play: async () => {}, pause() {} }; videos.push(video); return video;
    } };
    const processor = new LiveCameraFilter();
    try {
        processor.filter = 'grayscale(1)'; await processor.init({ track: input });
        assert.equal(context.filter, 'grayscale(1)');
        assert.equal(draws, 1); assert.equal(videos[0].srcObject.tracks[0], input);
        await processor.restart({ track: input }); assert.equal(outputStops, 1);
        await processor.destroy(); assert.equal(outputStops, 2);
        assert.equal(inputStops, 0); assert.equal(processor.timer, null);
        assert.equal(videos[1].srcObject, null);
    } finally { await processor.destroy(); Object.assign(globalThis, saved); }
});
