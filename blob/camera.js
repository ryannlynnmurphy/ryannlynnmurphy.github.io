// The camera, on its own. Nothing here knows about the liquid.
//
// Quality rules:
//  - ask for the highest resolution the device offers, then try for its top
//    frame rate without giving that resolution back;
//  - upload to the GPU only when the camera has produced a *new* frame;
//  - keep the texture at the camera's native size, with mipmaps and
//    anisotropic filtering so it can be shown smaller without aliasing;
//  - no gain, no blur, no colour changes: what the sensor saw is what's drawn.

export async function openCamera(cfg = { cam: [3840, 2160, 30], raise: true }) {
  const [cw, ch, cf] = cfg.cam;
  const stream = await navigator.mediaDevices.getUserMedia({
    video: { width: { ideal: cw }, height: { ideal: ch }, frameRate: { ideal: cf, max: cfg.raise ? 60 : 30 }, facingMode: 'user' },
    audio: false,
  });
  const track = stream.getVideoTracks()[0];
  let st = track.getSettings();
  const caps = track.getCapabilities ? track.getCapabilities() : {};
  const maxFps = caps.frameRate && caps.frameRate.max;
  if (cfg.raise && maxFps && st.frameRate && maxFps > st.frameRate + 1) {
    const keep = { w: st.width, h: st.height, f: st.frameRate };
    try {
      await track.applyConstraints({ width: { ideal: keep.w }, height: { ideal: keep.h }, frameRate: { ideal: maxFps } });
      st = track.getSettings();
      if (st.width < keep.w || st.height < keep.h) {            // frame rate cost us pixels: give the rate back
        await track.applyConstraints({ width: { ideal: keep.w }, height: { ideal: keep.h }, frameRate: { ideal: keep.f } });
        st = track.getSettings();
      }
    } catch { /* keep whatever we have */ }
  }
  return { stream, track, video: await startVideo(stream) };
}

function startVideo(stream) {
  const video = document.createElement('video');
  video.muted = true; video.playsInline = true; video.disablePictureInPicture = true;
  video.srcObject = stream;
  return new Promise((resolve) => {
    video.addEventListener('playing', () => resolve(video), { once: true });
    video.play().catch(() => {});
  });
}

// A stand-in for a webcam, for testing the identical pipeline (?testcam):
// a 1920x1080 canvas full of fine detail, streamed as real video frames.
export async function openTestCamera() {
  const base = document.createElement('canvas'); base.width = 1920; base.height = 1080;
  const b = base.getContext('2d');
  const grad = b.createLinearGradient(0, 0, 1920, 1080);
  grad.addColorStop(0, '#caa58c'); grad.addColorStop(.5, '#e2bfa4'); grad.addColorStop(1, '#a9856f');
  b.fillStyle = grad; b.fillRect(0, 0, 1920, 1080);
  for (let i = 0; i < 9000; i++) {                               // skin-like grain (drawn once)
    b.fillStyle = `rgba(${(Math.random() * 90) | 0},${(Math.random() * 60) | 0},${(Math.random() * 50) | 0},.05)`;
    b.fillRect(Math.random() * 1920, Math.random() * 1080, 2, 2);
  }
  b.strokeStyle = 'rgba(20,20,30,.9)'; b.lineWidth = 1;
  for (let x = 0; x < 1920; x += 40) { b.beginPath(); b.moveTo(x + .5, 0); b.lineTo(x + .5, 1080); b.stroke(); }  // 1px grid = sharpness probe
  for (let y = 0; y < 1080; y += 40) { b.beginPath(); b.moveTo(0, y + .5); b.lineTo(1920, y + .5); b.stroke(); }
  b.fillStyle = '#111'; b.font = '500 15px "DM Sans", Arial';
  for (let y = 60; y < 1080; y += 120) b.fillText('The quick brown fox jumps over the lazy dog 0123456789', 60, y);
  b.fillStyle = '#222'; b.font = '700 120px "Cormorant Garamond", Georgia'; b.fillText('Sharp', 180, 560);

  const c = document.createElement('canvas'); c.width = 1920; c.height = 1080;
  const g = c.getContext('2d', { alpha: false });
  const draw = (t) => {                                          // per frame: only a moving disc
    g.drawImage(base, 0, 0);
    g.fillStyle = '#e36397'; g.beginPath(); g.arc(960 + Math.sin(t / 1600) * 420, 540 + Math.cos(t / 1100) * 220, 90, 0, 7); g.fill();
  };
  draw(0);
  const loop = (t) => { draw(t); requestAnimationFrame(loop); };
  requestAnimationFrame(loop);
  const stream = c.captureStream(60);
  return { stream, track: stream.getVideoTracks()[0], video: await startVideo(stream) };
}

export class CameraTexture {
  constructor(gl, unit) {
    this.gl = gl; this.unit = unit;
    this.tex = null; this.w = 0; this.h = 0;
    this.video = null; this.fresh = false; this.frames = 0; this.fps = 0; this._t0 = performance.now(); this._n = 0;
    this.aniso = gl.getExtension('EXT_texture_filter_anisotropic');
  }
  mips = true;
  attach(video) {
    this.video = video;
    if (video.requestVideoFrameCallback) {
      const loop = () => { this.fresh = true; this._n++; video.requestVideoFrameCallback(loop); };
      video.requestVideoFrameCallback(loop);
    } else this._poll = true;
  }
  get ready() { return !!(this.tex && this.video && this.w); }
  _alloc(w, h) {
    const gl = this.gl;
    if (this.tex) gl.deleteTexture(this.tex);
    this.tex = gl.createTexture();
    gl.activeTexture(gl.TEXTURE0 + this.unit);
    gl.bindTexture(gl.TEXTURE_2D, this.tex);
    const levels = this.mips ? Math.floor(Math.log2(Math.max(w, h))) + 1 : 1;   // weak/phone tiers: no mip chain, nothing to rebuild each frame
    gl.texStorage2D(gl.TEXTURE_2D, levels, gl.RGBA8, w, h);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, this.mips ? gl.LINEAR_MIPMAP_LINEAR : gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    if (this.aniso) gl.texParameterf(gl.TEXTURE_2D, this.aniso.TEXTURE_MAX_ANISOTROPY_EXT, Math.min(8, gl.getParameter(this.aniso.MAX_TEXTURE_MAX_ANISOTROPY_EXT)));
    this.w = w; this.h = h;
  }
  update() {
    const v = this.video, gl = this.gl;
    if (!v || v.readyState < 2 || !v.videoWidth) return false;
    if (v.videoWidth !== this.w || v.videoHeight !== this.h) { this._alloc(v.videoWidth, v.videoHeight); this.fresh = true; }
    const now = performance.now();
    if (now - this._t0 > 1000) { this.fps = (this._n * 1000) / (now - this._t0); this._n = 0; this._t0 = now; }
    if (!this.fresh && !this._poll) return false;
    this.fresh = false;
    gl.activeTexture(gl.TEXTURE0 + this.unit);
    gl.bindTexture(gl.TEXTURE_2D, this.tex);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);   // no flip: a flipped video upload can force a slow copy path on phones (the shader flips instead)
    gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, this.w, this.h, gl.RGBA, gl.UNSIGNED_BYTE, v);
    if (this.mips) gl.generateMipmap(gl.TEXTURE_2D);
    this.frames++;
    return true;
  }
}
