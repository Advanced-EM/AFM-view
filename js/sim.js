// The AFM forward model. Three stages, the same for every mode:
//   1. Surface and tip: the specimen is sampled at the scan's pixel pitch and dilated by the tip shape, giving the
//      tip-accessible surface h_acc(x, y).
//   2. Cantilever table: for the dynamic modes the driven cantilever  m q̈ + c₀ q̇ + k q = F_d cos(ω_d t) + F_ts(s, q̇),
//      s = gap + q, is integrated across fixed mean gaps with a DMT contact law and contact damping, and its steady
//      response (amplitude, phase, peak force, dissipation) is cached per material and drive.
//   3. Time-domain raster: X advances along trace and retrace while the detector signal (filtered), the PI feedback
//      and the Z actuator are stepped in time. Edges overshoot at high gain, parachute at low gain and oscillate
//      when the loop is unstable, as on the instrument.
// The quasi-static modes (contact, PeakForce) use the static force–distance law in stage 2. Electrical, magnetic and
// lift signals are computed from the specimen at the force, gap or lift height the loop actually reached.
// No DOM: runs in browsers and in Node.
import * as P from './physics.js';
import { filter2 } from './fft.js';
import { fbOf, CHANNELS, LIFT } from './modes.js';

const { clamp, MAT, MKEYS, MIDX } = P;
const DT_MAX = 2e-5;      // s: resolves the detector and the Z actuator
// Feedback gains as the controller numbers them: integral gain 1 moves Z at 900 nm/s per nm of error. With the lever's
// amplitude response (Q/πf₀) and the Z actuator's resonance in the loop, a TappingMode scan overshoots edges above an
// integral gain of about 5, rings near 7.5 and oscillates from about 10; the proportional gain alone oscillates near 60.
export const KI_GAIN = 900, KP_GAIN = 0.1;
export const Z_RES = { closed: 1200, open: 800 }; // Hz, first resonance of the Z actuator with the head it carries
export const TR_AMP = 10;        // torsional amplitude signal far from the surface (detector units, scaled like nm)
export const TR_RANGE = 6;       // nm: the lateral interaction damps the torsion over the last few nanometres
const O = {};             // scratch sample

// ------------------------------------------------------------------ stage 2: the cantilever table
// Steady response of the driven cantilever against one material, swept from far to near (one branch).
export function apdTable(pr, m, A0, fd) {
  const k = pr.k, Q = pr.Q, w0 = 2 * Math.PI * pr.f0, w = 2 * Math.PI * fd, x = fd / pr.f0; // rad/ms
  const Er = P.Ered(m, pr.Et), R = pr.R, sR = Math.sqrt(R), Fa = P.Fadh(m, R), a0 = P.A0_NM, HR = Fa * 6 * a0 * a0; // vdW tail matched to the pull-off force
  const Fd = k * A0 * Math.hypot(1 - x * x, x / Q), ph0 = Math.atan2(x / Q, 1 - x * x);
  const kts = 2 * Er * sR, spc = Math.round(clamp((2 * Math.PI * Math.sqrt(1 + kts / k)) / 0.45, 96, 420)), dt = 1 / fd / spc;
  const cycles = Math.max(30, Math.ceil(0.5 * Q)), meas = 6, ng = 44, g0 = 1.12, g1 = 0.05;
  const T = { A0, gap: new Float32Array(ng), A: new Float32Array(ng), ph: new Float32Array(ng), F: new Float32Array(ng), Ed: new Float32Array(ng), d: new Float32Array(ng), n: ng, gmax: A0 * g0, gmin: A0 * g1 };
  let q = A0 * Math.cos(-ph0), v = -A0 * w * Math.sin(-ph0), t = 0;
  const c1 = w0 * w0, c2 = w0 / Q, c3 = (w0 * w0) / k, gam = (4 * m.loss * Er * sR) / w0;
  for (let i = 0; i < ng; i++) {
    const gap = A0 * (g0 - (i * (g0 - g1)) / (ng - 1));
    let cs = 0, sn = 0, Fm = 0, Ed = 0, dm = 0, ns = 0;
    for (let c = 0; c < cycles + meas; c++) {
      const rec = c >= cycles;
      for (let j = 0; j < spc; j++) {
        const s = gap + q;
        let F;
        if (s > a0) F = -HR / (6 * s * s);
        else { const d = a0 - s, rd = Math.sqrt(d); F = -Fa + (4 / 3) * Er * sR * d * rd - gam * rd * v; if (rec) { if (F > Fm) Fm = F; if (d > dm) dm = d; Ed += gam * rd * v * v * dt; } }
        v += (-c1 * q - c2 * v + c3 * (Fd * Math.cos(w * t) + F)) * dt;
        q += v * dt; t += dt;
        if (rec) { cs += q * Math.cos(w * t); sn += q * Math.sin(w * t); ns++; }
      }
    }
    T.gap[i] = gap; T.A[i] = (2 * Math.hypot(cs, sn)) / ns; T.ph[i] = Math.atan2(sn, cs) / P.DEG; T.F[i] = Fm; T.Ed[i] = Math.max(0, Ed / meas); T.d[i] = dm;
  }
  T.ph0 = ph0 / P.DEG;
  return T;
}
// look the table up at a mean gap (index runs from far to near); returns the fractional index, or −1 when free
function apdIdx(T, gap) { return gap >= T.gmax ? -1 : ((T.gmax - gap) / (T.gmax - T.gmin)) * (T.n - 1); }
function apdGet(arr, f, T) { if (f < 0) return arr === T.A ? T.A0 : arr === T.ph ? T.ph0 : 0; const i = Math.min(T.n - 2, f | 0), u = Math.min(1.6, f - i); return arr[i] + (arr[i + 1] - arr[i]) * u; }

export class Sim {
  constructor(S) {
    this.S = S; this.version = 0; this.clock = 0; this.acc = 0; this.t = 0;
    this.world = { parts: P.nanoParticles() };
    this.stale = { grid: 1, field: 1, tab: 1, world: 1 };
    this.line = 0; this.frames = 0; this.up = false; this.raster = 0; this.warn = null; this.flags = {};
    this.cache = new Map();
  }
  get spec() { return P.SPECIMENS[this.S.spec]; }
  // the probe on the holder, with its true (not nominal) properties
  get probe() { const key = `${this.S.probe}:${this.S.probeSeed}`; if (this._pk !== key) { this._pk = key; this._probe = P.probeTrue(this.S.probe, this.S.probeSeed); } return this._probe; }
  // what the operator's calibration assumes, and how far the believed force and amplitude are from the true ones
  get cal() {
    const p = this.probe, S = this.S, k = S.calK ?? p.kNom, s = S.calS ?? p.sNom, R = S.calR ?? p.RNom;
    return { k, s, R, crF: (p.k * p.invols) / (k * s), crS: p.invols / s };
  }
  // laser and photodetector: the sum signal (0–1) and the deflection offsets (V) with the knobs where they are
  get optics() {
    const S = this.S, m = S.mis ?? {}, lx = S.laserX - (m.laser?.[0] ?? 0), ly = S.laserY - (m.laser?.[1] ?? 0);
    const sum = Math.exp(-(lx * lx) / 0.18 - (ly * ly) / 0.05) * (this.probe.coat === 'diamond' ? 0.8 : 1);
    return { sum, vert: clamp((S.pdV - (m.pd?.[0] ?? 0)) * 12, -10, 10), horz: clamp((S.pdH - (m.pd?.[1] ?? 0)) * 12, -10, 10), lx, ly };
  }
  // the drive frequency in use (null = where the automatic tune puts it) and the true free amplitude it gives
  get drive() { const p = this.probe; return this.S.drive ?? P.tuneFreq(p.f0, p.Q); }
  get freeAmp() { const p = this.probe; return this.S.a0 * this.cal.crS * (P.resonance(this.drive, p.f0, p.Q).amp / 0.95); }

  invalidate(what = 'all') {
    const st = this.stale;
    if (['all', 'spec', 'mode-all', 'stage', 'fov', 'px', 'profile', 'strokes', 'cx', 'cy', 'probe', 'probeSeed', 'mode', 'fvN', 'cafmFb'].includes(what)) st.grid = 1;
    if (['all', 'strokes', 'spec'].includes(what)) st.world = 1;
    if (['lift', 'kpfmMode', 'bias'].includes(what) || st.grid) st.field = 1;
    st.tab = 1;
    // what was scanned before this change no longer counts as a frame: the rest of the frame under way is partial
    const n = this.aux?.n ?? 0, N = this.S.fvN, atStart = this.S.mode === 'fv' ? (this.fvk ?? 0) % (N * N) === 0 : this.up ? this.line === n - 1 : this.line === 0;
    this.frames = 0; this.partial = !st.grid && !atStart;
    this.version++;
  }
  endFrame() { if (this.partial) this.partial = false; else this.frames++; }

  // ---------------------------------------------------------------- stage 1: surface and tip
  // the specimen with everything written on it
  sampleAt(x, y, o) {
    o.lat = 0; o.edge = 0; o.M = 0; o.dop = 0; o.pg = 0; o.tox = 0;
    this.spec.sample(x, y, o, this.world);
    for (const s of this.S.strokes) {
      if (s.kind === 'push' || s.spec !== this.S.spec) continue;
      if (x < s.bb[0] || x > s.bb[2] || y < s.bb[1] || y > s.bb[3]) continue;
      let d = 1e9;
      for (let i = 0; i < s.pts.length - 1; i++) { const [ax, ay] = s.pts[i], [bx, by] = s.pts[i + 1], vx = bx - ax, vy = by - ay, L2 = vx * vx + vy * vy || 1e-12, u = clamp(((x - ax) * vx + (y - ay) * vy) / L2, 0, 1); d = Math.min(d, Math.hypot(x - ax - u * vx, y - ay - u * vy)); }
      d *= 1000; // nm
      if (s.kind === 'scratch') o.h += -s.depth * Math.exp(-((d / s.w) ** 2)) + 0.35 * s.depth * Math.exp(-(((d - 1.7 * s.w) / (0.7 * s.w)) ** 2));
      else if (s.kind === 'oxidize') { const g = Math.exp(-((d / s.w) ** 2)); o.h += s.height * g; if (g > 0.3) { o.tox += 2.3 * s.height * g; o.m = 'SiO2'; } }
      else if (s.kind === 'pole') o.pg = P.lerp(o.pg, s.sign * 30, P.smooth(-6, 6, s.w - d));
    }
  }
  // replay the particle pushes on a fresh particle field
  rebuildWorld() {
    this.world.parts = P.nanoParticles();
    for (const s of this.S.strokes) if (s.kind === 'push' && s.spec === 'nano') pushParticles(this.world.parts, s);
    this.stale.world = 0;
  }
  build() {
    const S = this.S, n = S.px, sp = this.spec, pr = this.probe, pf = S.profile;
    if (this.stale.world) this.rebuildWorld();
    const fx = S.fov * pf.xCal, fy = S.fov * pf.yCal, px = (fx * 1000) / n, sh = Math.tan(pf.ortho * P.DEG);
    // kernel: how far the tip shape reaches sideways over the relief of this field
    const probe = (i, j) => { this.sampleAt(S.cx + ((i + 0.5) / n - 0.5) * fx - sh * ((j + 0.5) / n - 0.5) * fy, S.cy - ((j + 0.5) / n - 0.5) * fy, O); return O.h; };
    let lo = 1e9, hi = -1e9;
    for (let j = 0; j < n; j += 8) for (let i = 0; i < n; i += 4) { const h = probe(i, j); if (h < lo) lo = h; if (h > hi) hi = h; }
    let rr = 0; const relief = Math.min(hi - lo, 400);
    while (P.tipProfile(rr, pr.R, pr.half) < relief && rr < 12 * px) rr += px;
    const K = sp.measured ? 0 : Math.min(12, Math.round(rr / px)), m = n + 2 * K, raw = new Float32Array(m * m); // a measured surface is already dilated by the tip that scanned it
    const A = (this.aux = { n, px, K, fx, fy, H: new Float32Array(n * n), Ht: new Float32Array(n * n), mi: new Uint8Array(n * n), lat: new Float32Array(n * n), edge: new Uint8Array(n * n), M: new Float32Array(n * n), dop: new Float32Array(n * n), pg: new Float32Array(n * n), tox: new Float32Array(n * n), used: {} });
    for (let j = 0; j < m; j++) for (let i = 0; i < m; i++) {
      raw[j * m + i] = probe(i - K, j - K);
      const ii = i - K, jj = j - K;
      if (ii < 0 || jj < 0 || ii >= n || jj >= n) continue;
      const q = jj * n + ii;
      A.Ht[q] = O.h; A.mi[q] = MIDX[O.m]; A.lat[q] = O.lat; A.edge[q] = O.edge; A.M[q] = O.M; A.dop[q] = O.dop; A.pg[q] = O.pg; A.tox[q] = O.tox; A.used[O.m] = 1;
    }
    // dilation: the highest point the tip touches when its apex is over each pixel
    if (K > 0) {
      const ker = new Float32Array((2 * K + 1) ** 2);
      for (let b = -K; b <= K; b++) for (let a = -K; a <= K; a++) ker[(b + K) * (2 * K + 1) + a + K] = P.tipProfile(Math.hypot(a, b) * px, pr.R, pr.half);
      for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) {
        let best = -1e9;
        for (let b = -K; b <= K; b++) { const row = (j + K + b) * m + i + K, kr = (b + K) * (2 * K + 1) + K; for (let a = -K; a <= K; a++) { const v = raw[row + a] - ker[kr + a]; if (v > best) best = v; } }
        A.H[j * n + i] = best;
      }
    } else A.H.set(A.Ht);
    // channels: trace and retrace of everything this mode records
    this.ch = {};
    for (const c of CHANNELS[S.mode] ?? []) this.ch[c[0]] = [new Float32Array(n * n), new Float32Array(n * n)];
    this.have = new Uint8Array(n);
    this.line = 0; this.up = false; this.frames = 0; this.partial = false; this.t = 0; this.loop = null; this.fvk = 0; this.driftPx = 0;
    this.scope = null; this.warn = null;
    this.stale.grid = 0; this.stale.field = 1; this.stale.tab = 1;
  }
  // what the lift pass (or the electrical sensor) sees: the specimen's source map filtered by the distance to the tip
  fields() {
    const S = this.S, A = this.aux, n = A.n, pr = this.probe, m = S.mode;
    this.fld = null;
    if (m === 'mfm') this.fld = filter2(A.M, n, A.px, (k) => 13000 * k * k * Math.exp(-k * (S.lift + 15)) * (1 - Math.exp(-k * 20)));
    else if (m === 'kpfm' || m === 'efm') {
      const V = new Float32Array(n * n);
      let mean = 0;
      for (let q = 0; q < n * n; q++) {
        const key = MKEYS[A.mi[q]], N = Math.abs(A.dop[q]);
        let phi = MAT[key].phi;
        if (key === 'Si' && N > 0) phi = 4.61 - Math.sign(A.dop[q]) * 0.0259 * Math.log(N / 1e10);
        V[q] = P.AIR_SCREEN * (P.TIP_PHI - phi) + (key === 'PZT' ? 0.12 * Math.tanh(A.pg[q]) : 0);
        mean += V[q];
      }
      mean /= n * n;
      const z = S.lift + pr.R, w = m === 'kpfm' && S.kpfmMode === 'am' ? 0.62 : 0.95; // AM-KPFM also averages over the cone and lever
      const B = filter2(V, n, A.px, (k) => Math.exp(-k * z));
      for (let q = 0; q < n * n; q++) B[q] = w * B[q] + (1 - w) * mean;
      this.fld = B;
    } else if (m === 'scm') {
      const sg = new Float32Array(n * n), s2 = (30 + pr.R) ** 2 / 2;
      for (let q = 0; q < n * n; q++) sg[q] = A.dop[q] ? Math.sign(A.dop[q]) * P.scmSignal(Math.abs(A.dop[q])) : 0;
      this.fld = filter2(sg, n, A.px, (k) => Math.exp(-k * k * s2));
    }
    this.stale.field = 0;
  }
  // per-material constants for the probe on the holder and the settings in use
  tables() {
    const S = this.S, pr = this.probe, fam = fbOf(S), A0 = this.freeAmp, fd = this.drive;
    this.mt = MKEYS.map((key) => {
      if (!this.aux.used[key]) return null;
      const m = MAT[key], Er = P.Ered(m, pr.Et), Fa = P.Fadh(m, pr.R), t = { m, key, Er, Fa, c: (4 / 3) * Er * Math.sqrt(pr.R) };
      if (fam === 'tap') {
        const ck = `${S.probe}:${S.probeSeed}:${key}:${A0.toFixed(2)}:${fd.toFixed(3)}`;
        t.apd = this.cache.get(ck);
        if (!t.apd) { t.apd = apdTable(pr, m, A0, fd); if (this.cache.size > 60) this.cache.clear(); this.cache.set(ck, t.apd); }
      }
      return t;
    });
    this.stale.tab = 0;
  }
  ready() { if (this.stale.grid) this.build(); if (this.stale.field) this.fields(); if (this.stale.tab) this.tables(); }

  // ---------------------------------------------------------------- stage 3: the raster
  update(dt) {
    const S = this.S;
    this.clock += dt;
    if (S.mode === 'setup') { this.version++; return; }
    this.ready();
    if (S.paused) return;
    // lines shown per second: faster scans show faster, compressed so a slow scan is still watchable
    this.acc += dt * 40 * Math.sqrt(S.rate) * S.speed;
    const t0 = typeof performance !== 'undefined' ? performance.now() : 0;
    let did = 0;
    while (this.acc >= 1 && did < 24) {
      this.acc -= 1;
      if (S.mode === 'fv') this.fvStep(); else this.scanLine();
      did++;
      if (typeof performance !== 'undefined' && performance.now() - t0 > 14) { this.acc = Math.min(this.acc, 1); break; }
    }
    if (did) this.version++;
  }
  // one full frame, for scripts and tests
  frame() { this.ready(); const f = this.partial ? 0 : this.frames; let guard = 0; while (this.frames === f && guard++ < 100000) { if (this.S.mode === 'fv') this.fvStep(); else this.scanLine(); } this.version++; }

  scanLine() {
    const S = this.S, A = this.aux, n = A.n, pr = this.probe, pf = S.profile, cal = this.cal, fam = fbOf(S), mode = S.mode, ch = this.ch, real = S.clarity === 'real';
    const j = this.line, row = j * n, opt = this.optics, noiseK = real ? 1 : 0.35;
    const k = pr.k, sR = Math.sqrt(pr.R);
    // settings as the instrument truly applies them
    const A0 = this.freeAmp, Asp = S.rsp * S.a0 * cal.crS, Fset = (mode === 'ssrm' ? S.ssrmF * 1000 : S.setF) * cal.crF;
    const gs = pf.gain ?? 1, Ki = S.igain * KI_GAIN * gs, Kp = S.pgain * KP_GAIN * gs; // the profile's gain scale: this instrument's gain numbers in the twin's
    const tauDet = fam === 'tap' ? P.ampTau(pr.f0, pr.Q) + 4e-5 : fam === 'tr' ? P.ampTau(pr.ft, pr.Q * 2.5) + 4e-5 : fam === 'pft' ? 0.5 / (S.pfFreq * 1e3) : 8e-6;
    const tline = 0.5 / S.rate, dt = Math.min(DT_MAX, 0.35 / Math.max(1, Ki), tline / n / 2), nsub = Math.max(2, Math.round(tline / n / dt)), h = tline / n / nsub;
    const aDet = 1 - Math.exp(-h / tauDet);
    // Z actuator: a damped second-order system, stepped exactly
    const wz = 2 * Math.PI * (pf.closedLoop ? Z_RES.closed : Z_RES.open), zeta = 0.6, wd = wz * Math.sqrt(1 - zeta * zeta), ea = Math.exp(-zeta * wz * h), cz = Math.cos(wd * h), sz = Math.sin(wd * h);
    const f11 = ea * (cz + ((zeta * wz) / wd) * sz), f12 = (ea * sz) / wd, f21 = (-ea * wz * wz * sz) / wd, f22 = ea * (cz - ((zeta * wz) / wd) * sz);
    const detNoise = (fam === 'tap' ? 0.05 : fam === 'tr' ? 0.03 : 0.02) * noiseK / Math.max(0.08, opt.sum);
    const sp = fam === 'tap' ? Asp : fam === 'tr' ? S.rsp * TR_AMP : -Fset / k;
    const engaged = opt.sum > 0.12 && !(fam === 'tap' && A0 < Asp * 1.02);
    // drift shifts where the tip really is, line after line
    if (real) this.driftPx = clamp(this.driftPx + (pf.drift / 60 / S.rate) / A.px, -n / 4, n / 4);
    const dpx = real ? this.driftPx : 0, hyst = pf.closedLoop ? 0 : pf.hyst;
    const Hrow = A.H, mt = this.mt;
    // the surface between two pixels: a gentle slope is a ramp, but a cliff is as steep as the flank of the tip allows
    const tanH = Math.tan(pr.half * P.DEG) / A.px;
    const hAt = (xf) => {
      const xx = clamp(xf + dpx, 0, n - 1), i0 = Math.min(n - 2, xx | 0), a = Hrow[row + i0], d = Hrow[row + i0 + 1] - a, ad = d < 0 ? -d : d, sl = ad / A.px;
      let u = xx - i0;
      if (sl > 0.3) { const w = clamp(1 + (ad * tanH - 1) * P.smooth(0.3, 1, sl), 0.06, 1); u = clamp((u - 0.5) / w + 0.5, 0, 1); }
      return a + d * u;
    };
    let L = this.loop;
    if (!L) {
      // engage: bring the tip down until the loop holds its setpoint over the first pixel
      L = this.loop = { z: hAt(0) + (fam === 'tap' ? Asp : fam === 'tr' ? TR_RANGE * 0.6 : 0), zv: 0, I: 0, sf: sp, inC: fam === 'contact' || fam === 'pft', del: 0.2, F: 0, gap: 0 };
      L.I = L.z;
    }
    const lineNoise = real ? P.gauss() * pf.zNoise * 0.8 : 0;
    const sc = (this.scope = { row: j, n, h: [new Float32Array(n), new Float32Array(n)], e: [new Float32Array(n), new Float32Array(n)], c: [null, null] });
    let osc = 0, off = 0, sat = 0, attr = 0, errAcc = 0, prevErr = 0, ring = 0, flat = 0, calm = 0, defAcc = 0;
    const ivAmp = P.AMPS[S.amp] ?? P.AMPS[10], cond = P.CONDUCTIVE(pr);
    const tiltX = Math.tan(this.spec.tilt[0] * P.DEG) * 1000 * A.fx / n, tiltY = Math.tan(this.spec.tilt[1] * P.DEG) * 1000 * A.fy / n, bow = pf.bow * (S.fov / 100) ** 2 * 2;
    const vj = (j + 0.5) / n - 0.5, measured = !!this.spec.measured; // a measured surface carries its own tilt and bow

    for (let pass = 0; pass < 2; pass++) {
      const dirn = pass === 0 ? 1 : -1;
      for (let s = 0; s < n; s++) {
        const i = pass === 0 ? s : n - 1 - s, u = (i + 0.5) / n;
        // open-loop scanners lag: trace and retrace see the surface shifted against each other
        const xi = i + (hyst ? dirn * -hyst * n * 4 * u * (1 - u) : 0), q = row + clamp(Math.round(xi + dpx), 0, n - 1), T = mt[A.mi[q]];
        let sig = 0, gap = 0, F = 0, zAcc = 0, eAcc = 0, zz = 0, zb = 0, h0 = 0, h1 = 0;
        for (let b = 0; b < nsub; b++) {
          const hs = hAt(xi + (dirn * (b + 0.5 - nsub / 2)) / nsub); // across the pixel's own width, whichever way the tip travels
          gap = L.z - hs; if (b === 0) h0 = hs; h1 = hs;
          if (!engaged) sig = sp;
          else if (fam === 'tap') { const f = apdIdx(T.apd, gap); sig = f < 0 ? A0 : Math.max(0, apdGet(T.apd.A, f, T.apd)); }
          else if (fam === 'tr') { sig = TR_AMP * P.smooth(0, TR_RANGE, gap); F = gap < 0.4 ? T.c * Math.pow(0.4 - Math.min(gap, 0.4), 1.5) : 0; }
          else {
            // static contact: lever deflection d and indentation δ share the piezo travel p = −gap
            const p = -gap, pOff = -T.Fa / k;
            if (!L.inC && p > -0.6) L.inC = true;
            if (L.inC && p < pOff) L.inC = false;
            if (L.inC) {
              let d = Math.max(0, L.del);
              for (let it = 0; it < 3; it++) { const rd = Math.sqrt(d), g = T.c * d * rd - T.Fa - k * (p - d); d = Math.max(0, d - g / (1.5 * T.c * rd + k)); }
              L.del = d; F = k * (p - d);
            } else { F = 0; L.del = 0.05; }
            sig = -F / k;
          }
          L.sf += (sig + (detNoise ? P.gauss() * detNoise : 0) - L.sf) * aDet;
          const err = L.sf - sp;
          L.I -= Ki * err * h;
          const cmd = L.I - Kp * err, e0 = L.z - cmd, v0 = L.zv;
          L.z = cmd + f11 * e0 + f12 * v0; L.zv = f21 * e0 + f22 * v0;
          zAcc += L.z; eAcc += err; zz += L.z * L.z; zb += L.z * b;
        }
        L.gap = gap; L.F = F;
        const err = eAcc / nsub; // each pixel is the average over its dwell time, as the controller samples it
        // ringing of the loop: how much Z moves within one pixel of flat surface
        // (after removing the slope it follows), away from the edges that excite it
        if (Math.abs(h1 - h0) < 0.3) {
          if (++calm > 3) { const mz = zAcc / nsub, cov = zb / nsub - mz * (nsub - 1) / 2; ring += Math.sqrt(Math.max(0, zz / nsub - mz * mz - (cov * cov * 12) / (nsub * nsub - 1))); flat++; }
        } else calm = 0;
        if (err * prevErr < 0) osc++;
        prevErr = err; errAcc += err * err;
        // what the height sensor reports: the actuator position, plus the scanner's background and its noise
        const bg = measured ? 0 : tiltX * (i - n / 2) + tiltY * (j - n / 2) + bow * ((u - 0.5) ** 2 + vj * vj);
        const hgt = (engaged ? zAcc / nsub : 0) / pf.zCal + bg + lineNoise + P.gauss() * pf.zNoise * noiseK;
        ch.height[pass][q0(row, i)] = hgt; sc.h[pass][i] = hgt;
        let c2 = null;
        const put = (name, v) => { ch[name][pass][row + i] = v; };
        // ---- signals of the mode, at the force or gap the loop reached
        if (fam === 'tap') {
          const f = apdIdx(T.apd, gap), ph = engaged ? apdGet(T.apd.ph, f, T.apd) : T.apd.ph0;
          if (ph > 95) attr++;
          if (f < 0) off++;
          const eV = (err * 1000) / pr.invols; // the amplitude error as the photodetector reports it, mV
          sc.e[pass][i] = eV;
          if (ch.error) put('error', eV);
          if (ch.phase) put('phase', ph + P.gauss() * 0.15 * noiseK);
          if (mode === 'harmonix') {
            const Fp = apdGet(T.apd.F, f, T.apd), dm = apdGet(T.apd.d, f, T.apd), Ed = apdGet(T.apd.Ed, f, T.apd), ok = pr.offset ? 1 : 0;
            // the torsional signal carries ~15 harmonics of the tap: enough to rebuild the force pulse on polymers
            const nz = ok ? 0.06 : 3, lim = ok ? clamp(12 / Math.max(T.Er, 0.01), 0.25, 1) : 0.05;
            put('modulus', Math.max(1e-3, T.Er * lim ** 0.5 * (1 / cal.crF) * Math.sqrt(pr.R / cal.R) * (1 + P.gauss() * nz * noiseK * (1 + 0.5 / Math.max(0.2, dm)))));
            put('adhesion', Math.max(0, (T.Fa / cal.crF) * (1 + P.gauss() * nz * noiseK)));
            put('dissipation', Math.max(0, Ed * P.AJ_EV * (1 + P.gauss() * nz * noiseK)));
            put('peak', Math.max(0, (Fp / cal.crF) * (1 + P.gauss() * nz * noiseK)));
          }
        } else if (fam === 'tr') {
          sc.e[pass][i] = err * 20; if (gap > TR_RANGE) off++;
          if (ch.error) put('error', sc.e[pass][i]);
          if (ch.phase) put('phase', 90 - 55 * clamp(T.m.mu * (1 + 3 * T.m.loss) * (1 + T.Fa / 20), 0, 1.2) + P.gauss() * 0.3 * noiseK);
        } else {
          if (!L.inC) off++;
          const eD = fam === 'pft' ? (F - Fset) / cal.crF : (((F - Fset) / k) * 1000) / pr.invols; // nN (PeakForce) or mV (deflection)
          sc.e[pass][i] = eD;
          if (ch.error) put('error', eD);
          const del = L.del, Fn = Math.max(0, F + T.Fa);
          if (ch.lateral) {
            // friction opposes the motion; a slope tilts the normal force sideways in the same sense both ways
            const slope = (Hrow[row + Math.min(n - 1, i + 1)] - Hrow[row + Math.max(0, i - 1)]) / (2 * A.px);
            const stick = A.px < 0.06 ? 0.6 * A.lat[q] : 0;
            put('lateral', dirn * T.m.mu * (1 + 4 * A.edge[q] + stick) * Fn + 0.5 * F * slope + P.gauss() * 0.02 * noiseK * (1 + Fn * 0.01));
          }
          if (fam === 'pft' && ch.modulus) {
            // DMT fit of the retract curve, with the operator's calibration of k, sensitivity and tip radius
            const dTrue = F / k, dMeas = del + dTrue * (1 - 1 / cal.crS) + P.gauss() * 0.06 * noiseK;
            const E = dMeas > 0.03 ? T.Er * (1 / cal.crF) * Math.sqrt(pr.R / cal.R) * Math.pow(del / dMeas, 1.5) : T.Er * 40;
            put('modulus', clamp(E, 1e-3, 1e4)); put('adhesion', Math.max(0, T.Fa / cal.crF + P.gauss() * 0.03 * noiseK));
            put('deformation', Math.max(0, dMeas)); defAcc += del; put('dissipation', Math.max(0, (P.dissipation(del, T.m, T.Er, pr.R) + (0.5 * T.Fa * T.Fa) / k) * P.AJ_EV * (1 + P.gauss() * 0.05 * noiseK)));
          }
          const a = Math.sqrt(pr.R * Math.max(del, 0.02)); // contact radius, nm
          if (mode === 'cafm') { c2 = this.current(T, q, a, S.bias, L.inC || fam === 'tr'); const lim = S.amp * 10; if (Math.abs(c2) >= lim) { sat++; c2 = Math.sign(c2) * lim; } c2 += P.gauss() * ivAmp.noise * noiseK; put('current', c2); }
          if (mode === 'scm') { const v = cond && L.inC ? this.fld[q] * clamp(S.vac / 2, 0.1, 3) * Math.exp(-(((S.bias) / 2.5) ** 2)) : 0; put('dcdv', Math.abs(v) + Math.abs(P.gauss()) * 0.01 * noiseK); put('dcdvphase', Math.abs(v) < 0.012 ? clamp(90 + P.gauss() * 50, 0, 180) : v > 0 ? 0 : 180); }
          if (mode === 'ssrm') put('resistance', Math.log10(this.spreadR(T, q, Math.max(0, F))) + P.gauss() * 0.02 * noiseK);
          if (mode === 'pfm') {
            // the film's piezo response plus an electrostatic background that soft levers pick up
            const d33 = cond && L.inC ? (T.m.d33 ?? 0) * Math.tanh(A.pg[q]) : 0, bgE = cond ? 6 / (1 + k) : 0, re = (d33 + bgE) * S.vac, im = 0.35 * bgE * S.vac;
            put('pfmamp', Math.hypot(re, im) + Math.abs(P.gauss()) * 1.2 * noiseK); put('pfmphase', Math.atan2(im, re) / P.DEG + P.gauss() * (Math.hypot(re, im) < 4 ? 40 : 2) * noiseK);
          }
        }
        if (fam === 'tr' && mode === 'cafm') { let c = this.current(T, q, Math.sqrt(pr.R * 0.05), S.bias, gap < TR_RANGE); const lim = S.amp * 10; if (Math.abs(c) >= lim) { sat++; c = Math.sign(c) * lim; } put('current', c + P.gauss() * ivAmp.noise * noiseK); }
        // ---- lift pass: the tip retraces this line at the lift height with the feedback off
        if (LIFT.includes(mode)) {
          const zl = S.lift + (gap - Asp * 0.9), strike = zl < A0 * 0.25 ? (A0 * 0.25 - zl) * 0.6 : 0, Qk = pr.Q / k;
          if (mode === 'mfm') put('mfm', (pr.coat === 'CoCr' ? -this.fld[q] * (Qk / 71) : 0) - 60 * Qk * (P.HAMAKER * pr.R) / (3 * Math.max(4, S.lift) ** 3) / 71 - strike * 3 + P.gauss() * 0.04 * noiseK * Math.sqrt(71 / Qk));
          else if (mode === 'efm') { const dV = cond ? S.bias - this.fld[q] : 0, ins = MAT[MKEYS[A.mi[q]]].rho === Infinity ? 0.7 : 1; put('efm', -(Qk / 71) * (pr.R / (S.lift + pr.R) ** 2) * 70 * dV * dV * ins - strike * 3 + P.gauss() * 0.04 * noiseK); }
          else put('potential', (cond ? this.fld[q] : 0) + P.gauss() * (cond ? (S.kpfmMode === 'am' ? 0.006 : 0.014) : 0.25) * noiseK + strike * 0.05);
        }
      }
    }
    // friction: half the difference of trace and retrace cancels the slope term
    if (ch.friction) for (let i = 0; i < n; i++) { const f = 0.5 * (ch.lateral[0][row + i] - ch.lateral[1][row + i]); ch.friction[0][row + i] = f; ch.friction[1][row + i] = f; }
    const cur = ch[S.chan] ?? ch.height;
    sc.c = [cur[0].subarray(row, row + n), cur[1].subarray(row, row + n)];
    this.have[j] = 1; this.t += 1 / S.rate;
    // what the operator should notice
    const rmsErr = Math.sqrt(errAcc / (2 * n));
    this.flags = { osc: osc / (2 * n), ring: flat ? ring / flat : 0, off: off / (2 * n), sat: sat / (2 * n), attr: attr / (2 * n), rmsErr, engaged, def: defAcc / (2 * n) };
    this.warn = !engaged ? (opt.sum <= 0.12 ? 'No laser signal on the photodetector: align the laser on the cantilever.' : 'False engage: the free amplitude is below the setpoint. Tune the cantilever or lower the setpoint.')
      : this.flags.ring > Math.max(0.3, 8 * pf.zNoise) ? 'The feedback is oscillating: lower the integral or proportional gain.'
      : this.flags.off > 0.12 ? (fam === 'tap' ? 'The tip is losing the surface (parachuting): lower the setpoint or the scan rate, or raise the gains.' : 'The tip leaves the surface behind edges: raise the setpoint force or the gains, or scan slower.')
      : this.flags.sat > 0.2 ? 'The current amplifier is saturated: choose a less sensitive gain or lower the bias.'
      : this.modeWarn();
    // next line: down the frame, then back up
    this.raster = j / n;
    if (!this.up) { if (j === n - 1) { this.up = true; this.endFrame(); } else this.line++; } else if (j === 0) { this.up = false; this.endFrame(); } else this.line--;
  }
  // a probe or specimen that cannot give this mode its signal
  modeWarn() {
    const S = this.S, pr = this.probe, m = S.mode, used = this.aux.used;
    if (['cafm', 'scm', 'ssrm', 'pfm', 'efm', 'kpfm'].includes(m) && !P.CONDUCTIVE(pr)) return 'This tip is not conductive: mount a metal- or diamond-coated probe for electrical modes.';
    if (m === 'mfm' && pr.coat !== 'CoCr') return 'This tip is not magnetic: the lift pass shows no magnetic contrast. Mount the CoCr-coated probe.';
    if (m === 'harmonix' && !pr.offset) return 'This lever has its tip on the axis: taps do not twist it. HarmoniX needs the offset-tip probe.';
    if (m === 'pfm' && !used.PZT) return 'This specimen is not piezoelectric: only the electrostatic background remains.';
    if (m === 'mfm' && !used.CoCr) return 'This specimen is not magnetic.';
    if (m === 'pft' && this.flags.def < 0.25 && this.flags.off < 0.1) return 'The tip barely indents this surface, so its modulus cannot be measured: use a stiffer lever or a higher peak force.';
    if (m === 'pft' && this.flags.def > 25) return 'The tip sinks deep into the surface: lower the peak force or use a softer lever.';
    if (m === 'ssrm' && S.ssrmF < 2) return 'Low force: the diamond tip is not in intimate contact, so the contact resistance hides the dopants.';
    if (fbOf(S) === 'tap' && this.flags.attr > 0.5) return 'Attractive regime: the tip does not touch. Raise the drive amplitude for repulsive tapping, or keep it for delicate samples.';
    return null;
  }
  // tip–sample current (pA) through whatever is under the tip: metal, doped silicon behind an oxide, or nothing
  current(T, q, a, V, touching) {
    const A = this.aux, pr = this.probe, S = this.S;
    if (!P.CONDUCTIVE(pr) || !touching) return 0;
    const area = Math.PI * a * a, Rtip = pr.coat === 'diamond' ? 1e4 : 2e3, key = T.key;
    let I = 0; // A
    if (A.tox[q] > 0) I = (P.fowlerNordheim(V, A.tox[q]) + P.directTunnel(V, A.tox[q])) * area;
    else if (T.m.rho === Infinity || T.m.rho > 1e6) I = 0;
    else if (key === 'Si' && A.dop[q]) I = V / (P.resistivity(Math.abs(A.dop[q]), A.dop[q] < 0) / (4 * a * 1e-7) + Rtip + 5e7 * Math.exp(-Math.abs(V) / 0.8));
    else I = T.m.oxide ? P.directTunnel(V, T.m.oxide) * area : V / (Rtip + T.m.rho / (4 * a * 1e-7));
    // light from the deflection laser makes carriers in silicon: a photocurrent, unless the lift pass runs dark
    if (S.laserOn && !S.darkLift && (key === 'Si' || A.tox[q] > 0) && A.dop[q]) I -= 0.5e-12 * (1 + 0.3 * Math.tanh(Math.abs(A.dop[q]) / 1e17));
    return I * 1e12;
  }
  // spreading resistance under a hard diamond contact (Ω)
  spreadR(T, q, F) {
    const A = this.aux, pr = this.probe;
    if (!P.CONDUCTIVE(pr)) return 1e12;
    if (T.key !== 'Si' || !A.dop[q]) return T.m.rho === Infinity ? 1e12 : 2e3;
    const a = Math.sqrt(Math.max(F, 1) / (Math.PI * 12)); // plastic contact on silicon, H = 12 GPa
    const Rc = 1e3 * (1 + (2500 / Math.max(F, 50)) ** 5);  // the metallic β-tin pocket forms only above ~2 µN
    return P.resistivity(Math.abs(A.dop[q]), A.dop[q] < 0) / (4 * a * 1e-7) + 1e3 + Rc;
  }

  // ---------------------------------------------------------------- force spectroscopy
  // a force–distance curve at image fraction (u, v): piezo travel, approach and retract force as measured
  forceCurve(u = this.S.curU, v = this.S.curV, npt = 160, o = {}) {
    this.ready();
    const S = this.S, A = this.aux, n = A.n, pr = this.probe, cal = this.cal, q = clamp(Math.floor(v * n), 0, n - 1) * n + clamp(Math.floor(u * n), 0, n - 1);
    const m = MAT[MKEYS[A.mi[q]]], Er = P.Ered(m, pr.Et), Fa = P.Fadh(m, pr.R), trig = (o.trig ?? S.trig) * cal.crF;
    // travel that reaches the trigger force
    const pT = trig / pr.k + P.indent(trig, Er, pr.R, Fa);
    const z0 = -Math.max((o.ramp ?? S.ramp) - pT, 10), z = new Float32Array(npt), app = new Float32Array(npt), ret = new Float32Array(npt), nz = (S.clarity === 'real' ? 1 : 0.3) * (0.02 + 0.012 * pr.k);
    for (let i = 0; i < npt; i++) {
      const p = z0 + ((pT - z0) * i) / (npt - 1);
      z[i] = p; app[i] = P.curveForce(p, pr.k, Er, pr.R, Fa, false) / cal.crF + P.gauss() * nz; ret[i] = P.curveForce(p, pr.k, Er, pr.R, Fa, true, m.loss) / cal.crF + P.gauss() * nz;
    }
    return { z, app, ret, mat: m, Er, Fa, q, trig: o.trig ?? S.trig, k: pr.k, slopeTrue: pr.k / cal.crF };
  }
  // force volume: one curve per grid point, fitted for the contact point, the modulus and the adhesion
  fvStep() {
    const S = this.S, A = this.aux, n = A.n, N = S.fvN, pr = this.probe, cal = this.cal, bs = n / N, noiseK = S.clarity === 'real' ? 1 : 0.35;
    for (let c = 0; c < 2; c++) {
      const kq = this.fvk % (N * N), a = kq % N, b = (kq / N) | 0, i0 = Math.floor((a + 0.5) * bs), j0 = Math.floor((b + 0.5) * bs), q = j0 * n + i0;
      const T = this.mt[A.mi[q]], trig = S.trig * cal.crF, del = P.indent(trig, T.Er, pr.R, T.Fa), dMeas = del + (trig / pr.k) * (1 - 1 / cal.crS) + P.gauss() * 0.05 * noiseK;
      const E = dMeas > 0.03 ? T.Er * (1 / cal.crF) * Math.sqrt(pr.R / cal.R) * Math.pow(del / dMeas, 1.5) : T.Er * 40;
      const vals = { height: A.H[q] / S.profile.zCal + P.gauss() * S.profile.zNoise * noiseK, modulus: clamp(E, 1e-3, 1e4), adhesion: Math.max(0, T.Fa / cal.crF + P.gauss() * 0.04 * noiseK) };
      for (let y = Math.floor(b * bs); y < Math.floor((b + 1) * bs); y++) for (let x = Math.floor(a * bs); x < Math.floor((a + 1) * bs); x++) for (const key in vals) { this.ch[key][0][y * n + x] = vals[key]; this.ch[key][1][y * n + x] = vals[key]; }
      this.fvk++;
      if (a === N - 1) for (let y = Math.floor(b * bs); y < Math.floor((b + 1) * bs); y++) this.have[y] = 1;
      if (this.fvk % (N * N) === 0) this.endFrame();
      this.raster = b / N; this.fvAt = [a, b];
    }
    this.warn = this.modeWarn();
  }

  // ---------------------------------------------------------------- set-up: the cantilever tune and the thermal spectrum
  tune(npt = 240) {
    const p = this.probe, span = Math.max(6 / p.Q, 0.02) * p.f0, f = new Float32Array(npt), amp = new Float32Array(npt), ph = new Float32Array(npt), psd = new Float32Array(npt);
    for (let i = 0; i < npt; i++) { f[i] = p.f0 - span + (2 * span * i) / (npt - 1); const r = P.resonance(f[i], p.f0, p.Q); amp[i] = r.amp * this.S.a0 / 0.95; ph[i] = r.phase; psd[i] = P.thermalPSD(f[i], p.f0, p.Q, p.k); }
    return { f, amp, ph, psd, drive: this.drive, auto: P.tuneFreq(p.f0, p.Q) };
  }
  // the thermal spectrum as recorded (in volts² per kHz, through the true sensitivity), with estimation noise
  thermal(npt = 400, avg = 60) {
    const p = this.probe, span = Math.max(10 / p.Q, 0.04) * p.f0, f = new Float32Array(npt), psd = new Float32Array(npt);
    for (let i = 0; i < npt; i++) { f[i] = p.f0 - span + (2 * span * i) / (npt - 1); psd[i] = (P.thermalPSD(f[i], p.f0, p.Q, p.k) / (p.invols * p.invols)) * (1 + P.gauss() / Math.sqrt(avg)); }
    return { f, psd, units: 'V²/kHz' };
  }
  // I–V at the cursor (C-AFM/TUNA), and the PFM switching loop
  iv(npt = 121) {
    this.ready();
    const S = this.S, A = this.aux, n = A.n, q = clamp(Math.floor(S.curV * n), 0, n - 1) * n + clamp(Math.floor(S.curU * n), 0, n - 1), T = this.mt[A.mi[q]], pr = this.probe;
    const F = S.setF * this.cal.crF, a = Math.sqrt(pr.R * Math.max(0.02, P.indent(F, T.Er, pr.R, T.Fa))), V = new Float32Array(npt), I = new Float32Array(npt), lim = S.amp * 10;
    for (let i = 0; i < npt; i++) { V[i] = -10 + (20 * i) / (npt - 1); I[i] = clamp(this.current(T, q, a, V[i], true), -lim, lim); }
    return { V, I, tox: A.tox[q], mat: T.m.name, area: Math.PI * a * a, q };
  }
  pfmLoop(npt = 100) {
    this.ready();
    const S = this.S, A = this.aux, n = A.n, q = clamp(Math.floor(S.curV * n), 0, n - 1) * n + clamp(Math.floor(S.curU * n), 0, n - 1), m = MAT[MKEYS[A.mi[q]]];
    const V = new Float32Array(2 * npt), amp = new Float32Array(2 * npt), ph = new Float32Array(2 * npt), Vc = m.Vc ?? 99, d = m.d33 ?? 0;
    for (let i = 0; i < 2 * npt; i++) { const up = i < npt, v = up ? -10 + (20 * i) / (npt - 1) : 10 - (20 * (i - npt)) / (npt - 1), pol = Math.tanh(((up ? v - Vc : v + Vc)) / 0.7); V[i] = v; amp[i] = Math.abs(d * pol) * S.vac; ph[i] = pol > 0 ? 0 : 180; }
    return { V, amp, ph, Vc, d33: d };
  }

  // ---------------------------------------------------------------- lithography and manipulation
  // write along a path (µm) with the tip: plough, oxidize, pole a ferroelectric or push particles
  write(pts, kind = this.S.lithoKind) {
    const S = this.S, pr = this.probe, o = {};
    if (!pts || pts.length < 2) throw new Error('draw a path first');
    this.sampleAt(pts[0][0], pts[0][1], o);
    const m = MAT[o.m], s = { kind, spec: S.spec, pts: pts.map((p) => [+p[0].toFixed(5), +p[1].toFixed(5)]) };
    const xs = pts.map((p) => p[0]), ys = pts.map((p) => p[1]), pad = 0.4;
    s.bb = [Math.min(...xs) - pad, Math.min(...ys) - pad, Math.max(...xs) + pad, Math.max(...ys) + pad];
    let done;
    if (kind === 'scratch') {
      // plastic indentation of a spherical tip: depth = (F − F_yield) / (2π R H)
      const F = S.lithoF * 1000, Fy = 0.02 * m.Hd * pr.R * pr.R; s.depth = clamp((F - Fy) / (2 * Math.PI * pr.R * m.Hd), 0, 120); s.w = Math.max(pr.R * 0.6, Math.sqrt(2 * pr.R * Math.max(s.depth, 0.1)));
      if (s.depth < 0.15) throw new Error(`${S.lithoF} µN does not yield ${m.name.toLowerCase()} (hardness ${m.Hd} GPa): raise the force or use the diamond tip`);
      done = `ploughed a groove ${s.depth.toFixed(1)} nm deep and ${(2 * s.w).toFixed(0)} nm wide in ${m.name.toLowerCase()}`;
    } else if (kind === 'oxidize') {
      if (!P.CONDUCTIVE(pr)) throw new Error('local oxidation needs a conductive tip');
      if (!['Si', 'SiO2'].includes(o.m)) throw new Error(`local anodic oxidation grows oxide on silicon, not on ${m.name.toLowerCase()}`);
      const v = Math.abs(S.lithoV); if (v < 4 || S.lithoV > 0) throw new Error('the oxide grows under a negative tip, beyond about −4 V (the water meniscus is the electrolyte)');
      s.height = clamp(0.85 * (v - 3.5), 0, 6); s.w = 22 + 6 * (v - 4);
      done = `grew an oxide line ${s.height.toFixed(1)} nm high and ${(2 * s.w).toFixed(0)} nm wide`;
    } else if (kind === 'pole') {
      if (!P.CONDUCTIVE(pr)) throw new Error('domain writing needs a conductive tip');
      if (o.m !== 'PZT') throw new Error('this specimen is not ferroelectric');
      const v = Math.abs(S.lithoV); if (v < m.Vc) throw new Error(`${v} V is below the coercive voltage (${m.Vc} V): the domains do not switch`);
      s.sign = Math.sign(S.lithoV); s.w = pr.R + 14 * (v - m.Vc);
      done = `wrote ${s.sign > 0 ? 'a downward' : 'an upward'} domain line ${(2 * s.w).toFixed(0)} nm wide`;
    } else if (kind === 'push') {
      if (S.spec !== 'nano') throw new Error('there are no loose particles on this specimen');
      s.reach = pr.R; const moved = pushParticles(this.world.parts, s);
      if (!moved) throw new Error('the path did not meet a particle: start it just behind one');
      done = `pushed ${moved} particle${moved > 1 ? 's' : ''} along the path`;
    } else throw new Error(`unknown lithography ${kind}`);
    S.strokes = [...S.strokes, s];
    this.stale.grid = 1; this.version++;
    return { kind, done, stroke: s };
  }
  // the true values the analyses are checked against
  truth() {
    this.ready();
    const p = this.probe, A = this.aux, n = A.n;
    let s = 0, s2 = 0; for (let q = 0; q < n * n; q++) { s += A.Ht[q]; } s /= n * n; for (let q = 0; q < n * n; q++) s2 += (A.Ht[q] - s) ** 2;
    return { k: p.k, invols: p.invols, R: p.R, f0: p.f0, Q: p.Q, rq_surface: Math.sqrt(s2 / (n * n)) };
  }
}
const q0 = (row, i) => row + i;

// carry the particles a path meets to the end of the segment that met them
export function pushParticles(parts, s) {
  let moved = 0;
  for (let i = 0; i < s.pts.length - 1; i++) {
    const [ax, ay] = s.pts[i], [bx, by] = s.pts[i + 1], vx = bx - ax, vy = by - ay, L = Math.hypot(vx, vy) || 1e-9, ux = vx / L, uy = vy / L;
    for (const p of parts) {
      const t = (p.x - ax) * ux + (p.y - ay) * uy, d = Math.abs((p.x - ax) * -uy + (p.y - ay) * ux) * 1000;
      if (t > -0.01 && t < L && d < p.r + (s.reach ?? 20)) { p.x = bx + ux * (p.r / 1000) * (0.6 + 0.8 * P.hash2(moved, i, 5)); p.y = by + uy * (p.r / 1000) * (0.6 + 0.8 * P.hash2(i, moved, 6)); moved++; }
    }
  }
  return moved;
}
