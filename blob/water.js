// Liquid glass over a live camera.
//
//   camera.js  : the camera, at native resolution, drawn as its own layer
//   fluid.js   : a particle liquid with surface tension and viscosity
//   this file  : turns particles into a smooth surface and shades it as glass
//
// Passes: (1) splat each particle as a soft kernel into a float field,
// (2) blur the field twice (a tight blur for the rim, a wide one for the
// thickness of the pool), (3) composite: the camera is drawn untouched
// everywhere the liquid is not, and seen *through* the glass (refracted by
// the surface normal) where it is. The glass reflects a separate studio.

import { Fluid } from './fluid.js';
import { paintStudio } from './studio.js';
import { openCamera, openTestCamera, CameraTexture } from './camera.js';

const root = document.documentElement;
const canvas = document.getElementById('water');
const params = new URLSearchParams(location.search);
const gl = canvas.getContext('webgl2', { antialias: false, alpha: false, depth: false, stencil: false, powerPreference: 'high-performance' });
if (!gl) { root.classList.add('no-gl'); throw new Error('WebGL2 unavailable'); }
root.classList.add('has-gl');
const reduceMotion = matchMedia('(prefers-reduced-motion: reduce)').matches;

// ------------------------------------------------------------ GL helpers
const floatTargets = !!(gl.getExtension('EXT_color_buffer_float') || gl.getExtension('EXT_color_buffer_half_float'));
const FIELD = floatTargets
  ? { internal: gl.RGBA16F, format: gl.RGBA, type: gl.HALF_FLOAT, gain: 1 }
  : { internal: gl.RGBA8, format: gl.RGBA, type: gl.UNSIGNED_BYTE, gain: 0.16 };   // 8-bit fallback: scale into range

// Weak machines (software rendering, old GPUs, little memory, few cores, no
// float targets) get a lighter tier: smaller field, fewer particles, 1x pixels,
// a 720p camera. ?tier=low or ?tier=high forces one. Everyone else can still
// fall back live (see the end of frame()).
const dbgInfo = gl.getExtension('WEBGL_debug_renderer_info');
const rendererName = dbgInfo ? String(gl.getParameter(dbgInfo.UNMASKED_RENDERER_WEBGL)) : '';
const softGpu = /swiftshader|llvmpipe|software|basic render|mali-4|mali-t[0-7]|powervr sgx|adreno \(tm\) [2-4]\d\d/i.test(rendererName);
const forced = params.get('tier');
const coarse = matchMedia('(pointer: coarse)').matches || Math.min(innerWidth, innerHeight) < 600;
const weak = softGpu || !floatTargets || (navigator.deviceMemory && navigator.deviceMemory <= 4) || (navigator.hardwareConcurrency && navigator.hardwareConcurrency <= 2);
const strongGpu = !softGpu && floatTargets && gl.getParameter(gl.MAX_TEXTURE_SIZE) >= 16384
  && /rtx|geforce|radeon rx|radeon pro|quadro|arc a\d|apple m\d/i.test(rendererName) && (navigator.deviceMemory || 8) >= 8;
// low = weak machine · mobile = phone/tablet · standard = default · ultra = strong GPU
let tier = ['low', 'mobile', 'standard', 'ultra'].includes(forced) ? forced : weak ? 'low' : coarse ? 'mobile' : strongGpu ? 'ultra' : 'standard';
const CFG = {
  low:      { field: 0.4, dpr: 1,    nMin: 450,  nMax: 700,  nDiv: 1800, cam: [1280, 720, 24], raise: false, mips: false, fps: 30, wide: 2, steps: 2 },
  mobile:   { field: 0.4, dpr: 1,    nMin: 350,  nMax: 600,  nDiv: 2200, cam: [1280, 720, 30], raise: false, mips: false, fps: 60, wide: 2, steps: 2 },   // phones: small field, few particles, 720p, no per-frame mip rebuild
  standard: { field: 0.6, dpr: 2,    nMin: 1000, nMax: 1600, nDiv: 720,  cam: [3840, 2160, 30], raise: true,  mips: true,  fps: 60, wide: 3, steps: 3 },
  ultra:    { field: 1.0, dpr: 3,    nMin: 1600, nMax: 2600, nDiv: 480,  cam: [3840, 2160, 30], raise: true,  mips: true,  fps: 60, wide: 3, steps: 3 },
};
let cfg = CFG[tier];
const LOW = tier === 'low';

function shader(type, src) {
  const s = gl.createShader(type); gl.shaderSource(s, src); gl.compileShader(s);
  if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s) + '\n' + src.split('\n').map((l, i) => `${i + 1}: ${l}`).join('\n'));
  return s;
}
function program(vs, fs, names) {
  const p = gl.createProgram();
  gl.attachShader(p, shader(gl.VERTEX_SHADER, vs)); gl.attachShader(p, shader(gl.FRAGMENT_SHADER, fs));
  gl.linkProgram(p);
  if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(p));
  const u = {}; names.forEach((n) => { u[n] = gl.getUniformLocation(p, n); });
  return { p, u };
}

const VS_TRI = `#version 300 es
out vec2 vUv;
void main(){ vec2 p = vec2((gl_VertexID << 1) & 2, gl_VertexID & 2); vUv = p; gl_Position = vec4(p * 2. - 1., 0., 1.); }`;

const splat = program(`#version 300 es
in vec2 aPos; uniform vec2 uCss; uniform float uPoint;
void main(){ gl_Position = vec4(aPos.x / uCss.x * 2. - 1., 1. - aPos.y / uCss.y * 2., 0., 1.); gl_PointSize = uPoint; }`,
`#version 300 es
precision highp float; uniform float uGain; out vec4 o;
void main(){ vec2 c = gl_PointCoord * 2. - 1.; float r2 = dot(c, c); float w = r2 < 1. ? (1. - r2) * (1. - r2) : 0.; o = vec4(w * uGain, 0., 0., 1.); }`,
['uCss', 'uPoint', 'uGain']);

const blur = program(VS_TRI, `#version 300 es
precision highp float; in vec2 vUv; out vec4 o; uniform sampler2D uTex; uniform vec2 uDir;
void main(){
  vec4 c = texture(uTex, vUv) * .227027;
  c += (texture(uTex, vUv + uDir) + texture(uTex, vUv - uDir)) * .1945946;
  c += (texture(uTex, vUv + uDir * 2.) + texture(uTex, vUv - uDir * 2.)) * .1216216;
  c += (texture(uTex, vUv + uDir * 3.) + texture(uTex, vUv - uDir * 3.)) * .054054;
  c += (texture(uTex, vUv + uDir * 4.) + texture(uTex, vUv - uDir * 4.)) * .016216;
  o = c;
}`, ['uTex', 'uDir']);

// One small pass at field resolution: the combined height of the liquid and its
// slope. The full-screen composite then needs a single lookup instead of ten.
const bodyP = program(VS_TRI, `#version 300 es
precision highp float;
in vec2 vUv; out vec4 o;
uniform sampler2D uB1, uB2; uniform vec2 uTx; uniform float uInv;
float body(vec2 uv){ return (.32 * texture(uB1, uv).r + .68 * texture(uB2, uv).r) * uInv; }
void main(){
  float c = body(vUv);
  float gx = body(vUv + vec2(uTx.x, 0.)) - body(vUv - vec2(uTx.x, 0.));
  float gy = body(vUv + vec2(0., uTx.y)) - body(vUv - vec2(0., uTx.y));
  o = vec4(c, gx * .5, gy * .5, 1.);          // slope per field texel
}`, ['uB1', 'uB2', 'uTx', 'uInv']);

const comp = program(VS_TRI, `#version 300 es
precision highp float;
in vec2 vUv; out vec4 o;
uniform vec2 uRes;
uniform sampler2D uBody, uCam, uStudio;
uniform float uCamOn, uIso, uBump, uRefr, uTexPx, uHD;
uniform vec2 uCamK, uStK;

vec2 camUV(vec2 uv){ vec2 c = (uv - .5) * uCamK + .5; c.x = 1. - c.x; c.y = 1. - c.y; return clamp(c, .0005, .9995); }   // selfie mirror, cover fit; y flipped here so the video upload needs no flip
vec2 stUV(vec2 uv){ return clamp((uv - .5) * uStK + .5, .0005, .9995); }

// What is behind the glass. With a camera it is the camera, bit-for-bit. The
// mip level is chosen from the *undistorted* coordinates, so the image inside
// the glass is exactly as sharp as the image outside it.
vec3 behind(vec2 uv, vec2 uv0){
  if (uCamOn > .5) {
    vec2 c0 = camUV(uv0) * vec2(textureSize(uCam, 0));
    float lod = max(0., .5 * log2(max(dot(dFdx(c0), dFdx(c0)), dot(dFdy(c0), dFdy(c0)))) - .4);
    return textureLod(uCam, camUV(uv), lod).rgb;
  }
  return vec3(0.);                                            // no camera yet: black
}

// ONE smooth field (height + slope, made in the pre-pass) describes the whole
// body. Outline, thickness, refraction and reflections are all derived from it,
// so they can never disagree with each other.
void main(){
  vec2 uv = vUv;
  vec3 bd = texture(uBody, uv).rgb;
  float Hf = bd.r;
  float fw = max(fwidth(Hf), 1e-4);
  float cov = clamp((Hf - uIso) / fw + .5, 0., 1.);
  if (cov <= 0.) { o = vec4(0., 0., 0., 1.); return; }            // black page

  float span = 1. - uIso;
  float u = clamp((Hf - uIso) / span, 0., 1.);                    // 0 at the outline, 1 deep inside

  vec2 gu = bd.gb / (span * uTexPx);                               // du per device px

  // Surface for LIGHTING: a meniscus profile. Steep at the outline (so the rim
  // catches light and Fresnel rises), flat in the middle.
  float uc = clamp(u, .002, 1.);
  float hc = min((1. - uc) / sqrt(max(2. * uc - uc * uc, 1e-3)), 7.);
  vec3 n = normalize(vec3(-gu * hc * uBump, 1.));
  float slope = length(n.xy);

  // Surface for REFRACTION: a smooth bevel. Its slope is zero at the outline
  // and zero in the middle, so the image is continuous across the edge and the
  // bending is concentrated in a ring, like the bevel of a lens.
  float bevel = 6. * u * (1. - u);
  float body_t = u * u * (3. - 2. * u);
  vec2 off = -gu * bevel * (.25 + body_t) * uRefr;               // device px
  vec3 refr = behind(uv + off / uRes, uv);
  refr *= mix(vec3(1.), mix(vec3(.985, .992, 1.), vec3(.88, .94, 1.), uHD), body_t);   // ultra: visible optical depth           // optical depth: barely there
  refr *= 1. - .22 * smoothstep(.25, .95, slope);                // glass is thicker, so darker, at a grazing rim

  // Reflections: a smooth environment (broad light, no pictures), Fresnel, two
  // sharp highlights. Nothing here is a second image laid over the camera.
  float fr = .035 + .965 * pow(1. - n.z, 5.) + .10 * smoothstep(.3, .9, slope);
  vec3 R = reflect(vec3(0., 0., -1.), n);
  vec3 env = textureLod(uStudio, stUV(uv + R.xy * .35), 3.8).rgb * step(.5, uCamOn);   // no studio picture until the camera is live
  float spec = pow(max(dot(R, normalize(vec3(-.45, .6, .65))), 0.), 260.) * 1.0
             + pow(max(dot(R, normalize(vec3(.6, -.35, .5))), 0.), 150.) * .3;
  // volume: light from the upper left shades the slopes, so the body reads as a round 3D mass
  float shade = dot(n.xy, normalize(vec2(-.55, .8)));
  refr *= 1. + .32 * shade - .12 * smoothstep(.1, .8, slope);
  // ultra: a second broad highlight, a cool rim light, and a darker inner edge, so the body reads as thick glass
  spec += uHD * (pow(max(dot(R, normalize(vec3(0., .85, .55))), 0.), 55.) * .16 + pow(max(dot(R, normalize(vec3(-.7, -.2, .6))), 0.), 380.) * .5);
  refr *= 1. - uHD * .20 * (1. - smoothstep(0., .35, u));
  vec3 col = refr * (1. - fr) + env * fr + vec3(spec) + uHD * pow(1. - n.z, 3.) * vec3(.10, .14, .18);

  col = mix(vec3(0.), col, cov);                                  // black page behind the liquid
  col += (fract(sin(dot(gl_FragCoord.xy, vec2(12.9898, 78.233))) * 43758.5453) - .5) / 255.;
  o = vec4(col, 1.);
}`, ['uRes', 'uBody', 'uCam', 'uStudio', 'uCamOn', 'uIso', 'uBump', 'uRefr', 'uTexPx', 'uCamK', 'uStK', 'uHD']);

// ------------------------------------------------------------ textures
const UNIT = { studio: 0, cam: 1, F: 2, B1: 3, B2: 4, tmp: 5, body: 6 };

const studioCanvas = document.createElement('canvas'); studioCanvas.width = 2048; studioCanvas.height = 1024;
paintStudio(studioCanvas);
const studioTex = gl.createTexture();
gl.activeTexture(gl.TEXTURE0 + UNIT.studio);
gl.bindTexture(gl.TEXTURE_2D, studioTex);
gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, studioCanvas);
gl.generateMipmap(gl.TEXTURE_2D);
gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);

function makeTarget(w, h) {
  const tex = gl.createTexture();
  gl.activeTexture(gl.TEXTURE0 + UNIT.tmp);
  gl.bindTexture(gl.TEXTURE_2D, tex);
  gl.texImage2D(gl.TEXTURE_2D, 0, FIELD.internal, w, h, 0, FIELD.format, FIELD.type, null);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  const fbo = gl.createFramebuffer();
  gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
  gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
  if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) console.warn('field target incomplete');
  gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  return { tex, fbo, w, h };
}
function freeTarget(t) { if (t) { gl.deleteTexture(t.tex); gl.deleteFramebuffer(t.fbo); } }

// ------------------------------------------------------------ state
let FIELD_SCALE = cfg.field;   // field texels per CSS pixel
let W = innerWidth, H = innerHeight, DPR = 1, resScale = 1;
let T = {};                         // render targets
let fluid = null;
const vaoEmpty = gl.createVertexArray();
const vaoSplat = gl.createVertexArray();
const posBuf = gl.createBuffer();
let posData = null;

let cam = null;                     // { track, stream, video }
const camTex = new CameraTexture(gl, UNIT.cam);
camTex.mips = cfg.mips;
let camOn = false;
let camK = [1, 1], stK = [1, 1], camKFor = 0;

function cover(sw, sh, vw, vh) { const sa = sw / sh, va = vw / vh; return sa > va ? [1, va / sa] : [sa / va, 1]; }
function fitCover() {
  stK = cover(W, H, studioCanvas.width, studioCanvas.height);
  if (camTex.ready) { camK = cover(W, H, camTex.w, camTex.h); camKFor = camTex.w; }
}

// How strongly does the splat field read inside a body of liquid? (a relaxed lattice)
let Fin = 5, RS = 17;
function calibrate() {
  RS = fluid.s * 2.0;
  let sum = 0;
  for (let j = -8; j <= 8; j++) for (let i = -8; i <= 8; i++) {
    const x = i * fluid.s + (j & 1) * fluid.s * 0.5, y = j * fluid.s * 0.8660254;
    const r2 = (x * x + y * y) / (RS * RS);
    if (r2 < 1) sum += (1 - r2) * (1 - r2);
  }
  Fin = sum;
}

function resize() {
  W = innerWidth; H = innerHeight;
  DPR = Math.min(window.devicePixelRatio || 1, cfg.dpr) * resScale;   // native pixels on capable machines; 1x on weak ones
  canvas.width = Math.round(W * DPR); canvas.height = Math.round(H * DPR);
  ['A', 'Tm', 'B1', 'Q1', 'Q2', 'C'].forEach((k) => freeTarget(T[k]));
  const fw = Math.max(8, Math.round(W * FIELD_SCALE)), fh = Math.max(8, Math.round(H * FIELD_SCALE));
  const qw = Math.max(4, fw >> 1), qh = Math.max(4, fh >> 1);
  T = { A: makeTarget(fw, fh), Tm: makeTarget(fw, fh), B1: makeTarget(fw, fh), Q1: makeTarget(qw, qh), Q2: makeTarget(qw, qh), C: makeTarget(fw, fh) };
  if (!fluid) {
    const N = Math.round(Math.min(cfg.nMax, Math.max(cfg.nMin, (W * H) / cfg.nDiv)));
    fluid = new Fluid(W, H, N, 0.5, (Math.random() * 1e9) | 0);
    if (reduceMotion) fluid.modes.forEach((m) => { m.a *= 0.3; });   // calmer swirl
    posData = new Float32Array(N * 2);
    gl.bindVertexArray(vaoSplat);
    gl.bindBuffer(gl.ARRAY_BUFFER, posBuf);
    gl.bufferData(gl.ARRAY_BUFFER, posData.byteLength, gl.DYNAMIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    gl.bindVertexArray(null);
    calibrate();
  } else fluid.resize(W, H);
  root.classList.toggle('portrait', W < H);
  fitCover();
}
// Resizes are debounced; on phones the address bar sliding in and out changes the height a little,
// and rebuilding every render target for that is a visible stutter, so small height-only changes are ignored.
let resizeTimer = 0;
window.addEventListener('resize', () => {
  clearTimeout(resizeTimer);
  resizeTimer = setTimeout(() => {
    if (tier !== 'standard' && tier !== 'ultra' && Math.abs(innerWidth - W) < 2 && Math.abs(innerHeight - H) < 0.15 * H) return;
    resize();
  }, 120);
});

// ------------------------------------------------------------ camera
const camStatus = { state: 'asking', w: 0, h: 0, fps: 0 };
async function startCamera() {
  if (params.has('nocam')) { camStatus.state = 'off'; return; }
  try {
    cam = params.has('testcam') ? await openTestCamera()
      : (navigator.mediaDevices && navigator.mediaDevices.getUserMedia ? await openCamera(cfg) : null);
    if (!cam) { camStatus.state = 'unsupported'; return; }
    camTex.attach(cam.video);
    camOn = true; camStatus.state = 'live';
  } catch { camStatus.state = 'declined'; }
}

// ------------------------------------------------------------ pointer
const GRAB_R = () => Math.max(70, fluid.s * 6);
const pointer = { lx: 0, ly: 0, lt: 0 };
canvas.addEventListener('pointerdown', (e) => {
  if (fluid.grab(e.clientX, e.clientY, GRAB_R())) { canvas.setPointerCapture(e.pointerId); canvas.classList.add('grabbing'); e.preventDefault(); }
});
canvas.addEventListener('pointermove', (e) => {
  const now = performance.now(), dt = Math.max(1, now - pointer.lt) / 1000;
  const vx = (e.clientX - pointer.lx) / dt, vy = (e.clientY - pointer.ly) / dt;
  pointer.lx = e.clientX; pointer.ly = e.clientY; pointer.lt = now;
  if (fluid.grabbed) fluid.drag(e.clientX, e.clientY);
  else if ((e.pointerType === 'mouse' || e.pointerType === 'touch') && !reduceMotion && (e.pointerType === 'mouse' || e.buttons)) {
    const c = (v) => Math.max(-900, Math.min(900, v));
    fluid.wake(e.clientX, e.clientY, c(vx), c(vy), GRAB_R() * 0.8);
  }
});
const letGo = () => { fluid.release(); canvas.classList.remove('grabbing'); };
canvas.addEventListener('pointerup', letGo);
canvas.addEventListener('pointercancel', letGo);

// ------------------------------------------------------------ frame
function pass(target, w, h) { gl.bindFramebuffer(gl.FRAMEBUFFER, target ? target.fbo : null); gl.viewport(0, 0, w, h); }
function blurPass(src, dst, dx, dy) {
  pass(dst, dst.w, dst.h);
  gl.useProgram(blur.p);
  gl.activeTexture(gl.TEXTURE0 + UNIT.tmp); gl.bindTexture(gl.TEXTURE_2D, src.tex);
  gl.uniform1i(blur.u.uTex, UNIT.tmp);
  gl.uniform2f(blur.u.uDir, dx / src.w, dy / src.h);
  gl.drawArrays(gl.TRIANGLES, 0, 3);
}

const STEP = 1 / 60;
let last = performance.now(), acc = 0, frameMs = 16, slow = 0, frameNo = 0;
const RES_MIN = 0.4;
let lowCam = LOW || tier === 'mobile', halfRate = false, demoted = false, lastDraw = 0;
function lowerCamera() {
  const t = cam && cam.track;
  if (t && t.applyConstraints) t.applyConstraints({ width: { ideal: 1280 }, height: { ideal: 720 }, frameRate: { ideal: 24 } }).catch(() => {});
}

function frame(now) {
  requestAnimationFrame(frame);
  const dtReal = Math.min((now - last) / 1000, 0.1); last = now;
  frameMs += (dtReal * 1000 - frameMs) * 0.05;

  acc += dtReal;
  let steps = 0;
  while (acc >= STEP && steps < cfg.steps) { fluid.step(STEP); acc -= STEP; steps++; }
  if (steps === cfg.steps) acc = 0;   // can't keep up: drop the backlog instead of spiralling

  if (now - lastDraw < 1000 / cfg.fps - 2) return;                  // cap drawing (120Hz phones would otherwise draw twice as much)
  lastDraw = now;
  if (halfRate && (frameNo++ & 1)) return;       // struggling machine: skip the drawing on alternate frames

  if (camOn) {
    camTex.update();
    if (camTex.ready) {
      if (camTex.w !== camKFor) { camK = cover(W, H, camTex.w, camTex.h); camKFor = camTex.w; }
      camStatus.w = camTex.w; camStatus.h = camTex.h; camStatus.fps = camTex.fps;
    }
  }

  // 1. particles -> density field
  const N = fluid.N;
  for (let i = 0; i < N; i++) { posData[i * 2] = fluid.x[i]; posData[i * 2 + 1] = fluid.y[i]; }
  gl.bindVertexArray(vaoSplat);
  gl.bindBuffer(gl.ARRAY_BUFFER, posBuf);
  gl.bufferSubData(gl.ARRAY_BUFFER, 0, posData);
  pass(T.A, T.A.w, T.A.h);
  gl.clearColor(0, 0, 0, 0); gl.clear(gl.COLOR_BUFFER_BIT);
  gl.enable(gl.BLEND); gl.blendFunc(gl.ONE, gl.ONE);
  gl.useProgram(splat.p);
  gl.uniform2f(splat.u.uCss, W, H);
  gl.uniform1f(splat.u.uPoint, 2 * RS * FIELD_SCALE);
  gl.uniform1f(splat.u.uGain, FIELD.gain);
  gl.drawArrays(gl.POINTS, 0, N);
  gl.disable(gl.BLEND);

  // 2. blurs: tight (rim detail) and wide (thickness of the pool)
  gl.bindVertexArray(vaoEmpty);
  const sk = FIELD_SCALE / 0.6, st1 = 3.4 * sk, st2 = 3 * sk * Math.sqrt(3 / cfg.wide);   // same smoothing in screen pixels at every field size and pass count
  blurPass(T.A, T.Tm, st1, 0); blurPass(T.Tm, T.B1, 0, st1);
  blurPass(T.B1, T.Q1, st2, 0); blurPass(T.Q1, T.Q2, 0, st2);
  for (let i = 1; i < cfg.wide; i++) { blurPass(T.Q2, T.Q1, st2, 0); blurPass(T.Q1, T.Q2, 0, st2); }

  // 3. height + slope of the whole body, once, at field resolution
  pass(T.C, T.C.w, T.C.h);
  gl.useProgram(bodyP.p);
  gl.activeTexture(gl.TEXTURE0 + UNIT.B1); gl.bindTexture(gl.TEXTURE_2D, T.B1.tex);
  gl.activeTexture(gl.TEXTURE0 + UNIT.B2); gl.bindTexture(gl.TEXTURE_2D, T.Q2.tex);
  gl.uniform1i(bodyP.u.uB1, UNIT.B1); gl.uniform1i(bodyP.u.uB2, UNIT.B2);
  gl.uniform2f(bodyP.u.uTx, 1 / T.C.w, 1 / T.C.h);
  gl.uniform1f(bodyP.u.uInv, 1 / (Fin * FIELD.gain));
  gl.drawArrays(gl.TRIANGLES, 0, 3);

  // 4. composite
  pass(null, canvas.width, canvas.height);
  gl.useProgram(comp.p);
  const bind = (unit, tex) => { gl.activeTexture(gl.TEXTURE0 + unit); gl.bindTexture(gl.TEXTURE_2D, tex); };
  bind(UNIT.body, T.C.tex); bind(UNIT.studio, studioTex);
  if (camTex.ready) bind(UNIT.cam, camTex.tex);
  gl.uniform1i(comp.u.uBody, UNIT.body);
  gl.uniform1i(comp.u.uCam, UNIT.cam); gl.uniform1i(comp.u.uStudio, UNIT.studio);
  gl.uniform1f(comp.u.uTexPx, canvas.width / T.C.w);
  gl.uniform2f(comp.u.uRes, canvas.width, canvas.height);
  gl.uniform1f(comp.u.uCamOn, camOn && camTex.ready ? 1 : 0);
  gl.uniform1f(comp.u.uIso, 0.5);
  gl.uniform1f(comp.u.uBump, (tier === 'ultra' ? 58 : 42) * DPR);
  gl.uniform1f(comp.u.uHD, tier === 'ultra' ? 1 : 0);
  gl.uniform1f(comp.u.uRefr, 900 * DPR * DPR);
  gl.uniform2f(comp.u.uCamK, camK[0], camK[1]);
  gl.uniform2f(comp.u.uStK, stK[0], stK[1]);
  gl.drawArrays(gl.TRIANGLES, 0, 3);

  // Too slow? Give back some resolution. The camera texture is untouched; this
  // only changes how many pixels the final composite is drawn at.
  // (the first moments are shader compile and camera start-up, not steady state)
  if (now > 2500 && frameMs > 24) {
    if (++slow > 40) {
      slow = 0; frameMs = 16;
      if (tier === 'ultra' && !demoted) { demoted = true; tier = 'standard'; cfg = CFG.standard; FIELD_SCALE = cfg.field; resScale = 1; resize(); }   // too heavy: drop to the standard tier
      else if (resScale > RES_MIN) { resScale = Math.max(RES_MIN, resScale * 0.72); resize(); }
      else if (!lowCam) { lowCam = true; lowerCamera(); }          // pixels are as low as they go: ease the camera next
      else if (!halfRate) { halfRate = true; }                      // last resort: draw every other frame (the liquid keeps its true speed)
    }
  } else slow = Math.max(0, slow - 1);
}

// ------------------------------------------------------------ go
resize();
startCamera();
requestAnimationFrame(frame);

if (params.has('stats') || params.has('debug')) {
  window.__fx = { get fluid() { return fluid; }, camTex, camStatus, get frameMs() { return frameMs; }, get dpr() { return DPR; }, get tier() { return tier; }, get cam() { return cam; } };
}
