// Measurements on the recorded data, each checked against what the simulator knows to be true.
// They work on the channels as an operator would have them (collectData's arrays), never on the hidden specimen,
// so a miscalibrated scanner or probe gives the wrong answer here exactly as it would on the instrument.
// (None of these is in the emskills registry yet: the names follow its verb_object convention.)
import * as P from './physics.js';
import { fbOf } from './modes.js';

const mean = (a) => { let s = 0; for (const v of a) s += v; return s / (a.length || 1); };
const sd = (a) => { const m = mean(a); let s = 0; for (const v of a) s += (v - m) ** 2; return Math.sqrt(s / (a.length || 1)); };
const median = (a) => { const b = Float32Array.from(a).sort(); return b[b.length >> 1]; };
const pct = (v, t) => (t ? `${v >= t ? '+' : '−'}${Math.abs(((v - t) / t) * 100).toFixed(1)} %` : '');
const row = (label, value, unit, truth, digits = 2) => ({ label, value, unit, truth: truth ?? null, text: `${fmt(value, digits)} ${unit}`, truthText: truth == null ? null : `${fmt(truth, digits)} ${unit}`, error: truth == null ? null : pct(value, truth) });
const fmt = (v, d = 2) => (!isFinite(v) ? '—' : Math.abs(v) >= 1e4 || (Math.abs(v) < 1e-2 && v !== 0) ? v.toExponential(2) : v.toFixed(d));

// least-squares plane through the pixels where mask is set (all pixels without a mask); returns the flattened copy
function planeFlatten(z, n, mask) {
  let N = 0, sx = 0, sy = 0, sz = 0, sxx = 0, syy = 0, sxy = 0, sxz = 0, syz = 0;
  for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) { const q = j * n + i; if (mask && !mask[q]) continue; const v = z[q]; N++; sx += i; sy += j; sz += v; sxx += i * i; syy += j * j; sxy += i * j; sxz += i * v; syz += j * v; }
  const mx = sx / N, my = sy / N, mz = sz / N, cxx = sxx / N - mx * mx, cyy = syy / N - my * my, cxy = sxy / N - mx * my, cxz = sxz / N - mx * mz, cyz = syz / N - my * mz;
  const det = cxx * cyy - cxy * cxy || 1e-9, a = (cxz * cyy - cyz * cxy) / det, b = (cyz * cxx - cxz * cxy) / det, out = new Float32Array(n * n);
  for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) out[j * n + i] = z[j * n + i] - mz - a * (i - mx) - b * (j - my);
  return out;
}
// two levels of a terraced surface: flatten on the upper level only (a plane through everything tilts toward the pits)
function twoLevels(z, n) {
  let f = planeFlatten(z, n), mask = new Uint8Array(n * n), lo = 0, hi = 0;
  for (let it = 0; it < 4; it++) {
    let mn = 1e9, mx = -1e9; for (const v of f) { if (v < mn) mn = v; if (v > mx) mx = v; }
    let c0 = mn, c1 = mx;
    for (let k = 0; k < 8; k++) { let s0 = 0, n0 = 0, s1 = 0, n1 = 0; const mid = (c0 + c1) / 2; for (const v of f) { if (v < mid) { s0 += v; n0++; } else { s1 += v; n1++; } } c0 = n0 ? s0 / n0 : c0; c1 = n1 ? s1 / n1 : c1; }
    lo = c0; hi = c1;
    const mid = (c0 + c1) / 2, band = (c1 - c0) * 0.25; let cnt = 0;
    for (let q = 0; q < n * n; q++) { mask[q] = f[q] > mid && Math.abs(f[q] - c1) < band ? 1 : 0; cnt += mask[q]; }
    if (cnt < 50) break;
    f = planeFlatten(z, n, mask);
  }
  // the levels as the medians of the pixels near each (edges and debris excluded)
  const up = [], dn = [], band = (hi - lo) * 0.2;
  for (const v of f) { if (Math.abs(v - hi) < band) up.push(v); else if (Math.abs(v - lo) < band) dn.push(v); }
  return { f, lo: median(dn), hi: median(up), fracLow: dn.length / (n * n) };
}
// period of a profile from its autocorrelation (first peak past the first minimum), in samples, sub-sample by parabola
function period(p) {
  const n = p.length, m = mean(p), ac = new Float32Array(n >> 1);
  for (let l = 0; l < ac.length; l++) { let s = 0; for (let i = 0; i + l < n; i++) s += (p[i] - m) * (p[i + l] - m); ac[l] = s / (n - l); }
  let l = 1; while (l < ac.length - 1 && ac[l] > ac[l + 1]) l++;
  let best = -1, bv = -1e30; for (let k = l; k < ac.length - 1; k++) if (ac[k] > bv && ac[k] >= ac[k - 1] && ac[k] >= ac[k + 1]) { bv = ac[k]; best = k; }
  if (best < 2 || bv < 0.2 * ac[0]) return null;
  for (let k = l; k < best; k++) if (ac[k] >= 0.7 * bv && ac[k] >= ac[k - 1] && ac[k] >= ac[k + 1]) { best = k; break; } // the first repeat, not a multiple of it
  const a = ac[best - 1], b = ac[best], c = ac[best + 1];
  return best + (0.5 * (a - c)) / (a - 2 * b + c || 1e-9);
}
// split values into two groups (k-means in one dimension); returns their means and sizes
function twoGroups(vals) {
  let c0 = Infinity, c1 = -Infinity; for (const v of vals) { if (v < c0) c0 = v; if (v > c1) c1 = v; }
  let n0 = 0, n1 = 0;
  for (let k = 0; k < 12; k++) { let s0 = 0, s1 = 0; n0 = n1 = 0; const mid = (c0 + c1) / 2; for (const v of vals) { if (v < mid) { s0 += v; n0++; } else { s1 += v; n1++; } } c0 = n0 ? s0 / n0 : c0; c1 = n1 ? s1 / n1 : c1; }
  return { lo: c0, hi: c1, nLo: n0, nHi: n1 };
}
const need = (cond, msg) => { if (!cond) throw new Error(msg); };
const scanned = (sim) => { need(sim.ch && sim.frames >= 1, 'scan a complete frame first'); return sim.aux.n; };
const H = (sim) => sim.ch.height[0];

export const ANALYSES = {
  measure_roughness: {
    name: 'Roughness', modes: (S) => S.mode !== 'setup', desc: 'Rq, Ra and the peak-to-valley height of the plane-fitted image.',
    run(sim, S) {
      const n = scanned(sim), f = planeFlatten(H(sim), n), m = mean(f); let ra = 0, mn = 1e9, mx = -1e9;
      for (const v of f) { ra += Math.abs(v - m); if (v < mn) mn = v; if (v > mx) mx = v; }
      const t = sim.truth();
      return { rows: [row('Rq (RMS)', sd(f), 'nm', t.rq_surface, 3), row('Ra', ra / f.length, 'nm', null, 3), row('Peak to valley', mx - mn, 'nm', null, 2)],
        note: 'The truth is the roughness of the surface itself over this field: tip dilation, noise and feedback errors are in the measured value.' };
    },
  },
  calibrate_scanner: {
    name: 'Step height and pitch', modes: (S) => S.mode !== 'setup' && ['grating', 'kpfm'].includes(S.spec), desc: 'Step height and pitch of a standard, to calibrate the scanner in Z and in X.',
    run(sim, S) {
      const n = scanned(sim), L = twoLevels(H(sim), n), tr = sim.spec.truth, px = (S.fov * 1000) / n;
      const stepT = S.spec === 'grating' ? tr.depth_nm : 45, pitchT = S.spec === 'grating' ? tr.pitch_um : 6; // the metal stripes are 6 µm apart
      const prof = new Float32Array(n); for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) prof[i] += L.f[j * n + i] / n;
      const per = period(prof), rows = [row('Step height', L.hi - L.lo, 'nm', stepT, 1)], values = { step_nm: L.hi - L.lo };
      if (per && S.fov >= 2.2 * pitchT) { rows.push(row('Pitch (X)', (per * px) / 1000, 'µm', pitchT, 3)); values.pitch_um = (per * px) / 1000; rows.push(row('X calibration (true / shown)', pitchT / values.pitch_um, '×', S.profile.xCal, 4)); }
      rows.push(row('Z calibration (true / shown)', stepT / values.step_nm, '×', S.profile.zCal, 4));
      return { rows, values: { ...values, zCal: stepT / values.step_nm, xCal: values.pitch_um ? pitchT / values.pitch_um : null },
        note: values.pitch_um ? 'Enter the two factors in the instrument profile to calibrate the scanner.' : `Scan at least ${(2.2 * pitchT).toFixed(0)} µm to measure the pitch as well.` };
    },
  },
  measure_particles: {
    name: 'Particles and tip radius', modes: (S) => S.spec === 'nano' && S.mode !== 'setup', desc: 'Height (true diameter) and width (dilated by the tip) of the particles; the tip radius follows.',
    run(sim, S) {
      const n = scanned(sim), f = planeFlatten(H(sim), n), base = median(f), px = (S.fov * 1000) / n, hs = [], Rs = [];
      for (let j = 3; j < n - 3; j++) for (let i = 3; i < n - 3; i++) {
        const v = f[j * n + i] - base; if (v < 12) continue;
        let top = true; for (let b = -2; b <= 2 && top; b++) for (let a = -2; a <= 2; a++) if (f[(j + b) * n + i + a] - base > v) { top = false; break; }
        if (!top) continue;
        // full width at half maximum along X; isolated particles only
        let l = i, r = i; while (l > 0 && f[j * n + l] - base > v / 2) l--; while (r < n - 1 && f[j * n + r] - base > v / 2) r++;
        const fl = l + (v / 2 - (f[j * n + l] - base)) / ((f[j * n + l + 1] - f[j * n + l]) || 1e-9), fr = r - (v / 2 - (f[j * n + r] - base)) / ((f[j * n + r - 1] - f[j * n + r]) || 1e-9), w = (fr - fl) * px, rad = v / 2;
        if (w > 5 * v || w < v) continue; // touching neighbours, or not resolved
        hs.push(v); Rs.push(((w / 2) ** 2 - rad * rad) / (2 * rad));
      }
      need(hs.length >= 3, 'fewer than three isolated particles in this field: scan about 1 µm with at least 256 lines');
      return { rows: [row('Particles measured', hs.length, '', null, 0), row('Height (diameter)', median(hs), 'nm', sim.spec.truth.diameter_nm, 1), row('Tip radius (from the widths)', Math.max(0, median(Rs)), 'nm', sim.probe.R, 1)],
        values: { diameter_nm: median(hs), tip_radius_nm: Math.max(0, median(Rs)), count: hs.length },
        note: 'A sphere of radius r under a tip of radius R is 2√(r² + 2Rr) wide at half height. The pixel size limits how well the width is known.' };
    },
  },
  calibrate_probe: {
    name: 'Thermal tune (spring constant)', modes: (S) => S.mode === 'setup', desc: 'Fit the thermal noise peak: resonance, Q and, through equipartition, the spring constant.',
    run(sim, S) {
      const t = sim.thermal(600, 200), n = t.f.length, s = sim.cal.s;
      let floor = 0; for (let i = 0; i < 20; i++) floor += (t.psd[i] + t.psd[n - 1 - i]) / 40;
      let area = 0, pk = 0, ip = 0; const df = t.f[1] - t.f[0];
      for (let i = 0; i < n; i++) { const v = t.psd[i] - floor * 0.9; area += Math.max(0, v) * df; if (t.psd[i] > pk) { pk = t.psd[i]; ip = i; } }
      // the width at half power, read off the noisy bins, is a first estimate: the highest bin overstates the peak, so it reads narrow
      let l = ip, r = ip; while (l > 0 && t.psd[l] - floor > (pk - floor) / 2) l--; while (r < n - 1 && t.psd[r] - floor > (pk - floor) / 2) r++;
      let f0 = t.f[ip], Q = f0 / Math.max(df, t.f[r] - t.f[l]);
      // fit the oscillator's line over about one width each side of the peak: 1/PSD is a parabola in x = (f/f_peak)² − 1.
      // The noise is proportional to the PSD, so each bin is weighted by its PSD squared.
      const W = Math.max(4, r - l), m = [0, 0, 0, 0, 0], b = [0, 0, 0];
      for (let i = Math.max(0, ip - W); i <= Math.min(n - 1, ip + W); i++) {
        const v = (t.psd[i] - floor) / (pk - floor); if (!(v > 0)) continue;
        const x = (t.f[i] / f0) ** 2 - 1, w = v * v;
        for (let j = 0, xj = 1; j < 5; j++, xj *= x) { m[j] += w * xj; if (j < 3) b[j] += v * xj; }
      }
      const det = (a, c, e, g, h, o, u, y, z) => a * (h * z - o * y) - c * (g * z - o * u) + e * (g * y - h * u);
      const D = det(m[0], m[1], m[2], m[1], m[2], m[3], m[2], m[3], m[4]);
      const c0 = det(b[0], m[1], m[2], b[1], m[2], m[3], b[2], m[3], m[4]) / D, c1 = det(m[0], b[0], m[2], m[1], b[1], m[3], m[2], b[2], m[4]) / D, c2 = det(m[0], m[1], b[0], m[1], m[2], b[1], m[2], m[3], b[2]) / D;
      // 1/PSD ∝ (1 − ρ(1 + x))² + ρ(1 + x)/Q², with ρ = (f_peak/f0)²
      const rho = 1 / Math.sqrt(1 + (c0 - c1) / c2), q2 = (rho * c1) / c2 + 2 * (1 - rho);
      if (c2 > 0 && rho > 0.9 && rho < 1.1 && q2 > 0) { f0 /= Math.sqrt(rho); Q = 1 / Math.sqrt(q2); }
      // the Lorentzian tails outside the window hold part of the area
      const z2 = area * s * s * 1.07, k = P.KT / z2, tr = sim.truth();
      return { rows: [row('Resonance', f0, 'kHz', tr.f0, 2), row('Q', Q, '', tr.Q, 0), row('Spring constant', k, 'N/m', tr.k, 3)], values: { f0_kHz: f0, Q, k_N_m: k },
        note: `Equipartition: ½k⟨z²⟩ = ½k_BT, with the deflection in nm through the sensitivity in use (${s.toFixed(1)} nm/V). A wrong sensitivity gives a wrong k (as its square): calibrate the sensitivity on a hard surface first.`, apply: { calK: +k.toFixed(4) } };
    },
  },
  calibrate_sensitivity: {
    name: 'Deflection sensitivity', modes: (S) => S.mode === 'fv', desc: 'Slope of the contact part of a force curve on a hard surface: nanometres of deflection per volt.',
    run(sim, S) {
      const c = sim.forceCurve(), n = c.z.length, cal = sim.cal;
      // the steep end of the retract curve: the lever bends as far as the piezo moves, if the surface does not give
      let sx = 0, sy = 0, sxx = 0, sxy = 0, N = 0;
      for (let i = n - 1; i >= 0 && c.ret[i] > 0.4 * c.ret[n - 1]; i--) { sx += c.z[i]; sy += c.ret[i]; sxx += c.z[i] ** 2; sxy += c.z[i] * c.ret[i]; N++; }
      need(N >= 4, 'the curve has too little contact: raise the trigger force');
      const slope = (N * sxy - sx * sy) / (N * sxx - sx * sx), s = (cal.s * cal.k) / slope;
      const hard = c.Er > 40;
      return { rows: [row('Contact slope', slope, 'nN/nm', null, 3), row('Deflection sensitivity', s, 'nm/V', sim.probe.invols, 2)], values: { sensitivity_nm_V: s },
        note: hard ? 'On a hard surface the slope is the lever alone. Apply it, then run the thermal tune for the spring constant.' : `This is ${c.mat.name.toLowerCase()}: the tip indents it, the slope is too low and the sensitivity comes out too high. Calibrate on silicon, sapphire or the grating.`, apply: { calS: +s.toFixed(3) } };
    },
  },
  measure_modulus: {
    name: 'Modulus of each phase', modes: (S) => ['pft', 'harmonix', 'fv'].includes(S.mode), desc: 'Reduced (DMT) modulus of the stiff and the soft phase.',
    run(sim, S) {
      const n = scanned(sim), E = sim.ch.modulus[0], lg = Float32Array.from(E, (v) => Math.log10(Math.max(v, 1e-4))), g = twoGroups(lg), used = Object.keys(sim.aux.used).map((k) => P.Ered(P.MAT[k], sim.probe.Et)).sort((a, b) => a - b);
      const two = g.hi - g.lo > 0.25 && Math.min(g.nLo, g.nHi) > 0.01 * n * n;
      const rows = two ? [row('Stiff phase', 10 ** g.hi, 'GPa', used[used.length - 1], 2), row('Soft phase', 10 ** g.lo, 'GPa', used[0], 3), row('Soft fraction', (100 * g.nLo) / (n * n), '%', null, 1)] : [row('Modulus', 10 ** median(lg), 'GPa', used[0], 2)];
      return { rows, values: two ? { E_stiff_GPa: 10 ** g.hi, E_soft_GPa: 10 ** g.lo } : { E_GPa: 10 ** median(lg) },
        note: 'The truth is the reduced modulus E* of tip and sample. The measured value scales with the spring constant and sensitivity in use and with 1/√R of the tip radius in use; a lever too stiff or too soft for the sample does not indent it measurably.' };
    },
  },
  measure_friction: {
    name: 'Friction', modes: (S) => S.mode === 'lfm', desc: 'Friction force (half the trace–retrace difference) and the friction coefficient.',
    run(sim, S) {
      const n = scanned(sim), f = sim.ch.friction[0], g = twoGroups(f), cal = sim.cal, mats = Object.keys(sim.aux.used), m = P.MAT[mats[0]];
      const load = S.setF + P.Fadh(m, sim.probe.R) / cal.crF;
      return { rows: [row('Friction force', median(f), 'nN', null, 3), row('Friction coefficient', median(f) / load, '', mats.length === 1 ? m.mu : null, 3), row('Contrast (high / low)', g.hi / Math.max(1e-6, g.lo), '×', null, 2)], values: { friction_nN: median(f), mu: median(f) / load },
        note: 'The load is the setpoint plus the adhesion. The lateral force is in nN as if the torsional sensitivity were calibrated; on the instrument that needs a wedge standard.' };
    },
  },
  measure_period: {
    name: 'Period of the pattern', modes: (S) => ['mfm', 'kpfm', 'efm'].includes(S.mode) || (S.spec === 'disk' && S.mode !== 'setup'), desc: 'Repeat distance of the displayed channel along X and along Y.',
    run(sim, S) {
      const n = scanned(sim), a = (sim.ch[S.chan] ?? sim.ch.height)[0], px = S.fov / n, px_ = new Float32Array(n), py = new Float32Array(n);
      for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) { px_[i] += a[j * n + i] / n; py[j] += a[j * n + i] / n; }
      // magnetic bits alternate at random along a track, so the tracks show in how strongly each line varies
      if (S.mode === 'mfm') for (let j = 0; j < n; j++) py[j] = sd(a.subarray(j * n, j * n + n));
      const all = sd(a), sig = (p) => (S.mode === 'mfm' && p === py ? sd(p) > 0.1 * all : sd(p) > 0.3 * all);
      const X = sig(px_) ? period(px_) : null, Y = sig(py) ? period(py) : null, tr = sim.spec.truth, rows = [];
      if (X) rows.push(row('Period along X', X * px, 'µm', S.spec === 'kpfm' ? 12 : null, 3));
      if (Y) rows.push(row('Period along Y', Y * px, 'µm', S.spec === 'disk' ? tr.track_pitch_um : null, 3));
      need(rows.length, 'no repeating pattern in this channel');
      return { rows, values: { period_x_um: X ? X * px : null, period_y_um: Y ? Y * px : null }, note: 'From the autocorrelation of the image averaged along the other axis.' };
    },
  },
  measure_potential: {
    name: 'Potential contrast', modes: (S) => S.mode === 'kpfm', desc: 'Difference between the highest and lowest surface potential levels.',
    run(sim, S) {
      const n = scanned(sim), v = sim.ch.potential[0], b = Float32Array.from(v).sort(), lo = b[Math.floor(0.03 * b.length)], hi = b[Math.floor(0.97 * b.length)];
      const phis = Object.keys(sim.aux.used).map((k) => P.surfacePotential(k)), t = Math.max(...phis) - Math.min(...phis);
      return { rows: [row('Potential contrast', hi - lo, 'V', t > 0.02 ? t : null, 3), row('Mean potential', mean(v), 'V', null, 3)], values: { contrast_V: hi - lo },
        note: 'The truth is the contact potential difference of the two materials as it is in air. Amplitude-modulated KPFM averages over the tip cone and the lever, so it reads less; frequency modulation and a small lift height come closer.' };
    },
  },
  measure_oxide: {
    name: 'Oxide thickness (Fowler–Nordheim)', modes: (S) => S.mode === 'cafm', desc: 'Fit ln(I/V²) against 1/V on the I–V curve at the cursor: the slope is proportional to the oxide thickness.',
    run(sim, S) {
      const c = sim.iv(241), lim = S.amp * 10; let sx = 0, sy = 0, sxx = 0, sxy = 0, N = 0, I0 = 0, n0 = 0;
      for (let i = 0; i < c.V.length; i++) if (Math.abs(c.V[i]) < 0.6) { I0 += c.I[i]; n0++; } // the offset at no bias (photocurrent, amplifier)
      I0 /= n0 || 1;
      need(c.tox > 0, 'there is no oxide under the cursor');
      for (let i = 0; i < c.V.length; i++) { const V = c.V[i], I = c.I[i] - I0; if (V < 0.5 || I < Math.max(0.5, 3 * (P.AMPS[S.amp]?.noise ?? 0.1)) || c.I[i] > 0.9 * lim) continue; const x = 1 / V, y = Math.log(I / (V * V)); sx += x; sy += y; sxx += x * x; sxy += x * y; N++; }
      need(N >= 5, 'too little of the curve is on scale: choose an amplifier gain that shows the rise of the current without saturating');
      const slope = (N * sxy - sx * sy) / (N * sxx - sx * sx), t = -slope / 24;
      return { rows: [row('Oxide thickness', t, 'nm', c.tox, 2), row('Points on the Fowler–Nordheim line', N, '', null, 0)], values: { tox_nm: t }, note: 'J ∝ E² exp(−B/E) with E = V/t and B = 24 V/nm for a 3.2 eV barrier, so ln(I/V²) falls on a line of slope −B·t against 1/V.' };
    },
  },
};

export const applicable = (S) => Object.keys(ANALYSES).filter((k) => ANALYSES[k].modes(S));
export const defaultAnalysis = (S) => {
  const a = applicable(S), pref = { setup: 'calibrate_probe', fv: 'measure_modulus', pft: 'measure_modulus', harmonix: 'measure_modulus', lfm: 'measure_friction', kpfm: 'measure_potential', cafm: S.spec === 'oxide' ? 'measure_oxide' : null, mfm: 'measure_period' }[S.mode];
  if (pref && a.includes(pref)) return pref;
  return ['measure_particles', 'calibrate_scanner'].find((k) => a.includes(k)) ?? a[0];
};
export function analyze(sim, S, id = defaultAnalysis(S)) {
  const A = ANALYSES[id];
  if (!A) throw new Error(`unknown analysis ${id}`);
  if (!A.modes(S)) throw new Error(`${A.name} does not apply to this mode and specimen`);
  const r = A.run(sim, S);
  return { analysis: id, title: A.name, feedback: fbOf(S), ...r };
}
