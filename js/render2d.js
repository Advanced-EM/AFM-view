// What the AFM controller shows: the scan image of one channel, the scope trace of the last line, and the plot
// that belongs to the mode (amplitude–distance curve, force curve, friction loop, I–V, switching loop, tune...).
import * as P from './physics.js';
import { channelDef, fbOf, LIFT } from './modes.js';
import { flatten } from './export.js';
import { TR_AMP, TR_RANGE } from './sim.js';

export const C = { accent: '#6fd6ff', warm: '#ffb45e', text: '#e9edf2', muted: '#8a94a3', dim: '#566070', grid: 'rgba(255,255,255,0.07)', bg: '#06080b', green: '#5fe3a8', red: '#ff5a4f' };
const MONO = '"IBM Plex Mono", ui-monospace, monospace';
const clamp = P.clamp;
if (typeof CanvasRenderingContext2D !== 'undefined') {
  const _arc = CanvasRenderingContext2D.prototype.arc;
  CanvasRenderingContext2D.prototype.arc = function (x, y, r, ...rest) { return _arc.call(this, x, y, Math.max(0, r), ...rest); };
}

function lut(stops) {
  const L = new Uint8ClampedArray(256 * 3);
  for (let i = 0; i < 256; i++) {
    const t = i / 255;
    let k = 0;
    while (k < stops.length - 2 && t > stops[k + 1][0]) k++;
    const [t0, c0] = stops[k], [t1, c1] = stops[k + 1], f = clamp((t - t0) / (t1 - t0), 0, 1);
    for (let j = 0; j < 3; j++) L[i * 3 + j] = c0[j] + (c1[j] - c0[j]) * f;
  }
  return L;
}
export const LUT = {
  gray: lut([[0, [6, 8, 11]], [1, [246, 248, 250]]]),
  // the height palette of scanning probe microscopy: dark brown through orange to pale yellow
  afm: lut([[0, [10, 4, 2]], [0.3, [96, 34, 8]], [0.6, [206, 110, 22]], [0.85, [250, 200, 96]], [1, [255, 250, 226]]]),
  phase: lut([[0, [16, 10, 46]], [0.35, [68, 46, 150]], [0.65, [70, 170, 200]], [1, [236, 250, 236]]]),
  heat: lut([[0, [4, 6, 18]], [0.3, [84, 20, 110]], [0.6, [214, 70, 62]], [0.85, [252, 176, 60]], [1, [252, 250, 200]]]),
  ice: lut([[0, [3, 6, 12]], [0.3, [14, 52, 102]], [0.65, [70, 170, 235]], [1, [236, 250, 255]]]),
};

const offs = new Map();
function off(w, h) {
  const k = w + 'x' + h;
  let o = offs.get(k);
  if (!o) { const c = document.createElement('canvas'); c.width = w; c.height = h; const ctx = c.getContext('2d'); o = { c, ctx, id: ctx.createImageData(w, h) }; offs.set(k, o); }
  return o;
}
export function fit(canvas) {
  const win = canvas.ownerDocument?.defaultView ?? window, dpr = Math.min(2, win.devicePixelRatio || 1);
  const w = Math.max(1, Math.round(canvas.clientWidth * dpr)), h = Math.max(1, Math.round(canvas.clientHeight * dpr));
  if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; }
  const ctx = canvas.getContext('2d');
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  return { ctx, W: w, H: h, dpr };
}
export function font(ctx, px, dpr, weight = 400) { ctx.font = `${weight} ${Math.round(px * dpr)}px ${MONO}`; }
export function label(ctx, text, x, y, dpr, { color = C.text, bg = 'rgba(5,7,10,0.62)', size = 10, align = 'left' } = {}) {
  font(ctx, size, dpr);
  const w = ctx.measureText(text).width, p = 4 * dpr, h = size * dpr + 2 * p;
  const bx = align === 'center' ? x - w / 2 - p : align === 'right' ? x - w - 2 * p : x;
  ctx.fillStyle = bg;
  ctx.beginPath(); ctx.roundRect ? ctx.roundRect(bx, y - h / 2, w + 2 * p, h, 4 * dpr) : ctx.rect(bx, y - h / 2, w + 2 * p, h); ctx.fill();
  ctx.fillStyle = color; ctx.textBaseline = 'middle'; ctx.textAlign = 'left';
  ctx.fillText(text, bx + p, y + 0.5 * dpr);
}
export const fmtLen = (um) => (um >= 1000 ? `${+(um / 1000).toFixed(2)} mm` : um >= 1 ? `${+um.toFixed(um < 10 ? 2 : 0)} µm` : `${+(um * 1000).toFixed(um < 0.01 ? 1 : 0)} nm`);
// three significant figures, without exponent noise
export const num = (v) => { if (!isFinite(v)) return '—'; const a = Math.abs(v); return a === 0 ? '0' : a >= 1e5 || a < 1e-3 ? v.toExponential(1) : a >= 100 ? v.toFixed(0) : a >= 10 ? v.toFixed(1) : a >= 1 ? v.toFixed(2) : v.toFixed(3); };
function scaleBar(ctx, W, H, fov, dpr) {
  const target = fov * 0.25, e = Math.pow(10, Math.floor(Math.log10(target)));
  const L = [1, 2, 5].map((k) => k * e).filter((v) => v <= target).pop() || e;
  const px = (L / fov) * W, x = 12 * dpr, y = H - 14 * dpr;
  ctx.fillStyle = 'rgba(255,255,255,0.92)'; ctx.fillRect(x, y, px, 3 * dpr);
  font(ctx, 10, dpr, 500); ctx.textAlign = 'center'; ctx.textBaseline = 'bottom';
  ctx.fillText(fmtLen(L), x + px / 2, y - 3 * dpr); ctx.textAlign = 'left';
}
export const layout = {};

// how a channel is shown: the values after flattening and scaling, and how to label the colour bar
const SLOG0 = 0.1;
function shown(sim, S) {
  const def = channelDef(S.mode, S.chan), id = def[0], n = sim.aux.n, src = sim.ch[id][S.dir === 'retrace' ? 1 : 0], scale = def[4];
  let arr = src, back = (v) => v;
  if (id === 'height') arr = flatten(src, n, S.flatten, sim.have);
  else if (scale === 'log') { arr = Float32Array.from(src, (v) => Math.log10(Math.max(v, 1e-6))); back = (v) => 10 ** v; }
  else if (scale === 'slog') { arr = Float32Array.from(src, (v) => Math.sign(v) * Math.log10(1 + Math.abs(v) / SLOG0)); back = (v) => Math.sign(v) * SLOG0 * (10 ** Math.abs(v) - 1); }
  // range from the lines scanned so far
  const samp = []; const step = Math.max(1, Math.floor((n * n) / 6000));
  for (let q = 0; q < n * n; q += step) if (sim.have[(q / n) | 0]) samp.push(arr[q]);
  samp.sort((a, b) => a - b);
  let lo = samp[Math.floor(0.004 * (samp.length - 1))] ?? 0, hi = samp[Math.floor(0.996 * (samp.length - 1))] ?? 1;
  if (scale === 'sym') { const md = samp[samp.length >> 1] ?? 0, a = Math.max(Math.abs(hi - md), Math.abs(lo - md), 1e-6); lo = md - a; hi = md + a; }
  if (id === 'pfmphase' || id === 'dcdvphase') { lo = -20; hi = 200; }
  if (hi - lo < 1e-9) hi = lo + 1e-9;
  return { def, id, n, arr, lo, hi, back, unit: id === 'error' && fbOf(S) === 'pft' ? 'nN' : def[2] };
}

export function draw(sim, S, mainCv, secCv) {
  const m = fit(mainCv), s = fit(secCv);
  m.ctx.fillStyle = C.bg; m.ctx.fillRect(0, 0, m.W, m.H);
  s.ctx.fillStyle = C.bg; s.ctx.fillRect(0, 0, s.W, s.H);
  for (const k of Object.keys(layout)) delete layout[k];
  if (S.mode === 'setup') { drawAlign(sim, S, m); drawTune(sim, S, s); return; }
  if (!sim.ch || !sim.aux) return;
  const sh = shown(sim, S);
  drawImage(sim, S, m, sh);
  const top = Math.round(s.H * 0.44);
  drawScope(sim, S, s, sh, [0, 0, s.W, top]);
  s.ctx.fillStyle = C.grid; s.ctx.fillRect(10 * s.dpr, top, s.W - 20 * s.dpr, 1);
  drawModePlot(sim, S, s, [0, top + 2 * s.dpr, s.W, s.H - top - 2 * s.dpr]);
}

// ------------------------------------------------------------------ the scan image
function drawImage(sim, S, m, sh) {
  const { ctx, W, H, dpr } = m, { n, arr, lo, hi } = sh, L = LUT[sh.def[3]] ?? LUT.gray, { c, ctx: oc, id } = off(n, n), d = id.data, span = hi - lo;
  for (let j = 0; j < n; j++) {
    const have = sim.have[j];
    for (let i = 0; i < n; i++) {
      const p = (j * n + i) * 4;
      if (!have) { d[p] = 9; d[p + 1] = 11; d[p + 2] = 15; d[p + 3] = 255; continue; }
      const k = (clamp((arr[j * n + i] - lo) / span, 0, 1) * 255) | 0;
      d[p] = L[k * 3]; d[p + 1] = L[k * 3 + 1]; d[p + 2] = L[k * 3 + 2]; d[p + 3] = 255;
    }
  }
  oc.putImageData(id, 0, 0);
  ctx.imageSmoothingEnabled = n < W / 3 ? false : true; ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(c, 0, 0, n, n, 0, 0, W, H);
  layout.img = { n };
  // the line being scanned
  if (!S.paused && sim.flags?.engaged !== false) {
    const y = S.mode === 'fv' ? ((sim.fvAt?.[1] ?? 0) + 0.5) / S.fvN * H : ((sim.line + 0.5) / n) * H;
    ctx.fillStyle = 'rgba(111,214,255,0.75)'; ctx.fillRect(0, y - 0.5 * dpr, W, 1 * dpr);
    ctx.beginPath(); ctx.moveTo(0, y - 4 * dpr); ctx.lineTo(6 * dpr, y); ctx.lineTo(0, y + 4 * dpr); ctx.fill();
  }
  // cursor: where the point spectroscopy is taken
  if (['fv', 'cafm', 'pfm', 'pft', 'contact'].includes(S.mode)) {
    const x = S.curU * W, y = S.curV * H, r = 7 * dpr;
    ctx.strokeStyle = 'rgba(255,255,255,0.9)'; ctx.lineWidth = 1.2 * dpr;
    ctx.beginPath(); ctx.moveTo(x - r, y); ctx.lineTo(x - 2 * dpr, y); ctx.moveTo(x + 2 * dpr, y); ctx.lineTo(x + r, y); ctx.moveTo(x, y - r); ctx.lineTo(x, y - 2 * dpr); ctx.moveTo(x, y + 2 * dpr); ctx.lineTo(x, y + r); ctx.stroke();
  }
  // lithography: the path drawn and not yet written
  if (S.mode === 'litho' && S.path?.length) {
    ctx.strokeStyle = C.accent; ctx.lineWidth = 2 * dpr; ctx.setLineDash([5 * dpr, 4 * dpr]); ctx.beginPath();
    S.path.forEach(([x, y], k) => { const X = ((x - S.cx) / S.fov + 0.5) * W, Y = (0.5 - (y - S.cy) / S.fov) * H; if (k) ctx.lineTo(X, Y); else ctx.moveTo(X, Y); });
    ctx.stroke(); ctx.setLineDash([]);
    const [x0, y0] = S.path[0]; ctx.fillStyle = C.accent; ctx.beginPath(); ctx.arc(((x0 - S.cx) / S.fov + 0.5) * W, (0.5 - (y0 - S.cy) / S.fov) * H, 3.5 * dpr, 0, 7); ctx.fill();
  }
  // colour bar with the range it spans
  const bw = 9 * dpr, bx = W - bw - 8 * dpr, by = 30 * dpr, bh = H - 60 * dpr;
  for (let y = 0; y < bh; y++) { const k = (255 * (1 - y / bh)) | 0; ctx.fillStyle = `rgb(${L[k * 3]},${L[k * 3 + 1]},${L[k * 3 + 2]})`; ctx.fillRect(bx, by + y, bw, 1.5); }
  ctx.strokeStyle = 'rgba(255,255,255,0.35)'; ctx.lineWidth = 1; ctx.strokeRect(bx - 0.5, by - 0.5, bw + 1, bh + 1);
  const zero = sh.id === 'height' ? lo : 0, top = sh.back(hi) - (sh.id === 'height' ? zero : 0), bot = sh.back(lo) - (sh.id === 'height' ? zero : 0);
  label(ctx, `${num(top)} ${sh.unit}`, W - 6 * dpr, by - 13 * dpr, dpr, { align: 'right', size: 9 });
  label(ctx, `${num(bot)} ${sh.unit}`, W - 6 * dpr, by + bh + 13 * dpr, dpr, { align: 'right', size: 9 });
  label(ctx, `${sh.def[1]} · ${S.dir}`, 8 * dpr, 14 * dpr, dpr, { size: 10 });
  scaleBar(ctx, W, H, S.fov, dpr);
  if (sim.warn) {
    font(ctx, 10, dpr); const words = sim.warn.split(' '), lines = []; let cur = '';
    for (const w of words) { if (ctx.measureText(cur + ' ' + w).width > W * 0.62) { lines.push(cur); cur = w; } else cur = cur ? cur + ' ' + w : w; }
    lines.push(cur);
    lines.forEach((t, k) => label(ctx, t, W / 2, H - (18 + 15 * (lines.length - 1 - k)) * dpr - 16 * dpr, dpr, { color: C.warm, align: 'center', bg: 'rgba(5,7,10,0.8)' }));
  }
}

// ------------------------------------------------------------------ plots
const nice = (lo, hi, k = 4) => { const span = hi - lo || 1, e = 10 ** Math.floor(Math.log10(span / k)), st = [1, 2, 5, 10].map((x) => x * e).find((x) => span / x <= k) || e; const out = []; for (let v = Math.ceil(lo / st) * st; v <= hi + st * 1e-6; v += st) out.push(+v.toPrecision(12)); return out; };
// a framed plot: series = [{ x, y, color, dash, width, y2 }] in data units; returns the mapping for overlays
function plot(q, dpr, R, o) {
  const [X, Y, W, H] = R, padL = 44 * dpr, padR = (o.y2r ? 40 : 12) * dpr, padT = 20 * dpr, padB = 26 * dpr, x0 = X + padL, y0 = Y + padT, w = W - padL - padR, h = H - padT - padB;
  const [xa, xb] = o.xr, [ya, yb] = o.yr, mx = (v) => x0 + ((v - xa) / (xb - xa)) * w, my = (v) => y0 + h - ((v - ya) / (yb - ya)) * h, my2 = o.y2r ? (v) => y0 + h - ((v - o.y2r[0]) / (o.y2r[1] - o.y2r[0])) * h : null;
  q.strokeStyle = C.grid; q.lineWidth = 1 * dpr; q.strokeRect(x0, y0, w, h);
  font(q, 9, dpr); q.fillStyle = C.muted; q.textBaseline = 'top'; q.textAlign = 'center';
  for (const v of nice(xa, xb, 5)) { const x = mx(v); q.fillText(o.xfmt ? o.xfmt(v) : num(v), x, y0 + h + 4 * dpr); q.fillStyle = C.grid; q.fillRect(x, y0, 1, h); q.fillStyle = C.muted; }
  q.textAlign = 'right'; q.textBaseline = 'middle';
  for (const v of nice(ya, yb, 4)) { const y = my(v); q.fillText(o.yfmt ? o.yfmt(v) : num(v), x0 - 4 * dpr, y); q.fillStyle = C.grid; q.fillRect(x0, y, w, 1); q.fillStyle = C.muted; }
  if (o.y2r) { q.textAlign = 'left'; q.fillStyle = C.warm; for (const v of nice(o.y2r[0], o.y2r[1], 4)) q.fillText(num(v), x0 + w + 4 * dpr, my2(v)); }
  q.textAlign = 'center'; q.textBaseline = 'bottom'; q.fillStyle = C.dim;
  if (o.xlab) q.fillText(o.xlab, x0 + w / 2, Y + H - 1 * dpr);
  q.textAlign = 'left'; q.textBaseline = 'top'; q.fillStyle = C.muted;
  if (o.title) { font(q, 9, dpr, 500); q.fillText(o.title.toUpperCase(), X + 10 * dpr, Y + 5 * dpr); }
  q.save(); q.beginPath(); q.rect(x0, y0, w, h); q.clip();
  for (const s of o.series) {
    const f = s.y2 ? my2 : my;
    q.strokeStyle = s.color ?? C.accent; q.lineWidth = (s.width ?? 1.4) * dpr; q.setLineDash(s.dash ? s.dash.map((v) => v * dpr) : []);
    q.beginPath(); let pen = false;
    for (let i = 0; i < s.x.length; i++) { const yv = s.y[i]; if (!isFinite(yv)) { pen = false; continue; } const px = mx(s.x[i]), py = f(yv); if (pen) q.lineTo(px, py); else { q.moveTo(px, py); pen = true; } }
    q.stroke();
  }
  q.setLineDash([]); q.restore();
  // legend
  let lx = X + W - padR; font(q, 9, dpr); q.textBaseline = 'top'; q.textAlign = 'right';
  for (const s of [...o.series].reverse()) { if (!s.name) continue; q.fillStyle = s.color ?? C.accent; q.fillText(s.name, lx, Y + 5 * dpr); lx -= q.measureText(s.name).width + 12 * dpr; }
  q.textAlign = 'left';
  return { mx, my, my2, x0, y0, w, h };
}
const span = (arrs, pad = 0.08, min = 1e-9) => { let lo = 1e30, hi = -1e30; for (const a of arrs) for (const v of a) { if (!isFinite(v)) continue; if (v < lo) lo = v; if (v > hi) hi = v; } if (lo > hi) { lo = 0; hi = 1; } const d = Math.max(hi - lo, min); return [lo - d * pad, hi + d * pad]; };
const ramp = (n, a, b) => Float32Array.from({ length: n }, (_, i) => a + ((b - a) * i) / (n - 1));
const dot = (q, x, y, dpr, color = C.text) => { q.fillStyle = color; q.beginPath(); q.arc(x, y, 3.2 * dpr, 0, 7); q.fill(); };
const hline = (q, pl, y, color, dpr) => { q.strokeStyle = color; q.lineWidth = 1 * dpr; q.setLineDash([4 * dpr, 4 * dpr]); q.beginPath(); q.moveTo(pl.x0, pl.my(y)); q.lineTo(pl.x0 + pl.w, pl.my(y)); q.stroke(); q.setLineDash([]); };
const vline = (q, pl, x, color, dpr, dash = true) => { q.strokeStyle = color; q.lineWidth = 1 * dpr; q.setLineDash(dash ? [4 * dpr, 4 * dpr] : []); q.beginPath(); q.moveTo(pl.mx(x), pl.y0); q.lineTo(pl.mx(x), pl.y0 + pl.h); q.stroke(); q.setLineDash([]); };

// the scope: trace and retrace of the last line, as the controller's line display
function drawScope(sim, S, s, sh, R) {
  const { ctx: q, dpr } = s, sc = sim.scope;
  if (!sc || S.mode === 'fv') { font(q, 9, dpr, 500); q.fillStyle = C.muted; q.fillText(S.mode === 'fv' ? 'FORCE VOLUME · ONE CURVE PER POINT' : 'SCOPE · WAITING FOR A LINE', R[0] + 10 * dpr, R[1] + 14 * dpr); if (S.mode !== 'fv') return; }
  if (S.mode === 'fv') {
    // progress and the histogram of the modulus so far
    const E = sim.ch.modulus[0], n = sim.aux.n, bins = new Float32Array(48), x = ramp(48, -2.5, 3);
    for (let k = 0; k < n * n; k += 7) if (sim.have[(k / n) | 0]) { const b = Math.floor(((Math.log10(Math.max(E[k], 1e-4)) + 2.5) / 5.5) * 48); if (b >= 0 && b < 48) bins[b]++; }
    plot(q, dpr, R, { title: 'Modulus histogram', xr: [-2.5, 3], yr: span([bins], 0.05, 1), xfmt: (v) => `${num(10 ** v)}`, xlab: 'DMT modulus (GPa)', yfmt: () => '', series: [{ x, y: bins, color: C.warm }] });
    return;
  }
  const n = sc.n, x = ramp(n, 0, S.fov), id = sh.id, tr = Float32Array.from(sc.c[0]), rt = Float32Array.from(sc.c[1]);
  if (id === 'height' && S.flatten !== 'raw') { // remove the line's own tilt (fit to the trace)
    let sx = 0, sy = 0, sxx = 0, sxy = 0; for (let i = 0; i < n; i++) { sx += i; sy += tr[i]; sxx += i * i; sxy += i * tr[i]; }
    const b = (n * sxy - sx * sy) / (n * sxx - sx * sx), a = (sy - b * sx) / n; for (let i = 0; i < n; i++) { tr[i] -= a + b * i; rt[i] -= a + b * i; }
  }
  const log = sh.def[4] === 'log';
  if (log) for (let i = 0; i < n; i++) { tr[i] = Math.log10(Math.max(tr[i], 1e-6)); rt[i] = Math.log10(Math.max(rt[i], 1e-6)); }
  plot(q, dpr, R, { title: `Line ${sc.row + 1} · ${sh.def[1]} (${sh.unit})`, xr: [0, S.fov], yr: span([tr, rt], 0.1, id === 'height' ? 0.5 : 1e-6), xfmt: (v) => fmtLen(v), yfmt: log ? (v) => num(10 ** v) : undefined,
    series: [{ x, y: rt, color: C.warm, name: 'retrace', width: 1.1 }, { x, y: tr, color: C.accent, name: 'trace' }] });
}

// the plot that belongs to the mode
function drawModePlot(sim, S, s, R) {
  const { ctx: q, dpr } = s, fam = fbOf(S), m = S.mode, pr = sim.probe, cal = sim.cal, A = sim.aux, n = A.n;
  const qc = clamp(Math.floor(S.curV * n), 0, n - 1) * n + clamp(Math.floor(S.curU * n), 0, n - 1), Tc = sim.mt?.[A.mi[qc]];
  if (LIFT.includes(m) && sim.scope) {
    // the two passes: the surface (first pass) and the same line again, lifted, with the feedback off
    const sc = sim.scope, x = ramp(sc.n, 0, S.fov), h = Float32Array.from(sc.h[0]); let b = (h[sc.n - 1] - h[0]) / (sc.n - 1); for (let i = sc.n - 1; i >= 0; i--) h[i] -= h[0] + b * i;
    const lift = Float32Array.from(h, (v) => v + S.lift), sig = sc.c[0], [lo, hi] = span([h, lift], 0.15, 5);
    const pl = plot(q, dpr, R, { title: `Lift pass at ${S.lift} nm`, xr: [0, S.fov], yr: [lo, hi], y2r: span([sig], 0.2, 1e-6), xfmt: (v) => fmtLen(v), xlab: 'height (nm) and the lift-pass signal',
      series: [{ x, y: h, color: C.muted, name: 'surface' }, { x, y: lift, color: C.accent, dash: [5, 3], name: 'lift path' }, { x, y: sig, color: C.warm, y2: true, name: channelDef(m, S.chan)[0] === 'height' ? '' : 'signal' }] });
    void pl; return;
  }
  if (fam === 'tap') {
    const T = (Tc ?? sim.mt?.find((t) => t?.apd))?.apd;
    if (!T) return;
    const g = Array.from(T.gap), pl = plot(q, dpr, R, { title: `Amplitude and phase against distance · ${(Tc ?? sim.mt.find(Boolean)).m.name}`, xr: [0, T.gmax], yr: [0, T.A0 * 1.12], y2r: [0, 110], xlab: 'mean tip–sample distance (nm)',
      series: [{ x: g, y: T.A, color: C.accent, name: 'amplitude (nm)' }, { x: g, y: T.ph, color: C.warm, y2: true, name: 'phase (°)' }] });
    const Asp = S.rsp * S.a0 * cal.crS; hline(q, pl, Asp, 'rgba(255,255,255,0.5)', dpr);
    let gi = 0; for (let i = 0; i < T.n; i++) if (T.A[i] >= Asp) gi = i;
    dot(q, pl.mx(T.gap[gi]), pl.my(Asp), dpr); label(q, `setpoint ${Math.round(S.rsp * 100)} %`, pl.x0 + 6 * dpr, pl.my(Asp) - 9 * dpr, dpr, { size: 9, color: C.muted, bg: 'rgba(0,0,0,0)' });
    return;
  }
  if (fam === 'tr') {
    const g = ramp(80, 0, TR_RANGE * 1.6), a = Float32Array.from(g, (v) => TR_AMP * P.smooth(0, TR_RANGE, v));
    const pl = plot(q, dpr, R, { title: 'Torsional amplitude against distance', xr: [0, TR_RANGE * 1.6], yr: [0, TR_AMP * 1.1], xlab: 'tip–sample distance (nm)', series: [{ x: g, y: a, color: C.accent, name: 'TR amplitude' }] });
    hline(q, pl, S.rsp * TR_AMP, 'rgba(255,255,255,0.5)', dpr); return;
  }
  if (m === 'lfm' && sim.scope) {
    const r = sim.line * n, x = ramp(n, 0, S.fov), row = Math.min(n - 1, sim.scope.row) * n, tr = sim.ch.lateral[0].subarray(row, row + n), rt = sim.ch.lateral[1].subarray(row, row + n);
    void r; plot(q, dpr, R, { title: 'Friction loop · lateral force, trace and retrace', xr: [0, S.fov], yr: span([tr, rt], 0.15, 0.05), xfmt: (v) => fmtLen(v), xlab: 'half the gap between them is the friction force (nN)',
      series: [{ x, y: rt, color: C.warm, name: 'retrace' }, { x, y: tr, color: C.accent, name: 'trace' }] });
    return;
  }
  if (m === 'cafm') {
    const c = sim.iv(), lim = S.amp * 10, y = Float32Array.from(c.I, (v) => Math.sign(v) * Math.log10(1 + Math.abs(v) / SLOG0)), top = Math.log10(1 + lim / SLOG0);
    const pl = plot(q, dpr, R, { title: `I–V at the cursor · ${c.tox > 0 ? `${c.tox.toFixed(2)} nm oxide` : c.mat}`, xr: [-10, 10], yr: [-top * 1.05, top * 1.05], xlab: 'sample bias (V)', yfmt: (v) => num(Math.sign(v) * SLOG0 * (10 ** Math.abs(v) - 1)), series: [{ x: c.V, y, color: C.accent, name: 'current (pA)' }] });
    vline(q, pl, S.bias, 'rgba(255,255,255,0.5)', dpr); return;
  }
  if (m === 'pfm') {
    const c = sim.pfmLoop(), k = c.V.length / 2;
    const pl = plot(q, dpr, R, { title: 'Switching loop at the cursor', xr: [-10, 10], yr: [0, Math.max(10, c.d33 * S.vac * 1.15)], y2r: [-20, 200], xlab: 'DC bias on the tip (V)',
      series: [{ x: c.V.subarray(0, k), y: c.amp.subarray(0, k), color: C.accent, name: 'amplitude (pm)' }, { x: c.V.subarray(k), y: c.amp.subarray(k), color: C.accent, dash: [4, 3] }, { x: c.V.subarray(0, k), y: c.ph.subarray(0, k), color: C.warm, y2: true, name: 'phase (°)' }, { x: c.V.subarray(k), y: c.ph.subarray(k), color: C.warm, y2: true, dash: [4, 3] }] });
    void pl; return;
  }
  if (m === 'scm' || m === 'ssrm') {
    // the calibration curve of the mode: signal against carrier concentration
    const N = ramp(60, 14.5, 20.5), F = S.ssrmF * 1000 * cal.crF, a = Math.sqrt(Math.max(F, 1) / (Math.PI * 12));
    const yn = Float32Array.from(N, (e) => (m === 'scm' ? P.scmSignal(10 ** e) : Math.log10(P.resistivity(10 ** e, false) / (4 * a * 1e-7) + 2e3))), yp = Float32Array.from(N, (e) => (m === 'scm' ? -P.scmSignal(10 ** e) : Math.log10(P.resistivity(10 ** e, true) / (4 * a * 1e-7) + 2e3)));
    plot(q, dpr, R, { title: m === 'scm' ? 'dC/dV against doping' : 'Spreading resistance against doping', xr: [14.5, 20.5], yr: span([yn, yp], 0.1), xfmt: (v) => `1e${v}`, xlab: 'carrier concentration (cm⁻³)', yfmt: m === 'ssrm' ? (v) => `1e${num(v)}` : undefined,
      series: [{ x: N, y: yp, color: C.warm, name: 'p-type' }, { x: N, y: yn, color: C.accent, name: 'n-type' }] });
    return;
  }
  // contact, PeakForce, force volume: the force–distance curve at the cursor
  const pft = m === 'pft', c = sim.forceCurve(S.curU, S.curV, 140, pft ? { trig: S.setF, ramp: S.pfAmp } : m === 'fv' ? {} : { trig: Math.max(S.setF * 3, 5), ramp: 60 });
  const pl = plot(q, dpr, R, { title: `Force curve at the cursor · ${c.mat.name}`, xr: [c.z[0], c.z[c.z.length - 1] + 1], yr: span([c.app, c.ret], 0.12, 0.5), xlab: 'Z piezo travel past contact (nm)', series: [{ x: c.z, y: c.ret, color: C.warm, name: 'retract' }, { x: c.z, y: c.app, color: C.accent, name: 'approach (nN)' }] });
  if (!pft && m !== 'fv') hline(q, pl, S.setF, 'rgba(255,255,255,0.5)', dpr);
  hline(q, pl, 0, 'rgba(255,255,255,0.18)', dpr);
}

// ------------------------------------------------------------------ set-up: laser, photodetector, tune
function drawAlign(sim, S, m) {
  const { ctx: q, W, H, dpr } = m, o = sim.optics, pr = sim.probe;
  // camera view from above: the chip, the lever and the laser spot
  const cy = H * 0.27, x0 = W * 0.2, Lw = W * 0.5, wd = H * 0.055;
  font(q, 9, dpr, 500); q.fillStyle = C.muted; q.fillText('CAMERA · LASER ON THE CANTILEVER', 10 * dpr, 14 * dpr);
  q.fillStyle = '#1b222c'; q.fillRect(0, cy - H * 0.16, x0, H * 0.32);
  q.fillStyle = pr.coat === 'none' ? '#8f9aa8' : pr.coat === 'diamond' ? '#6f7f8a' : '#c8b98a';
  if (pr.k < 1) { q.beginPath(); q.moveTo(x0, cy - wd * 2.2); q.lineTo(x0 + Lw, cy - wd * 0.3); q.lineTo(x0 + Lw, cy + wd * 0.3); q.lineTo(x0, cy + wd * 2.2); q.lineTo(x0, cy + wd * 1.2); q.lineTo(x0 + Lw * 0.8, cy); q.lineTo(x0, cy - wd * 1.2); q.fill(); }
  else { q.beginPath(); q.moveTo(x0, cy - wd); q.lineTo(x0 + Lw * 0.93, cy - wd); q.lineTo(x0 + Lw, cy); q.lineTo(x0 + Lw * 0.93, cy + wd); q.lineTo(x0, cy + wd); q.fill(); }
  // the spot: centred near the free end when the knobs read true
  const sx = x0 + Lw * (0.86 + 0.42 * o.lx), sy = cy + wd * 3.2 * o.ly, g = q.createRadialGradient(sx, sy, 0, sx, sy, 22 * dpr);
  g.addColorStop(0, `rgba(255,90,70,${S.laserOn ? 0.95 : 0})`); g.addColorStop(0.35, `rgba(255,60,50,${S.laserOn ? 0.5 : 0})`); g.addColorStop(1, 'rgba(255,40,40,0)');
  q.fillStyle = g; q.beginPath(); q.arc(sx, sy, 22 * dpr, 0, 7); q.fill();
  layout.cam = { x0, Lw, cy, wd };
  // quadrant photodetector
  const R = Math.min(W * 0.24, H * 0.2), px = W * 0.3, py = H * 0.72;
  q.fillStyle = C.muted; q.fillText('PHOTODETECTOR', 10 * dpr, H * 0.47);
  q.fillStyle = '#10151c'; q.beginPath(); q.arc(px, py, R, 0, 7); q.fill();
  q.strokeStyle = 'rgba(255,255,255,0.25)'; q.lineWidth = 1 * dpr; q.beginPath(); q.arc(px, py, R, 0, 7); q.moveTo(px - R, py); q.lineTo(px + R, py); q.moveTo(px, py - R); q.lineTo(px, py + R); q.stroke();
  const dx = px + (o.horz / 10) * R * 0.9, dy = py - (o.vert / 10) * R * 0.9, on = S.laserOn ? o.sum : 0, g2 = q.createRadialGradient(dx, dy, 0, dx, dy, R * 0.42);
  g2.addColorStop(0, `rgba(255,96,80,${0.15 + 0.85 * on})`); g2.addColorStop(1, 'rgba(255,60,50,0)');
  q.save(); q.beginPath(); q.arc(px, py, R, 0, 7); q.clip(); q.fillStyle = g2; q.beginPath(); q.arc(dx, dy, R * 0.42, 0, 7); q.fill(); q.restore();
  layout.quad = { px, py, R };
  // meters
  const mx = W * 0.6, bar = (y, name, v, lo, hi, good) => {
    font(q, 9, dpr); q.fillStyle = C.muted; q.textBaseline = 'middle'; q.fillText(name, mx, y - 10 * dpr);
    const w = W * 0.34; q.fillStyle = 'rgba(255,255,255,0.08)'; q.fillRect(mx, y, w, 6 * dpr);
    const t = clamp((v - lo) / (hi - lo), 0, 1); q.fillStyle = good ? C.green : C.warm;
    if (lo < 0) { const z = (0 - lo) / (hi - lo); q.fillRect(mx + Math.min(z, t) * w, y, Math.abs(t - z) * w, 6 * dpr); q.fillStyle = 'rgba(255,255,255,0.5)'; q.fillRect(mx + z * w, y - 2 * dpr, 1 * dpr, 10 * dpr); } else q.fillRect(mx, y, t * w, 6 * dpr);
    q.fillStyle = C.text; q.textAlign = 'right'; q.fillText(`${v.toFixed(2)} V`, mx + w, y - 10 * dpr); q.textAlign = 'left';
  };
  bar(H * 0.6, 'SUM', on * 6.2, 0, 6.5, on > 0.9); bar(H * 0.72, 'VERTICAL DEFLECTION', o.vert, -10, 10, Math.abs(o.vert) < 0.5); bar(H * 0.84, 'HORIZONTAL DEFLECTION', o.horz, -10, 10, Math.abs(o.horz) < 0.5);
  label(q, on > 0.9 && Math.abs(o.vert) < 0.5 && Math.abs(o.horz) < 0.5 ? 'aligned' : on < 0.12 ? 'no signal: find the lever with the laser knobs' : on <= 0.9 ? 'maximise the sum with the laser knobs' : 'centre the spot with the detector knobs', W / 2, H - 14 * dpr, dpr, { align: 'center', color: on > 0.9 && Math.abs(o.vert) < 0.5 && Math.abs(o.horz) < 0.5 ? C.green : C.warm });
}
function drawTune(sim, S, s) {
  const { ctx: q, W, H, dpr } = s, t = sim.tune(), th = sim.thermal(300, 40), top = Math.round(H * 0.55), drv = sim.drive, pr = sim.probe;
  const pl = plot(q, dpr, [0, 0, W, top], { title: 'Cantilever tune · click to set the drive', xr: [t.f[0], t.f[t.f.length - 1]], yr: [0, Math.max(...t.amp) * 1.12], y2r: [0, 180], xlab: 'drive frequency (kHz)',
    series: [{ x: t.f, y: t.amp, color: C.accent, name: 'amplitude (nm)' }, { x: t.f, y: t.ph, color: C.warm, y2: true, name: 'phase (°)' }] });
  vline(q, pl, t.auto, 'rgba(95,227,168,0.55)', dpr); vline(q, pl, drv, 'rgba(255,255,255,0.85)', dpr, false);
  label(q, `${drv.toFixed(2)} kHz`, pl.mx(drv) + 4 * dpr, pl.y0 + 10 * dpr, dpr, { size: 9 });
  layout.tune = { x0: pl.x0, w: pl.w, f0: t.f[0], f1: t.f[t.f.length - 1], y1: top };
  const y = Float32Array.from(th.psd, (v) => Math.log10(Math.max(v, 1e-16)));
  plot(q, dpr, [0, top, W, H - top], { title: `Thermal noise · ${pr.short}`, xr: [th.f[0], th.f[th.f.length - 1]], yr: span([y], 0.08), yfmt: (v) => `1e${v.toFixed(0)}`, xlab: 'frequency (kHz) · power in V²/kHz: its area gives the spring constant', series: [{ x: th.f, y, color: C.green }] });
}
