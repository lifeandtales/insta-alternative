// Processes camera frames only. It never captures the screen or app UI.
export class LiveCameraFilter {
    name = 'live-camera-color';
    filter = 'none';
    async init({ track }) {
        this.video = document.createElement('video');
        this.video.muted = true; this.video.playsInline = true;
        this.video.srcObject = new MediaStream([track]);
        await this.video.play();
        this.canvas = document.createElement('canvas');
        const settings = track.getSettings();
        this.canvas.width = this.video.videoWidth || settings.width || 640;
        this.canvas.height = this.video.videoHeight || settings.height || 480;
        this.context = this.canvas.getContext('2d');
        if (!this.context || !('filter' in this.context) || !this.canvas.captureStream) {
            await this.destroy(); throw new Error('Camera filters are unavailable on this device.');
        }
        this.processedTrack = this.canvas.captureStream(24).getVideoTracks()[0];
        const render = () => {
            this.context.filter = this.filter;
            this.context.drawImage(this.video, 0, 0, this.canvas.width, this.canvas.height);
        };
        render(); this.timer = setInterval(render, 1000 / 24);
    }
    async restart(options) { await this.destroy(); await this.init(options); }
    async destroy() {
        clearInterval(this.timer); this.timer = null;
        this.processedTrack?.stop(); this.processedTrack = undefined;
        if (this.video) { this.video.pause(); this.video.srcObject = null; }
    }
}
