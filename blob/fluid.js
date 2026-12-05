// A small viscous liquid, simulated as particles.
//
// Double density relaxation (Clavet, Beaudoin & Poulin 2005): each particle
// pushes neighbours away when the local density is above rest, and *pulls*
// them in when it is below. That negative pressure at a free surface is
// surface tension: it is what keeps a droplet round, pulls two droplets into
// one, draws a neck out into a thread before it pinches off, and lets a
// stretched mass snap back. Pairwise viscosity gives momentum and slow
// recovery. Nothing here is scripted; every shape emerges from the particles.
//
// Pure maths, no DOM, so it can be tested in Node. Units are CSS pixels.

export class Fluid {
  constructor(W, H, N = 2000, fraction = 0.2, seed = 1) {
    this.W = W; this.H = H; this.N = N;
    this.s = Math.sqrt((fraction * W * H) / N);     // rest spacing between particles
    this.h = this.s * 2.2;                          // interaction radius
    this.k = 0.055;                                  // pressure stiffness
    this.kn = 0.12;                                 // near-pressure stiffness (stops clumping)
    this.visc = 0.012;                               // shear viscosity per pair
    this.viscApproach = 0.025;                       // extra damping for particles closing in
    this.cohesion = 0.7; this.dragRate = 0.3;                              // slow global drag, 1/s
    this.t = 0;
    this.rngState = seed >>> 0 || 1;

    this.x = new Float32Array(N); this.y = new Float32Array(N);
    this.vx = new Float32Array(N); this.vy = new Float32Array(N);
    this.ox = new Float32Array(N); this.oy = new Float32Array(N);   // previous position
    this.rho = new Float32Array(N); this.rhon = new Float32Array(N);

    this.cs = this.h * 1.35;                         // grid cell = pair cutoff; wider than h so the list stays valid for two steps
    this._tick = 0;
    this.maxPairs = N * 48;
    this.pi = new Int32Array(this.maxPairs); this.pj = new Int32Array(this.maxPairs);
    this.nPairs = 0;
    this._grid();

    // rest density = density of a relaxed hex lattice at spacing s
    let r = 0, rn = 0;
    for (let j = -8; j <= 8; j++) for (let i = -8; i <= 8; i++) {
      if (!i && !j) continue;
      const px = i * this.s + (j & 1) * this.s * 0.5, py = j * this.s * 0.8660254;
      const q = Math.hypot(px, py) / this.h;
      if (q < 1) { r += (1 - q) * (1 - q); rn += (1 - q) * (1 - q) * (1 - q); }
    }
    this.rho0 = r;
    this.rhoN0 = rn;

    this.modes = [];
    for (let m = 0; m < 5; m++) {
      const lam = (520 + this.rand() * 560), ang = this.rand() * Math.PI * 2, k = (2 * Math.PI) / lam;
      this.modes.push({ kx: k * Math.cos(ang), ky: k * Math.sin(ang), a: (82 / (1 + m * 0.45)) / k, p0: this.rand() * 6.28, w: 0.11 + this.rand() * 0.17, ph: 0 });
    }
    this.grabbed = null;        // { idx: Int32Array, w: Float32Array, dx, dy, tx, ty }
    this.pour();
  }

  rand() { // xorshift32
    let s = this.rngState; s ^= s << 13; s >>>= 0; s ^= s >>> 17; s ^= s << 5; s >>>= 0;
    this.rngState = s; return s / 4294967296;
  }

  _grid() {
    this.cols = Math.ceil(this.W / this.cs) + 3;
    this.rows = Math.ceil(this.H / this.cs) + 3;
    this.head = new Int32Array(this.cols * this.rows);
    this.next = new Int32Array(this.N);
  }

  resize(W, H) {
    const sx = W / this.W, sy = H / this.H;
    for (let i = 0; i < this.N; i++) { this.x[i] *= sx; this.y[i] *= sy; }
    this.W = W; this.H = H; this._grid();
  }

  // Pour the liquid out as ONE body (about nine tenths of it) plus a few small
  // satellites that surface tension will take back in, or throw off again.
  pour() {
    const { N, s, W, H } = this;
    const fr = [0.3, 0.2, 0.15, 0.11, 0.08, 0.06, 0.04];       // several bodies of different sizes, not one
    const ms = fr.map((f) => Math.round(f * N)); ms[0] += N - ms.reduce((a, c) => a + c, 0);
    const anchors = [[0.5, 0.5], [0.22, 0.3], [0.78, 0.68], [0.76, 0.24], [0.25, 0.74], [0.5, 0.15], [0.5, 0.86]];
    let placed = 0;
    ms.forEach((m, k) => {
      const R = Math.sqrt((m * 0.866 * s * s) / Math.PI);
      const cx = Math.min(W - R - s, Math.max(R + s, anchors[k][0] * W + (this.rand() - 0.5) * W * 0.06));
      const cy = Math.min(H - R - s, Math.max(R + s, anchors[k][1] * H + (this.rand() - 0.5) * H * 0.06));
      placed = this._disc(placed, m, cx, cy, 1 + this.rand() * 0.4, this.rand() * 3);
    });
    this._clamp();
  }

  // hex-packed ellipse of m particles starting at index `start`; returns next index
  _disc(start, m, cx, cy, el, ang) {
    const { s } = this;
    const ca = Math.cos(ang), sa = Math.sin(ang), pts = [];
    for (let j = -60; j <= 60; j++) for (let i = -60; i <= 60; i++) {
      const lx = (i + (j & 1) * 0.5) * s, ly = j * s * 0.866;
      const ex = lx / el, ey = ly * el;
      pts.push([ex * ex + ey * ey, lx, ly]);
    }
    pts.sort((p, q) => p[0] - q[0]);
    for (let c = 0; c < m; c++) {
      const [, lx, ly] = pts[c], i = start + c;
      this.x[i] = cx + lx * ca - ly * sa + (this.rand() - 0.5) * s * 0.1;
      this.y[i] = cy + lx * sa + ly * ca + (this.rand() - 0.5) * s * 0.1;
      this.vx[i] = this.vy[i] = 0;
    }
    return start + m;
  }

  _clamp() {
    const { x, y, vx, vy, N, W, H, s } = this;
    const m = s * 0.6;
    for (let i = 0; i < N; i++) {
      if (!(x[i] === x[i]) || !(y[i] === y[i])) { x[i] = W / 2; y[i] = H / 2; vx[i] = vy[i] = 0; }
      if (x[i] < m) { x[i] = m; vx[i] = Math.abs(vx[i]) * 0.3; }
      else if (x[i] > W - m) { x[i] = W - m; vx[i] = -Math.abs(vx[i]) * 0.3; }
      if (y[i] < m) { y[i] = m; vy[i] = Math.abs(vy[i]) * 0.3; }
      else if (y[i] > H - m) { y[i] = H - m; vy[i] = -Math.abs(vy[i]) * 0.3; }
    }
  }

  // ----- interaction -------------------------------------------------------
  grab(px, py, radius) {
    const idx = [], w = [];
    for (let i = 0; i < this.N; i++) {
      const d = Math.hypot(this.x[i] - px, this.y[i] - py);
      if (d < radius) { idx.push(i); const q = d / radius; w.push(1 - 0.7 * q * q); }
    }
    if (!idx.length) return false;
    let cx = 0, cy = 0;
    idx.forEach((i) => { cx += this.x[i]; cy += this.y[i]; });
    cx /= idx.length; cy /= idx.length;
    this.grabbed = { idx: Int32Array.from(idx), w: Float32Array.from(w), dx: px - cx, dy: py - cy, tx: px, ty: py };
    return true;
  }
  drag(px, py) { if (this.grabbed) { this.grabbed.tx = px; this.grabbed.ty = py; } }
  release() { this.grabbed = null; }

  // moving through the liquid without holding it: a wake
  wake(px, py, vx, vy, radius) {
    const r2 = radius * radius;
    for (let i = 0; i < this.N; i++) {
      const dx = this.x[i] - px, dy = this.y[i] - py, d2 = dx * dx + dy * dy;
      if (d2 < r2) {
        const f = (1 - d2 / r2); const g = 0.1 * f * f;
        this.vx[i] += vx * g; this.vy[i] += vy * g;
      }
    }
  }

  // ----- one fixed step ----------------------------------------------------
  step(dt) {
    const { N, x, y, vx, vy, ox, oy, h, W, H } = this;
    this.t += dt;
    const t = this.t;

    // A slow, divergence-free swirl (a time-varying stream function) keeps the
    // liquid under shear. Blobs are stretched, pinched, torn into droplets and
    // pulled back together by surface tension, and the pattern never repeats
    // because the modes drift at incommensurate rates.
    const M = this.modes, relax = 0.5 * dt;
    for (let m = 0; m < M.length; m++) { const o = M[m]; o.ph = o.p0 + t * o.w; }
    // the 'tilt': a slowly wandering push so the water runs across the screen like it is on a tilting plate
    const tm = Math.min(W, H) * 0.02;
    const tiltX = tm * (Math.cos(t * 0.21) + 0.6 * Math.cos(t * 0.53 + 1.3)), tiltY = tm * (Math.sin(t * 0.17 + 0.7) + 0.6 * Math.sin(t * 0.47));
    for (let i = 0; i < N; i++) {
      let fx = (W * 0.5 - x[i]) * 0.012 + tiltX, fy = (H * 0.5 - y[i]) * 0.012 + tiltY;   // barely any pull to the middle; a slowly turning tilt makes it run
      for (let m = 0; m < M.length; m++) {
        const o = M[m], c = Math.cos(o.kx * x[i] + o.ky * y[i] + o.ph) * o.a;
        fx += c * o.ky; fy -= c * o.kx;          // u = (dpsi/dy, -dpsi/dx)
      }
      // soft walls: the liquid is eased back from the edges long before it touches them
      const e = 0.14 * Math.min(W, H);
      const lx = e - x[i], rx = x[i] - (W - e), ty = e - y[i], by = y[i] - (H - e);
      if (lx > 0) fx += (lx / e) * (lx / e) * 90; if (rx > 0) fx -= (rx / e) * (rx / e) * 90;
      if (ty > 0) fy += (ty / e) * (ty / e) * 90; if (by > 0) fy -= (by / e) * (by / e) * 90;
      vx[i] += (fx - vx[i]) * relax; vy[i] += (fy - vy[i]) * relax;
    }

    // being held: the grabbed particles are drawn so their centre follows the hand
    const g = this.grabbed;
    if (g) {
      let cx = 0, cy = 0;
      for (let n = 0; n < g.idx.length; n++) { cx += x[g.idx[n]]; cy += y[g.idx[n]]; }
      cx /= g.idx.length; cy /= g.idx.length;
      const sx = g.tx - g.dx - cx, sy = g.ty - g.dy - cy;
      for (let n = 0; n < g.idx.length; n++) {
        const i = g.idx[n], wgt = g.w[n];
        vx[i] += (sx * 14 - vx[i]) * 0.2 * wgt;
        vy[i] += (sy * 14 - vy[i]) * 0.2 * wgt;
      }
    }

    const damp = Math.exp(-this.dragRate * dt);
    const vmax = 26 * this.s;
    for (let i = 0; i < N; i++) {
      vx[i] *= damp; vy[i] *= damp;
      const sp2 = vx[i] * vx[i] + vy[i] * vy[i];
      if (sp2 > vmax * vmax) { const c = vmax / Math.sqrt(sp2); vx[i] *= c; vy[i] *= c; }
    }

    if ((this._tick++ & 1) === 0) this._pairs();      // neighbour list rebuilt every other step
    this._viscosity();

    for (let i = 0; i < N; i++) { ox[i] = x[i]; oy[i] = y[i]; x[i] += vx[i] * dt; y[i] += vy[i] * dt; }

    this._relax();
    this._clamp();
    const inv = 1 / dt;
    for (let i = 0; i < N; i++) { vx[i] = (x[i] - ox[i]) * inv; vy[i] = (y[i] - oy[i]) * inv; }
  }

  _pairs() {
    const { N, x, y, head, next, cs, cols, rows, pi, pj, maxPairs } = this;
    head.fill(-1);
    for (let i = 0; i < N; i++) {
      const cx = Math.min(cols - 2, Math.max(1, (x[i] / cs | 0) + 1)), cy = Math.min(rows - 2, Math.max(1, (y[i] / cs | 0) + 1));
      const c = cy * cols + cx; next[i] = head[c]; head[c] = i;
    }
    let n = 0; const cut2 = cs * cs;
    for (let i = 0; i < N; i++) {
      const cx = Math.min(cols - 2, Math.max(1, (x[i] / cs | 0) + 1)), cy = Math.min(rows - 2, Math.max(1, (y[i] / cs | 0) + 1));
      for (let oy2 = -1; oy2 <= 1; oy2++) for (let ox2 = -1; ox2 <= 1; ox2++) {
        for (let j = head[(cy + oy2) * cols + cx + ox2]; j !== -1; j = next[j]) {
          if (j <= i) continue;
          const dx = x[j] - x[i], dy = y[j] - y[i];
          if (dx * dx + dy * dy < cut2 && n < maxPairs) { pi[n] = i; pj[n] = j; n++; }
        }
      }
    }
    this.nPairs = n;
  }

  _viscosity() {
    const { x, y, vx, vy, pi, pj, nPairs, h, visc, viscApproach } = this;
    for (let p = 0; p < nPairs; p++) {
      const i = pi[p], j = pj[p];
      const dx = x[j] - x[i], dy = y[j] - y[i], r = Math.sqrt(dx * dx + dy * dy);
      if (r >= h || r < 1e-5) continue;
      const w = 1 - r / h;
      const dvx = vx[i] - vx[j], dvy = vy[i] - vy[j];
      let cx = visc * w * dvx * 0.5, cy = visc * w * dvy * 0.5;
      const u = (dvx * dx + dvy * dy) / r;                  // closing speed along the pair
      if (u > 0) { const a = viscApproach * w * u * 0.5 / r; cx += a * dx; cy += a * dy; }
      vx[i] -= cx; vy[i] -= cy; vx[j] += cx; vy[j] += cy;
    }
  }

  _relax() {
    const { x, y, pi, pj, nPairs, h, rho, rhon, N, k, kn, rho0 } = this;
    rho.fill(0); rhon.fill(0);
    for (let p = 0; p < nPairs; p++) {
      const i = pi[p], j = pj[p];
      const dx = x[j] - x[i], dy = y[j] - y[i], r2 = dx * dx + dy * dy;
      if (r2 >= h * h) continue;
      const q = 1 - Math.sqrt(r2) / h, q2 = q * q;
      rho[i] += q2; rho[j] += q2; rhon[i] += q2 * q; rhon[j] += q2 * q;
    }
    const sc = h * 0.5;
    for (let p = 0; p < nPairs; p++) {
      const i = pi[p], j = pj[p];
      const dx = x[j] - x[i], dy = y[j] - y[i], r2 = dx * dx + dy * dy;
      if (r2 >= h * h || r2 < 1e-10) continue;
      const r = Math.sqrt(r2), q = 1 - r / h;
      let P = k * ((rho[i] + rho[j]) * 0.5 - rho0); if (P < 0) P *= this.cohesion;   // negative at a free surface => attraction (kept gentle so bodies bounce off each other instead of snapping together)
      const Pn = kn * (rhon[i] + rhon[j]) * 0.5;
      const D = (P * q + Pn * q * q) * sc / r;
      x[j] += dx * D * 0.5; y[j] += dy * D * 0.5;
      x[i] -= dx * D * 0.5; y[i] -= dy * D * 0.5;
    }
  }
}
