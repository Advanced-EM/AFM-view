// Calibrate the twin's feedback loop against scans measured on the instrument, then use the calibrated twin to
// find faster imaging settings.
// Copyright © 2026 Roberto dos Reis. All rights reserved.
//
// What is fitted, and from what:
//   gain   what one unit of the instrument's integral and proportional gain is worth in the twin (profile.gain).
//          Two independent estimates:
//          · trace − retrace: the twin scans the measured surface at the measured settings; the gain scale is the
//            one whose trace − retrace difference matches the measured one, edge by edge. Needs both directions of
//            the height.
//          · the loop itself: an integral–proportional loop moves Z at  dz/dt = −(Ki·e + Kp·de/dt), so the height
//            and the error signal of one direction give the gain directly. Needs the error channel in a unit that
//            converts to a distance (the file's deflection sensitivity, and the spring constant for a force).
//   zNoise the height noise per pixel, from trace − retrace where both had settled (no simulation needed).
// What is not fitted: the tip (the measured surface already holds its shape), scanner creep and drift, and in
// TappingMode the free amplitude when the file does not hold it (the gain scale then absorbs part of it, so it
// stays valid at that setpoint).
// No DOM: runs in browsers and in Node.
import { Sim, KI_GAIN, KP_GAIN } from './sim.js';
import { defaultState } from './state.js';
import { newProfile } from './profile.js';
import { surfaceOf, measuredSpecimen, twinState, median, mad } from './measured.js';

// a twin that scans one given specimen object (not one of the exhibit's list)
class TwinOn extends Sim { constructor(S, spec) { super(S); this._spec = spec; } get spec() { return this._spec; } }

// the twin on a measured surface, at the settings the scan was taken with; quiet (no added noise or drift), so that
// what differs between two settings is the loop
export function twinFor(scan, surf, profile, over = {}) {
  const S = defaultState(), { state, assumed } = twinState(scan);
  Object.assign(S, state, { clarity: 'edu', spec: 'measured' }, over);
  S.profile = { ...structuredClone(profile), zNoise: 0, drift: 0 };
  return { S, sim: new TwinOn(S, measuredSpecimen(scan, surf)), assumed };
}

// scan chosen lines (twin rows): the loop engages on the line, runs it once to settle, and the second pass is kept
export function scanRows(sim, rows) {
  sim.ready();
  const n = sim.aux.n, out = [];
  for (const j of rows) {
    sim.loop = null;
    for (let w = 0; w < 2; w++) { sim.line = j; sim.up = false; sim.scanLine(); }
    const o = j * n, h = sim.ch.height;
    out.push({ row: j, t: h[0].slice(o, o + n), r: h[1].slice(o, o + n), ref: sim.aux.H.subarray(o, o + n), ring: sim.flags.ring, off: sim.flags.off, warn: sim.warn });
  }
  return out;
}

// a measured line on the twin's columns
function resample(src, o, m, n) {
  const out = new Float32Array(n);
  if (m === n) { for (let i = 0; i < n; i++) out[i] = src[o + i]; return out; }
  for (let i = 0; i < n; i++) {
    const a = (i * m) / n, b = ((i + 1) * m) / n;
    if (m > n) { let s = 0, c = 0; for (let q = Math.floor(a); q < Math.min(m, Math.ceil(b)); q++) { s += src[o + q]; c++; } out[i] = s / c; }
    else { const x = Math.min(m - 1, Math.max(0, (a + b) / 2 - 0.5)), q = Math.min(m - 2, x | 0), u = x - q; out[i] = src[o + q] * (1 - u) + src[o + q + 1] * u; }
  }
  return out;
}
const center = (d) => { const m = median(d); for (let i = 0; i < d.length; i++) d[i] -= m; return d; };
const diff = (a, b) => { const d = new Float32Array(a.length); for (let i = 0; i < d.length; i++) d[i] = a[i] - b[i]; return d; };

// the measured lines the fit uses: in each band of the frame, the line where trace and retrace differ most
function pickRows(scan, surf, sim, count) {
  const L = surf.lines, m = surf.n, n = sim.aux.n, rows = [], bands = Math.min(count, L);
  for (let b = 0; b < bands; b++) {
    let best = -1, bestA = -1;
    for (let r = Math.floor((b * L) / bands); r < Math.floor(((b + 1) * L) / bands); r++) {
      const j = Math.round(((r + 0.5) / L - 0.5) * (scan.fovY / scan.fovX) * n + n / 2 - 0.5);
      if (j < 0 || j >= n) continue;
      let a = 0;
      if (surf.both) for (let i = 0; i < m; i += 2) a += Math.abs(surf.t[r * m + i] - surf.r[r * m + i]); else { let lo = Infinity, hi = -Infinity; for (let i = 0; i < m; i += 2) { const v = surf.H[r * m + i]; if (v < lo) lo = v; if (v > hi) hi = v; } a = hi - lo; }
      if (a > bestA) { bestA = a; best = r; }
    }
    if (best < 0) continue;
    const j = Math.round(((best + 0.5) / L - 0.5) * (scan.fovY / scan.fovX) * n + n / 2 - 0.5);
    const row = { line: best, j, t: surf.t ? resample(surf.t, best * m, m, n) : null, r: surf.r ? resample(surf.r, best * m, m, n) : null };
    if (surf.both) row.d = center(diff(row.t, row.r));
    rows.push(row);
  }
  return rows;
}

// ------------------------------------------------------------------ the loop itself: dz/dt against the error
export function loopGain(scan, surf, igain, pgain) {
  const c = scan.error.toNm, n = surf.n, L = surf.lines;
  if (!c || !(scan.rate > 0)) return null;
  const tp = 1 / (2 * scan.rate * n), ki = igain * KI_GAIN, kp = pgain * KP_GAIN, X = [], Y = [], step = Math.max(1, Math.floor(L / 96));
  for (const [z, e, dir] of [[surf.t, scan.error.trace, 1], [surf.r, scan.error.retrace, -1]]) {
    if (!z || !e) continue;
    for (let j = 0; j < L; j += step) for (let i = 1; i < n - 1; i++) {
      const o = j * n + i, er = e[o] * c;
      X.push(ki * er + (kp * dir * (e[o + 1] - e[o - 1]) * c) / (2 * tp)); Y.push((dir * (z[o + 1] - z[o - 1])) / (2 * tp)); X.push(er); // X holds pairs: the regressor, then the error alone (for the threshold)
    }
  }
  if (Y.length < 200) return null;
  const errs = []; for (let q = 1; q < X.length; q += 2) errs.push(X[q]);
  const thr = 3 * mad(errs);
  let sxx = 0, sxy = 0, syy = 0, N = 0;
  for (let q = 0; q < Y.length; q++) { if (Math.abs(X[2 * q + 1]) < thr) continue; const x = X[2 * q], y = Y[q]; sxx += x * x; sxy += x * y; syy += y * y; N++; }
  if (N < 100 || !(sxx > 0) || !(syy > 0)) return null;
  const K = -sxy / sxx;
  return { gain: Math.abs(K), sign: K >= 0 ? 1 : -1, r: Math.abs(sxy) / Math.sqrt(sxx * syy), n: N };
}

// ------------------------------------------------------------------ one scan
// Fit the gain scale to one scan. Returns what was found and how well it is determined:
//   gain, range [lo, hi] (the scales that fit about as well), bounded ('both', 'below' = only a lower limit: the
//   loop was fast enough that its lag does not show, or 'none'), explained (share of the measured trace − retrace
//   difference the twin reproduces, before and after), loop (the direct estimate), noise, lines (for plotting).
export function fitScan(scan, profile = newProfile('icon'), { rows: nRows = 8, surf: surf0 = surfaceOf(scan) } = {}) {
  const surf = surf0, { S, sim, assumed } = twinFor(scan, surf, profile), res = { scan: scan.name, noise: surf.noise, noiseIsUpperBound: !!surf.noiseIsUpperBound, lag: surf.lag, assumed, notes: [], igain: S.igain, pgain: S.pgain, surf };
  sim.ready();
  res.loop = loopGain(scan, surf, S.igain, S.pgain);
  if (res.loop && res.loop.r < 0.3) { res.notes.push('the height and the error signal are only weakly related in this scan, so the direct estimate of the loop is not used'); res.loop.weak = true; }
  const rows = pickRows(scan, surf, sim, nRows);
  res.rows = rows.map((r) => r.line);
  if (!surf.both) {
    res.notes.push('only one direction of the height was recorded: the gain scale cannot be fitted from trace − retrace' + (res.loop && !res.loop.weak ? ', so the direct estimate from the error channel is used' : '. Capture the height in both trace and retrace (or the error channel with it)'));
    res.gain = res.loop && !res.loop.weak ? res.loop.gain : null; res.method = res.gain ? 'loop' : null; res.bounded = res.gain ? 'both' : 'none'; res.range = res.gain ? [res.gain / 1.5, res.gain * 1.5] : null;
    return res;
  }
  res.unsettled = surf.unsettled;
  if (surf.unsettled > 0.35) res.notes.push(`over ${Math.round(surf.unsettled * 100)} % of this frame neither direction had caught up with the surface, so the surface under it is poorly known. A slower scan of this area fits better`);
  let den = 0, cnt = 0; for (const r of rows) for (const v of r.d) { den += v * v; cnt++; }
  res.visible = den / cnt / (2 * surf.noise * surf.noise + 1e-12); // trace − retrace power over what noise alone would give
  const cost = (g) => {
    S.profile.gain = g;
    const out = scanRows(sim, rows.map((r) => r.j));
    let num = 0;
    out.forEach((o, q) => { const d = center(diff(o.t, o.r)), dm = rows[q].d; for (let i = 0; i < d.length; i++) num += (d[i] - dm[i]) ** 2; });
    return { c: num / (den + 1e-12), out };
  };
  const lowest = (pts) => pts.reduce((a, b) => (b[1] < a[1] ? b : a));
  const sweep = (g, f, ks) => ks.map((k) => { const x = g * f ** k; return [x, cost(x).c]; });
  // 1. a coarse sweep over every gain the twin's loop can run at, then a finer one around the best
  const g0 = profile.gain ?? 1, lo = 0.03 / S.igain, hi = 30 / S.igain, N = 13, coarse = [];
  for (let q = 0; q < N; q++) { const g = lo * (hi / lo) ** (q / (N - 1)); coarse.push([g, cost(g).c]); }
  const stepF = (hi / lo) ** (1 / (N - 1));
  let best = lowest(coarse);
  best = lowest([best, ...sweep(best[0], stepF ** (1 / 3), [-2, -1, 1, 2])]);
  const before = cost(g0);
  // 2. the scales that fit about as well as the best one, and the bottom of the curve between the points tried
  const near = sweep(best[0], 1.12, [-4, -3, -2, -1, 0, 1, 2, 3, 4]), bi = near.indexOf(lowest(near));
  let gain = near[bi][0];
  if (bi > 0 && bi < near.length - 1) { const [a, b, c] = [near[bi - 1][1], near[bi][1], near[bi + 1][1]], den2 = a - 2 * b + c; if (den2 > 1e-9) gain *= 1.12 ** (0.5 * (a - c) / den2); }
  const cmin = near[bi][1], okC = cmin * 1.5 + 0.02, okN = near.filter((p) => p[1] <= okC).map((p) => p[0]), okCoarse = coarse.filter((p) => p[1] <= okC).map((p) => p[0]);
  const rlo = Math.min(...okN, ...okCoarse.filter((g) => g < gain)), rhi = Math.max(...okN, ...okCoarse.filter((g) => g > gain));
  res.range = [rlo, rhi];
  res.bounded = rhi >= hi * 0.99 ? (rlo <= lo * 1.01 ? 'none' : 'below') : 'both';
  res.gain = gain; res.method = 'trace-retrace';
  const after = cost(gain);
  res.explained = { before: 1 - before.c, after: 1 - after.c };
  const rms = (list, key) => { let s = 0, c = 0; for (const o of list) { const d = key ? o[key] : center(diff(o.t, o.r)); for (const v of d) { s += v * v; c++; } } return Math.sqrt(s / c); };
  res.gap = { measured: rms(rows, 'd'), before: rms(before.out), after: rms(after.out) };
  if (res.explained.after < 0.9) { res.rough = true; res.range = [Math.min(res.range[0], gain / 2), Math.max(res.range[1], gain * 2)]; res.notes.push(`the twin reproduces only ${Math.round(Math.max(0, res.explained.after) * 100)} % of this scan's trace − retrace difference, so its gain scale is a rough estimate (within about a factor of two)`); }
  // one line to look at: the one where trace and retrace differ most
  const q = rows.reduce((a, r, i) => { let e = 0; for (const v of r.d) e += v * v; return e > a[1] ? [i, e] : a; }, [0, -1])[0];
  res.line = { line: rows[q].line, measured: { t: rows[q].t, r: rows[q].r }, before: { t: before.out[q].t, r: before.out[q].r }, after: { t: after.out[q].t, r: after.out[q].r }, ref: Float32Array.from(after.out[q].ref) };
  if (res.visible < 1.3) { res.bounded = res.bounded === 'both' ? 'below' : res.bounded; res.notes.push('trace and retrace agree to within the noise: the loop was fast enough here that its lag does not show, so this scan only gives a lower limit for the gain scale. A faster scan of this area, or one at lower gains, pins it down'); }
  else if (res.bounded === 'below') res.notes.push('any gain scale above the lower limit fits this scan equally well: a faster scan of this area pins it down');
  if (res.bounded === 'none') res.notes.push('this scan does not constrain the gain scale');
  if (res.bounded !== 'both' && res.loop && !res.loop.weak) { res.gain = res.loop.gain; res.method = 'loop'; res.range = [res.loop.gain / 1.5, res.loop.gain * 1.5]; res.bounded = 'both'; }
  else if (res.bounded === 'below') res.gain = rlo; // the most cautious value the scan allows
  S.profile.gain = g0;
  return res;
}

// ------------------------------------------------------------------ several scans: one instrument profile
export function calibrate(scans, profile = newProfile('icon'), opts = {}) {
  const fits = scans.map((s) => fitScan(s, profile, opts)), notes = [];
  const firmFits = fits.some((f) => f.gain > 0 && f.bounded === 'both' && !f.rough) ? fits.filter((f) => !f.rough) : fits; // rough fits count only when there is nothing better
  const good = firmFits.filter((f) => f.gain > 0 && f.bounded === 'both'), lower = firmFits.filter((f) => f.gain > 0 && f.bounded === 'below');
  let gain = null, range = null;
  if (good.length) {
    // each scan weighs by how tightly it pins the scale
    let sw = 0, sl = 0;
    for (const f of good) { const w = 1 / Math.max(0.05, Math.log(f.range[1] / f.range[0])) ** 2; sw += w; sl += w * Math.log(f.gain); }
    gain = Math.exp(sl / sw);
    range = [Math.min(...good.map((f) => f.range[0])), Math.max(...good.map((f) => f.range[1]))];
    const gs = good.map((f) => f.gain), spread = Math.max(...gs) / Math.min(...gs);
    if (spread > 1.6) notes.push(`the scans give gain scales ${spread.toFixed(1)}× apart. The scale depends on the probe and the laser alignment (through the deflection sensitivity), so calibrate each session on its own scans`);
    for (const f of lower) if (f.range[0] > gain * 1.3) notes.push(`${f.scan} needs a gain scale of at least ${f.range[0].toPrecision(3)}, above the fitted one`);
  } else if (lower.length) { gain = Math.max(...lower.map((f) => f.range[0])); range = [gain, Infinity]; notes.push('no scan shows the loop lagging, so only a lower limit of the gain scale is known. The twin uses that limit: it will not promise more speed than these scans prove'); }
  else notes.push('the gain scale could not be fitted from these scans: the profile keeps its present value');
  const firm = fits.filter((f) => !f.noiseIsUpperBound && f.noise > 0), zNoise = firm.length ? median(firm.map((f) => f.noise)) : null;
  const out = structuredClone(profile), when = new Date().toISOString();
  out.calibrated = { ...(out.calibrated ?? {}) };
  if (gain) { out.gain = +Math.min(200, Math.max(0.005, gain)).toPrecision(4); out.calibrated.gain = { value: out.gain, range: range.map((v) => (Number.isFinite(v) ? +v.toPrecision(3) : null)), from: fits.filter((f) => f.gain > 0).map((f) => f.scan), method: good[0]?.method ?? lower[0]?.method, at: when }; }
  if (zNoise) { out.zNoise = +Math.min(2, Math.max(0.005, zNoise)).toPrecision(3); out.calibrated.zNoise = { value: out.zNoise, from: firm.map((f) => f.scan), at: when }; }
  return { profile: out, gain, range, zNoise, fits, notes };
}

// ------------------------------------------------------------------ faster settings on the calibrated twin
// How far the height is from the surface (nm RMS, and the 95th percentile) at given settings, on the measured surface.
export function predict(ctx, set = {}) {
  const { S, sim, rows } = ctx;
  Object.assign(S, set);
  const out = scanRows(sim, rows), all = [];
  let s = 0, ring = 0, off = 0;
  for (const o of out) {
    for (const z of [o.t, o.r]) { const d = center(diff(z, o.ref)); for (const v of d) { s += v * v; all.push(Math.abs(v)); } }
    ring = Math.max(ring, o.ring); off = Math.max(off, o.off);
  }
  all.sort((a, b) => a - b);
  const track = Math.sqrt(s / all.length), zn = ctx.zNoise;
  return { rate: S.rate, igain: S.igain, pgain: S.pgain, track, error: Math.hypot(track, zn), p95: all[Math.floor(all.length * 0.95)], stable: ring <= 0.3, lost: off > 0.12, frame_s: ctx.lines / S.rate };
}
export function optimiseContext(scan, profile, { rows = 8, surf = surfaceOf(scan), maxGain = 5 } = {}) {
  const { S, sim, assumed } = twinFor(scan, surf, profile);
  sim.ready();
  return { S, sim, assumed, rows: pickRows(scan, surf, sim, rows).map((r) => r.j), zNoise: profile.zNoise ?? 0, lines: scan.lines, gain: profile.gain ?? 1, maxGain, base: { rate: S.rate, igain: S.igain, pgain: S.pgain } };
}
// The gains tried, in the twin's own units. The twin's loop starts to overshoot edges above about 5 and rings from
// about 7.5, so the search stops at 5 unless asked: a recommendation should leave the real loop some margin.
const GAINS = [0.5, 0.8, 1.2, 1.8, 2.5, 3.5, 5, 7, 10];
// the best gains at one scan rate: the lowest integral gain that tracks within 10 % of the best stable one
export function bestAtRate(ctx, rate) {
  const ratio = ctx.base.igain > 0 ? ctx.base.pgain / ctx.base.igain : 2.5, tried = [];
  for (const G of GAINS.filter((g) => g <= ctx.maxGain)) { const ig = +(G / ctx.gain).toPrecision(3); tried.push(predict(ctx, { rate, igain: ig, pgain: +(ig * ratio).toPrecision(3) })); }
  const stable = tried.filter((t) => t.stable);
  if (!stable.length) return { ...tried.reduce((a, b) => (b.track < a.track ? b : a)), stable: false };
  const emin = Math.min(...stable.map((t) => t.track));
  return stable.find((t) => t.track <= emin * 1.1 + 1e-6);
}
// Sweep the scan rate upward from half the measured one. tolerance (nm RMS): how far the height may be from the
// surface; by default what the twin predicts for the settings the scan was taken with ("no worse than my scan").
export function optimise(scan, profile, { tolerance = null, maxRate = 20, rows = 8, surf, maxGain = 5, onRate = null } = {}) {
  const ctx = optimiseContext(scan, profile, { rows, surf, maxGain }), baseline = predict(ctx, ctx.base), tol = tolerance ?? Math.max(baseline.error, 1.5 * ctx.zNoise), table = [];
  let over = 0;
  for (let rate = Math.max(0.1, ctx.base.rate / 2); rate <= maxRate * 1.001; rate *= Math.SQRT2) {
    const row = bestAtRate(ctx, +rate.toPrecision(3));
    row.ok = row.stable && !row.lost && row.error <= tol;
    table.push(row); onRate?.(row);
    over = row.error > 4 * tol ? over + 1 : 0;
    if (over >= 2) break;
  }
  Object.assign(ctx.S, ctx.base);
  const ok = table.filter((r) => r.ok), best = ok.length ? ok.reduce((a, b) => (b.rate > a.rate ? b : a)) : null;
  return { baseline, tolerance: tol, table, best, speedup: best ? best.rate / baseline.rate : null, assumed: ctx.assumed };
}
