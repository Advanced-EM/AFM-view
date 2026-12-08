// Instrument operations on the state alone (no DOM): load a specimen, mount a probe, switch mode, change a setting.
// The exhibit calls these and then refreshes its controls; the headless drivers (tools/afmview-py,
// tools/afmview-mcp, tools/headless.mjs) call them directly, so a script sees the same instrument either way.
import * as P from './physics.js';
import { MODES, PROBE_FOR, SPEC_FOR, MAIN_CHANNEL, CHANNELS, LITHO_KINDS, fbOf } from './modes.js';
import { analyze } from './analyze.js';

export { MODES };
export const clamp = P.clamp;
export const PX_SIZES = [128, 256, 512];
export const AMP_GAINS = [1, 10, 1000, 100000];
export const FV_SIZES = [16, 32, 64];
export const PF_FREQS = [0.5, 1, 2];
const nearest = (list, v) => list.reduce((a, b) => (Math.abs(b - v) < Math.abs(a - v) ? b : a));
export const fovMax = (S, sim) => Math.min(sim.spec.fovMax, S.profile.xyRange);

// every numeric setting: [min, max, digits]; functions take the state
export const LIMITS = {
  fov: [(S, sim) => sim.spec.fovMin, fovMax, 5], rate: [0.1, 20, 2], setF: [0.05, 500, 3], a0: [2, 200, 1], rsp: [0.2, 0.99, 3], igain: [0.05, 20, 3], pgain: [0, 80, 2],
  pfAmp: [20, 300, 0], lift: [0, 300, 0], bias: [-10, 10, 2], vac: [0.1, 10, 2], ssrmF: [0.1, 20, 2], ramp: [20, 1000, 0], trig: [0.1, 500, 2], lithoF: [0.05, 20, 2], lithoV: [-12, 12, 1],
  laserX: [-1, 1, 3], laserY: [-1, 1, 3], pdV: [-1, 1, 3], pdH: [-1, 1, 3], curU: [0, 1, 4], curV: [0, 1, 4], speed: [0.1, 3, 2],
  drive: [(S, sim) => sim.probe.f0 * 0.95, (S, sim) => sim.probe.f0 * 1.05, 4],
  calK: [0.005, 500, 4], calS: [5, 500, 3], calR: [1, 200, 2],
};
const UI_ONLY = ['speed', 'showLabels', 'showLaser', 'showHood', 'autoRotate', 'paused'];
const DISPLAY = ['chan', 'dir', 'flatten', 'curU', 'curV'];

// the force setpoint an operator would start from with this probe in this mode (nN, as believed)
export function defaultForce(S) {
  const k = P.PROBES[S.probe].k;
  return S.mode === 'pft' ? (k < 1 ? 1.5 : k < 10 ? 25 : 120) : k < 1 ? 2 : k < 10 ? 20 : 150;
}
// mount a probe: a new lever out of the box, so the calibrations and the tune start over
export function probeState(S, sim, key, newOne = false) {
  if (!P.PROBES[key]) return false;
  S.probe = key; if (newOne) S.probeSeed = (S.probeSeed % 97) + 1;
  S.calK = S.calS = S.calR = null; S.drive = null;
  S.setF = defaultForce(S); S.trig = clamp(S.setF * 5, 1, 400);
  sim.invalidate('probe');
  return true;
}
const quietSpec = (S, v) => { const sp = P.SPECIMENS[v]; S.spec = v; S.fov = Math.min(sp.fov, S.profile.xyRange); [S.cx, S.cy] = sp.center ?? [0, 0]; S.curU = S.curV = 0.5; S.path = null; };
// the bias and amplifier that put the current of this specimen on scale
function electricalDefaults(S) {
  if (S.mode === 'cafm') { const tunnel = ['oxide', 'nano'].includes(S.spec); S.bias = S.spec === 'oxide' ? 4.5 : S.spec === 'nano' ? 3 : 0.2; S.amp = tunnel ? 10 : 100000; }
  if (S.mode === 'litho') S.lithoKind = LITHO_KINDS[S.spec]?.[0] ?? 'scratch';
}

// load a specimen with the field of view it was made for
export function specState(S, sim, v) {
  if (!P.SPECIMENS[v]) return false;
  quietSpec(S, v); electricalDefaults(S);
  sim.invalidate('spec');
  return true;
}

// switch mode with the probe, specimen and conditions an operator would choose for it
export function modeState(S, sim, m) {
  if (m === S.mode || !MODES.includes(m)) return false;
  S.mode = m;
  if (SPEC_FOR[m] && !SPEC_FOR[m].includes(S.spec) && !P.SPECIMENS[S.spec]?.measured) quietSpec(S, SPEC_FOR[m][0]); // a measured surface stays, whatever the mode
  if (PROBE_FOR[m] && !PROBE_FOR[m].includes(S.probe)) probeState(S, sim, PROBE_FOR[m][0]);
  S.chan = MAIN_CHANNEL[m] ?? 'height'; S.dir = 'trace'; S.setF = defaultForce(S); S.path = null;
  electricalDefaults(S);
  if (m === 'scm') { S.bias = 0; S.vac = 2; }
  if (m === 'ssrm') { S.bias = 0.5; S.ssrmF = 5; }
  if (m === 'pfm') S.vac = 3;
  if (m === 'efm') S.bias = 3;
  if (m === 'fv') S.trig = clamp(S.setF * 5, 1, 400);
  if (m === 'lfm' && S.spec === 'hopg') S.fov = Math.min(S.fov, 3);
  sim.invalidate('mode-all');
  return true;
}

// one setting, clamped to what the instrument allows; returns the value set (or null if nothing changed)
export function setState(S, sim, key, v, inv = key) {
  if (key === 'px') v = nearest(PX_SIZES, +v);
  else if (key === 'amp') v = nearest(AMP_GAINS, +v);
  else if (key === 'fvN') v = nearest(FV_SIZES, +v);
  else if (key === 'pfFreq') v = nearest(PF_FREQS, +v);
  else if (['drive', 'calK', 'calS', 'calR'].includes(key) && v === null) { /* back to the automatic tune, or to the nominal value */ }
  else if (LIMITS[key]) {
    const [lo, hi, dg] = LIMITS[key], f = (x) => (typeof x === 'function' ? x(S, sim) : x);
    v = +clamp(+v, f(lo), f(hi)).toFixed(dg);
  }
  if (key === 'chan' && !(CHANNELS[S.mode] ?? []).some((c) => c[0] === v)) return null;
  if (S[key] === v) return null;
  S[key] = v;
  if (DISPLAY.includes(key)) sim.version++;
  else if (!UI_ONLY.includes(key)) sim.invalidate(inv);
  return v;
}

// The exhibit's operation vocabulary (commands, agent tools, scripts) on the state alone: the headless
// counterpart of runOp in main.js. Returns false for operations that only make sense with a screen.
export function runOpState(S, sim, op) {
  switch (op.op) {
    case 'mode': modeState(S, sim, op.v); return true;
    case 'spec': specState(S, sim, op.v); return true;
    case 'probe': probeState(S, sim, op.v, !!op.fresh); return true;
    case 'set':
      if (op.k === 'clarity') { if (['edu', 'real'].includes(op.v)) { S.clarity = op.v; sim.invalidate('clarity'); } return true; }
      if (['darkLift', 'laserOn'].includes(op.k)) { S[op.k] = !!op.v; sim.invalidate(op.k); return true; }
      if (['kpfmMode', 'cafmFb', 'dir', 'flatten', 'lithoKind', 'lithoShape'].includes(op.k)) { S[op.k] = op.v; sim.invalidate(op.k); return true; }
      setState(S, sim, op.k, op.v); op.v = S[op.k]; return true;
    case 'zoom': setState(S, sim, 'fov', S.fov * op.f); return true;
    case 'scale': setState(S, sim, op.k, S[op.k] * op.f); return true;
    case 'stage': S.cx += op.dx ?? 0; S.cy += op.dy ?? 0; sim.invalidate('stage'); return true;
    case 'stageTo': S.cx = op.x; S.cy = op.y; sim.invalidate('stage'); return true;
    case 'cursor': S.curU = clamp(op.u, 0, 1); S.curV = clamp(op.v, 0, 1); sim.version++; return true;
    case 'engage': S.paused = !op.v; return true;
    case 'action':
      if (op.v === 'pause') { S.paused = !S.paused; return true; }
      if (op.v === 'autotune') { S.drive = null; sim.invalidate('drive'); return true; }
      if (op.v === 'autoalign') { const m = S.mis ?? {}; [S.laserX, S.laserY] = m.laser ?? [0, 0]; [S.pdV, S.pdH] = m.pd ?? [0, 0]; sim.invalidate('laser'); return true; }
      if (op.v === 'restart') { sim.invalidate('stage'); return true; }
      if (op.v === 'erase') { S.strokes = []; S.path = null; sim.invalidate('strokes'); return true; }
      return false;
    case 'write':
      try { op.result = sim.write(op.pts ?? S.path, op.kind ?? S.lithoKind); S.path = null; } catch (e) { op.error = e.message; }
      return true;
    case 'analyze':
      try { settle(S, sim); op.result = analyze(sim, S, op.v ?? undefined); op.v = op.result.analysis; } catch (e) { op.error = e.message; }
      return true;
    case 'acquire': return true; // the caller records the data
    default: return false;
  }
}

// scan until the detectors show the current settings: one complete frame (set-up mode has nothing to scan)
export function settle(S, sim, frames = 1) {
  if (S.mode === 'setup') { sim.update(0.05); return; }
  sim.ready();
  if (sim.frames >= frames) return;
  const was = S.paused; S.paused = false;
  while (sim.frames < frames) sim.frame();
  S.paused = was;
}
export { fbOf };
