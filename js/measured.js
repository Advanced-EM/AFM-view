// A scan measured on a real AFM, as the twin needs it: what was recorded, the settings it was recorded with, the
// surface under it, and that surface as a specimen the twin can scan.
// Copyright © 2026 Roberto dos Reis. All rights reserved.
//
// Sources: a NanoScope image file (.spm, .000, …) or AFM-view data (.npz: Export data, a frame from Connections,
// or the Python package). No DOM: runs in browsers and in Node.
import * as P from './physics.js';
import { readNanoScope, find, softScale, toNm } from './nanoscope.js';
import { readNpy, unzip } from './npy.js';
import { PROBE_FOR } from './modes.js';
import { PX_SIZES } from './ops.js';

const MODE_NAME = { tapping: 'TappingMode', contact: 'Contact mode', pft: 'PeakForce Tapping' };
const modeOf = (t) => (/peak\s*force|scan\s*asyst|\bpft\b|qnm/i.test(t) ? 'pft' : /tapping|amplitude/i.test(t) ? 'tapping' : /contact|deflection/i.test(t) ? 'contact' : null);
const median = (a) => { const b = Float64Array.from(a).sort(); const n = b.length; return n ? (n % 2 ? b[(n - 1) / 2] : (b[n / 2 - 1] + b[n / 2]) / 2) : NaN; };
const mad = (a, m = median(a)) => 1.4826 * median(Array.from(a, (v) => Math.abs(v - m)));

// ------------------------------------------------------------------ reading
export function readMeasured(buf, name = 'scan') {
  const u8 = new Uint8Array(buf, 0, Math.min(4, buf.byteLength));
  const scan = u8[0] === 0x50 && u8[1] === 0x4b ? fromNpz(buf) : fromNanoScope(buf);
  scan.name = name;
  if (!scan.height.trace && !scan.height.retrace) throw new Error('no height image in nanometres was found (channels: ' + scan.channels.join(', ') + ')');
  for (const k of ['fovX', 'rate']) if (!(scan[k] > 0)) throw new Error(`the ${k === 'fovX' ? 'scan size' : 'scan rate'} could not be read from the file`);
  scan.fovY ||= scan.fovX * (scan.lines / scan.samps);
  scan.mode ||= 'tapping';
  // the error signal as a distance: what the loop was trying to remove
  const e = scan.error, u = (e.unit || '').trim();
  e.toNm = !e.trace && !e.retrace ? null : /^nm$/i.test(u) ? 1 : /^mV$/.test(u) && scan.sens ? scan.sens / 1000 : /^V$/.test(u) && scan.sens ? scan.sens : /^nN$/i.test(u) && scan.k ? 1 / scan.k : null;
  return scan;
}
const blank = () => ({ source: '', mode: null, modeFrom: 'assumed', samps: 0, lines: 0, fovX: 0, fovY: 0, rate: 0, igain: null, pgain: null, k: null, sens: null, drive: null,
  ampSet: null, a0: null, rsp: null, force: null, pfFreq: null, date: null, instrument: null,
  height: { name: null, trace: null, retrace: null, unit: 'nm' }, error: { name: null, trace: null, retrace: null, unit: null, toNm: null }, channels: [], read: [], assumed: [] });

function fromNanoScope(buf) {
  const { sections, images } = readNanoScope(buf), s = blank(), SC = /scan list/i;
  s.source = 'NanoScope';
  const note = (what, f, v = f.value, unit = f.unit ?? '') => { s.read.push({ what, value: v, unit, key: f.key }); return v; };
  s.date = find(sections, /^File list/i, /^Date$/i)?.raw ?? null;
  s.instrument = find(sections, /equipment|scanner/i, /^Description$/i, /^Microscope$/i)?.raw ?? null;
  s.channels = images.map((im) => `${im.name} (${im.direction}, ${im.unit})`);
  // the feedback channels: the Z sensor if it was recorded, else the Z drive ("Height")
  const pick = (re, unitOk) => {
    const c = images.filter((im) => re.test(im.name) && unitOk(im.unit));
    const nm = c[0]?.name, same = c.filter((im) => im.name === nm);
    return { name: nm ?? null, trace: same.find((im) => im.direction === 'trace') ?? null, retrace: same.find((im) => im.direction === 'retrace') ?? null };
  };
  let h = pick(/height\s*sensor|z\s*sensor/i, (u) => u === 'nm');
  if (!h.name) h = pick(/^height/i, (u) => u === 'nm');
  const e = pick(/error/i, () => true), first = h.trace ?? h.retrace;
  if (first) { s.samps = first.samps; s.lines = first.lines; s.fovX = first.fovX; s.fovY = first.fovY; s.planefit = first.planefit; }
  s.height = { name: h.name, trace: h.trace?.data ?? null, retrace: h.retrace?.data ?? null, unit: 'nm' };
  const ok = (im) => im && im.samps === s.samps && im.lines === s.lines;
  s.error = { name: e.name, trace: ok(e.trace) ? e.trace.data : null, retrace: ok(e.retrace) ? e.retrace.data : null, unit: (e.trace ?? e.retrace)?.unit ?? null, toNm: null };
  // settings
  const size = find(sections, SC, /^Scan Size$/i);
  if (!(s.fovX > 0) && size) { s.fovX = toNm(size.value, size.unit) / 1000; s.fovY = s.fovX; }
  if (size) note('scan size', size, +s.fovX.toFixed(5), 'µm');
  const rate = find(sections, SC, /^Scan rate$/i);
  if (rate) s.rate = note('scan rate', rate, rate.value, 'Hz');
  const mk = find(sections, SC, /^@?\d*:?(AFM ?Mode|Imaging ?Mode|Microscope mode|SPM ?Feedback(List)?|Feedback type)$/i);
  const mt = mk && modeOf(mk.text ?? mk.raw);
  if (mt) { s.mode = mt; s.modeFrom = 'header'; s.read.push({ what: 'mode', value: MODE_NAME[mt], unit: '', key: mk.key }); }
  else if (e.name && modeOf(e.name)) { s.mode = modeOf(e.name); s.modeFrom = 'channels'; s.read.push({ what: 'mode', value: MODE_NAME[s.mode], unit: '', key: `channel "${e.name}"` }); }
  else s.assumed.push('the mode is not named in the file: TappingMode is assumed');
  const mode = s.mode ?? 'tapping', pre = { tapping: /TM|Tapping/i, contact: /AFM|Contact/i, pft: /Peak ?Force|PFT|ScanAsyst/i }[mode];
  const other = /look ?ahead|drive|interleave|lift|potential|TR |torsion|input|LP |\bSS|Z ?mod|amplitude (i|p) ?gain|sum|bias/i;
  const gain = (word) => {
    const all = [];
    for (const sec of sections) if (SC.test(sec.name) && !/interleave/i.test(sec.name)) for (const [k] of sec.list) if (new RegExp(`${word}\\s*gain`, 'i').test(k) && !other.test(k.replace(pre, ''))) all.push(k);
    const key = all.find((k) => pre.test(k)) ?? all.find((k) => new RegExp(`^@?\\d*:?${word}\\s*gain$`, 'i').test(k)) ?? all[0];
    return key ? find(sections, SC, new RegExp('^' + key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '$')) : null;
  };
  const gi = gain('integral'), gp = gain('proportional');
  if (gi && Number.isFinite(gi.value)) s.igain = note('integral gain', gi);
  if (gp && Number.isFinite(gp.value)) s.pgain = note('proportional gain', gp);
  const k = find(sections, /scan list|image list/i, /^Spring Constant$/i, /Spring ?Const/i);
  if (k?.value > 0) s.k = note('spring constant', k, k.value, 'N/m');
  const sens = softScale(sections, 'Sens. DeflSens') ?? softScale(sections, 'Sens. Deflection');
  if (sens?.value > 0) { s.sens = toNm(sens.value, sens.unit); s.read.push({ what: 'deflection sensitivity', value: s.sens, unit: 'nm/V', key: '@Sens. DeflSens' }); }
  const fd = find(sections, SC, /^@?\d*:?Drive frequency$/i, /Cant ?Frequency/i, /Drive ?Freq/i);
  if (fd?.value > 0) s.drive = note('drive frequency', fd, /^Hz/i.test(fd.unit ?? '') ? fd.value / 1000 : fd.value, 'kHz');
  const volts = (f) => (/^mV/i.test(f.unit ?? '') ? f.value / 1000 : f.value);
  if (mode === 'tapping') {
    const a = find(sections, SC, /TM ?Set ?Amplitude/i, /Amplitude Setpoint/i);
    if (a && Number.isFinite(a.value) && s.sens) s.ampSet = note('amplitude setpoint', a, +(volts(a) * s.sens).toFixed(3), 'nm');
  } else {
    const f = mode === 'pft' ? find(sections, SC, /Peak ?Force ?Setpoint/i, /PFT ?Setpoint/i) : find(sections, SC, /AFM ?Set ?Deflection/i, /Deflection Setpoint/i);
    if (f && Number.isFinite(f.value)) {
      const soft = f.soft ? softScale(sections, f.soft) : null;
      if (/nN/i.test(f.unit ?? '')) s.force = note('force setpoint', f, f.value, 'nN');
      else if (soft && /nN/i.test(soft.unit)) s.force = note('force setpoint', f, +(volts(f) * soft.value).toFixed(4), 'nN');
      else if (s.sens && s.k) s.force = note('force setpoint', f, +(volts(f) * s.sens * s.k).toFixed(4), 'nN');
    }
    const pf = find(sections, SC, /Peak ?Force ?Freq/i);
    if (pf?.value > 0) s.pfFreq = note('PeakForce frequency', pf, /^Hz/i.test(pf.unit ?? '') ? pf.value / 1000 : pf.value, 'kHz');
  }
  return s;
}

function fromNpz(buf) {
  const files = unzip(buf), s = blank();
  if (!files['metadata.json']) throw new Error('this .npz has no metadata.json: it is not AFM-view data');
  const meta = JSON.parse(new TextDecoder().decode(files['metadata.json'])), st = meta.state ?? {}, fb = meta.feedback ?? {}, cal = meta.calibration ?? {};
  if (!String(meta.format ?? '').startsWith('afm-view-data')) throw new Error('this .npz is not AFM-view data');
  s.source = meta.simulated === false ? 'instrument (connector)' : meta.instrument ? `${meta.instrument} (simulated)` : 'AFM-view (simulated)';
  s.instrument = meta.instrument ?? meta.generator ?? null; s.date = meta.created ?? null;
  const arr = (k) => (files[`${k}.npy`] ? readNpy(files[`${k}.npy`]) : null), names = Object.keys(files).filter((f) => f.endsWith('.npy')).map((f) => f.slice(0, -4));
  s.channels = names;
  const ht = arr('height_sensor_trace'), hr = arr('height_sensor_retrace'), en = names.find((n) => /_error_trace$/.test(n))?.replace(/_trace$/, '') ?? names.find((n) => /_error_retrace$/.test(n))?.replace(/_retrace$/, '');
  const first = ht ?? hr;
  if (first) { [s.lines, s.samps] = first.shape; }
  s.height = { name: 'height_sensor', trace: ht?.data ?? null, retrace: hr?.data ?? null, unit: 'nm' };
  s.error = { name: en ?? null, trace: en ? arr(`${en}_trace`)?.data ?? null : null, retrace: en ? arr(`${en}_retrace`)?.data ?? null : null, unit: en ? meta.arrays?.[`${en}_trace`]?.units ?? meta.arrays?.[`${en}_retrace`]?.units ?? null : null, toNm: null };
  s.mode = ['tapping', 'contact', 'pft'].includes(meta.mode) ? meta.mode : modeOf(en ?? ''); s.modeFrom = 'header';
  s.fovX = cal.fov_um ?? st.scan_size_um ?? st.fov; s.fovY = s.fovX * (s.lines / s.samps);
  s.rate = cal.scan_rate_Hz ?? st.scan_rate_Hz ?? st.rate;
  s.igain = fb.integral_gain ?? st.integral_gain ?? st.igain ?? null; s.pgain = fb.proportional_gain ?? st.proportional_gain ?? st.pgain ?? null;
  s.k = meta.probe?.assumed?.k_N_m ?? st.spring_constant_N_m ?? null; s.sens = meta.probe?.assumed?.deflection_sensitivity_nm_V ?? st.deflection_sensitivity_nm_V ?? null;
  s.drive = fb.drive_kHz ?? st.drive_frequency_kHz ?? null;
  s.a0 = fb.free_amplitude_nm ?? st.free_amplitude_nm ?? null;
  s.ampSet = st.amplitude_setpoint_nm ?? (s.a0 && fb.amplitude_setpoint_ratio ? s.a0 * fb.amplitude_setpoint_ratio : null);
  s.force = fb.setpoint_force_nN ?? st.force_setpoint_nN ?? null;
  s.probe = P.PROBES[st.probe] ? st.probe : null;
  for (const [what, v, unit] of [['scan size', s.fovX, 'µm'], ['scan rate', s.rate, 'Hz'], ['integral gain', s.igain, ''], ['proportional gain', s.pgain, '']]) if (v != null) s.read.push({ what, value: v, unit, key: 'metadata.json' });
  return s;
}

// ------------------------------------------------------------------ the surface under a scan
// Fit a + b·i to d, ignoring the outliers (the edges, where trace and retrace differ because the loop lags).
function robustLine(d, n) {
  let a = median(d), b = 0, lim = Infinity;
  for (let it = 0; it < 3; it++) {
    let N = 0, sx = 0, sy = 0, sxx = 0, sxy = 0;
    const res = new Float64Array(n);
    for (let i = 0; i < n; i++) res[i] = d[i] - a - b * i;
    lim = 2.5 * mad(res) + 1e-9;
    for (let i = 0; i < n; i++) { if (Math.abs(res[i]) > lim) continue; N++; sx += i; sy += d[i]; sxx += i * i; sxy += i * d[i]; }
    if (N < 8) break;
    const den = N * sxx - sx * sx;
    if (Math.abs(den) < 1e-9) break;
    b = (N * sxy - sx * sy) / den; a = (sy - b * sx) / N;
  }
  return [a, b];
}

// What the scan tells about the surface and about the instrument, before any simulation:
//   t, r      trace and retrace on one baseline (the retrace is shifted and tilted, line by line, onto the trace)
//   H         the surface: at each pixel the direction in which the loop had settled. After an edge the tip is still
//             catching up, so its height is still changing (and its error is large); the other direction arrived
//             there over flat ground. With one direction only, H is that direction.
//   noise     the height noise per pixel (nm RMS), from trace − retrace where both had settled
//   lag       RMS of trace − retrace (nm): how much the loop's lag shows
//   unsettled the share of the frame where neither direction had settled (too fast a scan to know the surface)
export function surfaceOf(scan) {
  const n = scan.samps, L = scan.lines, T = scan.height.trace, R0 = scan.height.retrace, both = !!(T && R0);
  const t = T ? Float32Array.from(T) : null, r = R0 ? Float32Array.from(R0) : null, H = new Float32Array(n * L);
  const et = scan.error.trace, er = scan.error.retrace;
  if (!both) { H.set(t ?? r); const d2 = []; const z = t ?? r; for (let j = 0; j < L; j += Math.max(1, L >> 6)) for (let i = 1; i < n - 1; i++) d2.push(z[j * n + i - 1] - 2 * z[j * n + i] + z[j * n + i + 1]); return { n, lines: L, t, r, H, noise: mad(d2) / Math.sqrt(6), noiseIsUpperBound: true, lag: null, both }; }
  const d = new Float64Array(n), dn = [], st = new Float32Array(n * L), sr = new Float32Array(n * L);
  let lag2 = 0;
  for (let j = 0; j < L; j++) {
    const o = j * n;
    for (let i = 0; i < n; i++) d[i] = t[o + i] - r[o + i];
    const [a, b] = robustLine(d, n);
    for (let i = 0; i < n; i++) { r[o + i] += a + b * i; const dd = t[o + i] - r[o + i]; d[i] = dd; lag2 += dd * dd; }
    for (let i = 1; i < n - 1; i++) dn.push(d[i - 1] - 2 * d[i] + d[i + 1]);
    for (let i = 0; i < n; i++) { const a0 = Math.max(0, i - 1), a1 = Math.min(n - 1, i + 1); st[o + i] = Math.abs(t[o + a1] - t[o + a0]) / (a1 - a0); sr[o + i] = Math.abs(r[o + a1] - r[o + a0]) / (a1 - a0); }
  }
  const noise = mad(dn, 0) / Math.sqrt(12);
  // how unsettled each direction is: its own slope, and its error signal when that was recorded both ways
  const sub = (a) => { const out = []; for (let q = 0; q < a.length; q += Math.max(1, (a.length / 20000) | 0)) out.push(Math.abs(a[q])); return out; };
  const es = 2 * median(sub(st).concat(sub(sr))) + 1e-6, useE = !!(et && er), ee = useE ? 2 * median(sub(et).concat(sub(er))) + 1e-12 : 1;
  for (let j = 0; j < L; j++) {
    const o = j * n;
    for (let i = 0; i < n; i++) {
      // look one pixel to each side, so the choice does not flicker
      let ut = 0, ur = 0;
      for (let c = Math.max(0, i - 1); c <= Math.min(n - 1, i + 1); c++) { ut = Math.max(ut, st[o + c] / es + (useE ? Math.abs(et[o + c]) / ee : 0)); ur = Math.max(ur, sr[o + c] / es + (useE ? Math.abs(er[o + c]) / ee : 0)); }
      const wt = 1 / (1 + ut * ut * ut * ut), wr = 1 / (1 + ur * ur * ur * ur);
      H[o + i] = (wt * t[o + i] + wr * r[o + i]) / (wt + wr);
    }
  }
  // where both directions are still moving and disagree, neither had settled: the surface there is not known
  let uns = 0; const lim = 4 * Math.SQRT2 * noise + 1e-9, sl = 3 * noise + 1e-9;
  for (let q = 0; q < n * L; q++) if (Math.abs(t[q] - r[q]) > lim && st[q] > sl && sr[q] > sl) uns++;
  return { n, lines: L, t, r, H, noise, lag: Math.sqrt(lag2 / (n * L)), unsettled: uns / (n * L), both };
}

// ------------------------------------------------------------------ the surface as a specimen
// The measured surface already holds the shape of the tip that scanned it, the sample's tilt and the scanner's bow,
// so the twin scans it as it is (sim.js skips its own tip dilation and background for a measured specimen).
export function measuredSpecimen(scan, surf, material = 'Si') {
  const n = surf.n, L = surf.lines, H = surf.H, fx = scan.fovX, fy = scan.fovY, mat = P.MAT[material] ? material : 'Si';
  let lo = Infinity, hi = -Infinity; for (let q = 0; q < H.length; q += 3) { if (H[q] < lo) lo = H[q]; if (H[q] > hi) hi = H[q]; }
  return {
    name: `Measured: ${scan.name}`, short: 'Measured', measured: true, fov: fx, center: [0, 0], fovMin: Math.max(fx / 50, 0.003), fovMax: fx, tilt: [0, 0],
    truth: { range_nm: hi - lo }, scan: { name: scan.name, samps: n, lines: L, fov_um: fx },
    note: `The surface under <b>${String(scan.name).replace(/[<>&]/g, '')}</b>, ${fx} µm across, taken from the measured trace and retrace. It already holds the shape of the tip that scanned it, so the twin does not add its own.`,
    sample(x, y, o) {
      const c = P.clamp((x / fx + 0.5) * n - 0.5, 0, n - 1), rw = P.clamp((0.5 - y / fy) * L - 0.5, 0, L - 1);
      const c0 = Math.min(n - 2, c | 0), r0 = Math.min(Math.max(L - 2, 0), rw | 0), u = c - c0, v = L > 1 ? rw - r0 : 0, r1 = L > 1 ? r0 + 1 : r0;
      o.h = (H[r0 * n + c0] * (1 - u) + H[r0 * n + c0 + 1] * u) * (1 - v) + (H[r1 * n + c0] * (1 - u) + H[r1 * n + c0 + 1] * u) * v;
      o.m = mat;
    },
  };
}
// make it the exhibit's "Measured" specimen (one at a time)
export function useAsSpecimen(scan, surf, material) { P.SPECIMENS.measured = measuredSpecimen(scan, surf, material); return P.SPECIMENS.measured; }

// ------------------------------------------------------------------ the twin at the scan's settings
// The state that puts the twin where the instrument was, and what had to be assumed because the file does not say.
export function twinState(scan) {
  const mode = scan.mode ?? 'tapping', assumed = [...scan.assumed], list = PROBE_FOR[mode] ?? ['tap300'];
  const near = (key, v) => list.reduce((a, b) => (Math.abs(Math.log(P.PROBES[b][key] / v)) < Math.abs(Math.log(P.PROBES[a][key] / v)) ? b : a));
  let probe = scan.probe && list.includes(scan.probe) ? scan.probe : null;
  if (!probe) {
    if (mode === 'tapping' && scan.drive > 0) probe = near('f0', scan.drive);
    else if (scan.k > 0) probe = near('k', scan.k);
    else { probe = list[0]; assumed.push(`the probe is not described in the file: the twin uses its ${P.PROBES[probe].short} lever`); }
  }
  const st = { mode, probe, fov: scan.fovX, cx: 0, cy: 0, rate: scan.rate, px: PX_SIZES.reduce((a, b) => (Math.abs(b - scan.samps) < Math.abs(a - scan.samps) ? b : a)), clarity: 'real', paused: false, chan: 'height' };
  if (scan.igain > 0) st.igain = scan.igain; else assumed.push('the integral gain was not found in the file: the twin keeps 2');
  if (scan.pgain >= 0 && scan.pgain !== null) st.pgain = scan.pgain; else assumed.push('the proportional gain was not found in the file: the twin keeps 5');
  if (mode === 'tapping') {
    if (scan.a0 > 0) { st.a0 = scan.a0; st.rsp = scan.ampSet > 0 ? P.clamp(scan.ampSet / scan.a0, 0.2, 0.99) : 0.7; }
    else if (scan.ampSet > 0) { st.rsp = 0.7; st.a0 = P.clamp(scan.ampSet / 0.7, 2, 200); assumed.push(`the free amplitude is not in the file: a setpoint at 70 % of it is assumed (free amplitude ${st.a0.toFixed(0)} nm)`); }
    else assumed.push('the amplitude setpoint was not found: the twin keeps a 50 nm free amplitude and a 70 % setpoint');
  } else if (scan.force > 0) st.setF = P.clamp(scan.force, 0.05, 500);
  else { const k = P.PROBES[probe].k; st.setF = mode === 'pft' ? (k < 1 ? 1.5 : k < 10 ? 25 : 120) : k < 1 ? 2 : k < 10 ? 20 : 150; assumed.push(`the force setpoint was not found: the twin uses ${st.setF} nN`); }
  if (scan.pfFreq > 0) st.pfFreq = [0.5, 1, 2].reduce((a, b) => (Math.abs(b - scan.pfFreq) < Math.abs(a - scan.pfFreq) ? b : a));
  return { state: st, assumed };
}

export const describeScan = (s) => `${MODE_NAME[s.mode] ?? s.mode}, ${+s.fovX.toFixed(3)} µm, ${s.samps} × ${s.lines}, ${+s.rate.toFixed(3)} Hz` + (s.igain != null ? `, gains ${s.igain} / ${s.pgain ?? '?'}` : '');
export { median, mad };
