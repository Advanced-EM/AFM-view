// Collect what the instrument recorded and its metadata, and package it as a NumPy .npz.
// Shared by Acquire, Export data, the analyses, the Python package and the MCP server (browser and Node).
import * as P from './physics.js';
import { npy, zip, jsonBytes } from './npy.js';
import { SESSION_KEYS } from './state.js';
import { CHANNELS, fbOf, MODE_NAME } from './modes.js';

const A = (data, shape, units) => ({ data, shape, units });
// the instrument's own names for the feedback channels
const NAME = { height: 'height_sensor', error: { tap: 'amplitude_error', contact: 'deflection_error', pft: 'peak_force_error', tr: 'tr_amplitude_error' } };
export const channelName = (S, id) => (id === 'error' ? NAME.error[fbOf(S)] ?? 'error' : NAME[id] ?? id);
const errUnits = (S) => (fbOf(S) === 'pft' ? 'nN' : 'mV');

// remove the tilt of the sample and the scanner's background: 'plane' (a fitted plane) or 'line' (each line's own
// straight line, which also removes the line-to-line offsets); 'raw' leaves the height as recorded
export function flatten(src, n, how = 'plane', have = null) {
  const out = new Float32Array(src);
  if (how === 'raw') return out;
  if (how === 'line') {
    for (let j = 0; j < n; j++) {
      let sx = 0, sy = 0, sxx = 0, sxy = 0;
      for (let i = 0; i < n; i++) { const v = src[j * n + i]; sx += i; sy += v; sxx += i * i; sxy += i * v; }
      const b = (n * sxy - sx * sy) / (n * sxx - sx * sx), a = (sy - b * sx) / n;
      for (let i = 0; i < n; i++) out[j * n + i] -= a + b * i;
    }
    return out;
  }
  // least-squares plane over the lines scanned so far
  let N = 0, sx = 0, sy = 0, sz = 0, sxx = 0, syy = 0, sxy = 0, sxz = 0, syz = 0;
  for (let j = 0; j < n; j++) { if (have && !have[j]) continue; for (let i = 0; i < n; i += 2) { const z = src[j * n + i]; N++; sx += i; sy += j; sz += z; sxx += i * i; syy += j * j; sxy += i * j; sxz += i * z; syz += j * z; } }
  if (N < 3) return out;
  const mx = sx / N, my = sy / N, mz = sz / N, cxx = sxx / N - mx * mx, cyy = syy / N - my * my || 1e-9, cxy = sxy / N - mx * my, cxz = sxz / N - mx * mz, cyz = syz / N - my * mz;
  const det = cxx * cyy - cxy * cxy || 1e-9, a = (cxz * cyy - cyz * cxy) / det, b = (cyz * cxx - cxz * cxy) / det;
  for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) out[j * n + i] -= mz + a * (i - mx) + b * (j - my);
  return out;
}

export function collectData(sim, S) {
  const m = S.mode, arrays = {}, cal = {}, pr = sim.probe, c = sim.cal;
  if (m === 'setup') {
    const t = sim.tune(), th = sim.thermal(), o = sim.optics;
    arrays.tune_frequency_kHz = A(t.f, [t.f.length], 'kHz'); arrays.tune_amplitude = A(t.amp, [t.f.length], 'nm (believed)'); arrays.tune_phase = A(t.ph, [t.f.length], 'deg, phase lag');
    arrays.thermal_frequency_kHz = A(th.f, [th.f.length], 'kHz'); arrays.thermal_psd = A(th.psd, [th.f.length], 'V²/kHz, deflection');
    Object.assign(cal, { drive_kHz: +sim.drive.toFixed(4), sum_fraction: +o.sum.toFixed(3), vertical_deflection_V: +o.vert.toFixed(3), horizontal_deflection_V: +o.horz.toFixed(3) });
  } else if (sim.ch) {
    const n = sim.aux.n;
    for (const [id, , unit] of CHANNELS[m]) {
      const u = id === 'error' ? errUnits(S) : unit, nm = channelName(S, id);
      arrays[`${nm}_trace`] = A(sim.ch[id][0], [n, n], u); arrays[`${nm}_retrace`] = A(sim.ch[id][1], [n, n], u);
    }
    let done = 0; for (let j = 0; j < n; j++) done += sim.have[j];
    Object.assign(cal, { pixel_nm: (S.fov * 1000) / n, fov_um: S.fov, lines: n, lines_scanned: done, scan_rate_Hz: S.rate, fast_axis: 'x (columns)', frame_time_s: n / S.rate,
      note: 'height is as recorded (not flattened): fit a plane or flatten line by line before measuring' });
    if (m === 'fv') { const f = sim.forceCurve(); arrays.curve_z_nm = A(f.z, [f.z.length], 'nm, piezo travel past contact'); arrays.curve_approach_nN = A(f.app, [f.z.length], 'nN'); arrays.curve_retract_nN = A(f.ret, [f.z.length], 'nN'); cal.curve_at = [S.curU, S.curV]; }
    if (m === 'cafm') { const iv = sim.iv(); arrays.iv_bias_V = A(iv.V, [iv.V.length], 'V, sample bias'); arrays.iv_current_pA = A(iv.I, [iv.V.length], 'pA'); cal.iv_at = [S.curU, S.curV]; }
  }
  const state = Object.fromEntries(SESSION_KEYS.filter((k) => k !== 'mis').map((k) => [k, S[k]]));
  const meta = {
    format: 'afm-view-data/1', generator: 'Feeling with Forces (AFM-view)', created: new Date().toISOString(),
    simulated: true, mode: m, mode_name: MODE_NAME[m], specimen: sim.spec.name, calibration: cal,
    probe: { type: pr.name, nominal: { k_N_m: pr.kNom, f0_kHz: pr.f0Nom, tip_radius_nm: pr.RNom }, assumed: { k_N_m: +c.k.toFixed(4), deflection_sensitivity_nm_V: +c.s.toFixed(3), tip_radius_nm: +c.R.toFixed(2) }, coating: pr.coat },
    feedback: { kind: fbOf(S), integral_gain: S.igain, proportional_gain: S.pgain, setpoint_force_nN: S.setF, free_amplitude_nm: S.a0, amplitude_setpoint_ratio: S.rsp, drive_kHz: +sim.drive.toFixed(4) },
    arrays: Object.fromEntries(Object.entries(arrays).map(([k, v]) => [k, { shape: v.shape, units: v.units }])),
    state,
  };
  return { arrays, meta };
}

export function toNpz({ arrays, meta }) {
  const files = Object.entries(arrays).map(([k, v]) => ({ name: `${k}.npy`, bytes: npy(v.data, v.shape) }));
  files.push({ name: 'metadata.json', bytes: jsonBytes(meta) });
  return zip(files);
}
export { P };
