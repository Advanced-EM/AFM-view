// What a Python script can do to the microscope. One implementation serves every way of running a script:
//   - the Python IDE inside the exhibit (Pyodide, js/ide.js)
//   - desktop Python driving an open exhibit (the agent bridge, method "script")
//   - desktop Python with the headless simulator (tools/headless.mjs --serve)
// The host supplies the state, the simulator and how to run one operation; this file holds the rest, so a
// script behaves the same in all three. Every call is synchronous: the simulator computes on demand.
import * as P from './physics.js';
import { collectData, toNpz, channelName } from './export.js';
import { analyze, ANALYSES, applicable } from './analyze.js';
import { parseCommand, HELP } from './voice.js';
import { MODES, settle, PX_SIZES, AMP_GAINS, FV_SIZES, PF_FREQS } from './ops.js';
import { CHANNELS, MODE_NAME, MAIN_CHANNEL, PROBE_FOR, SPEC_FOR, LITHO_KINDS, LITHO_NAME, fbOf } from './modes.js';
import { SESSION_KEYS } from './state.js';
import { PRESETS, FIELDS, newProfile } from './profile.js';
import { SCENARIOS } from './scenarios.js'; // the training tasks double as scripting challenges

export const SCRIPT_API = 1;
const SPECS = Object.keys(P.SPECIMENS);
const PROBE_KEYS = Object.keys(P.PROBES);
const SETTINGS = {
  mode: MODES.join(', '), specimen: SPECS.join(', '), probe: PROBE_KEYS.join(', '), new_probe: 'True: another probe of the same type out of the box (the calibrations and the tune start over)',
  scan_size_um: 'scan size (field of view)', scan_rate_Hz: 'lines per second, 0.1–20', lines: `${PX_SIZES.join(', ')}: lines, and samples per line`, stage_um: '[x, y] centre of the scan on the specimen',
  integral_gain: '0.05–20', proportional_gain: '0–80', amplitude_setpoint: 'fraction of the free amplitude, 0.2–0.99 (tapping, lift modes, torsional resonance)', drive_amplitude_nm: 'free amplitude, 2–200',
  setpoint_nN: 'force setpoint, 0.05–500 (contact modes: deflection; PeakForce: the peak force)', drive_kHz: 'drive frequency; None returns to the automatic tune',
  peak_force_amplitude_nm: '20–300', peak_force_frequency_kHz: PF_FREQS.join(', '),
  spring_constant_N_m: 'the calibration in use; None is the nominal value on the box', deflection_sensitivity_nm_V: 'the calibration in use; None is nominal', tip_radius_nm: 'the tip radius assumed by the modulus fit; None is nominal',
  lift_nm: 'lift height, 0–300', bias_V: 'sample bias, −10 to 10', ac_bias_V: 'AC drive, 0.1–10', amplifier_pA_V: `current amplifier gain: ${AMP_GAINS.join(', ')}`, ssrm_force_uN: 'SSRM contact force, 0.1–20',
  kpfm_mode: 'am or fm', cafm_feedback: 'contact or tr (TR-TUNA)', dark_lift: 'laser off during the lift pass, True or False', laser_on: 'True or False',
  ramp_nm: 'force curve ramp size, 20–1000', trigger_nN: 'force curve trigger force, 0.1–500', fv_points: `force volume grid: ${FV_SIZES.join(', ')}`,
  litho_kind: Object.keys(LITHO_NAME).join(', '), litho_force_uN: 'ploughing force, 0.05–20', litho_bias_V: 'tip bias while writing, −12 to 12',
  laser_x: 'laser spot along the lever, −1 to 1', laser_y: 'laser spot across the lever, −1 to 1', detector_vertical: 'photodetector position, −1 to 1', detector_horizontal: 'photodetector position, −1 to 1',
  channel: 'the channel on screen (a channel of the mode)', direction: 'trace or retrace', flatten: 'raw, plane or line (the display; acquired heights are as recorded)', cursor: '[u, v] image fractions: where curves and I–V are taken',
  realistic: 'noise and drift as on the instrument (True) or the clean view', scanning: 'True (engaged, scanning) or False (withdrawn)',
};
const KEY = { scan_size_um: 'fov', scan_rate_Hz: 'rate', lines: 'px', integral_gain: 'igain', proportional_gain: 'pgain', amplitude_setpoint: 'rsp', drive_amplitude_nm: 'a0', setpoint_nN: 'setF',
  peak_force_amplitude_nm: 'pfAmp', peak_force_frequency_kHz: 'pfFreq', lift_nm: 'lift', bias_V: 'bias', ac_bias_V: 'vac', amplifier_pA_V: 'amp', ssrm_force_uN: 'ssrmF', ramp_nm: 'ramp', trigger_nN: 'trig', fv_points: 'fvN',
  litho_force_uN: 'lithoF', litho_bias_V: 'lithoV', laser_x: 'laserX', laser_y: 'laserY', detector_vertical: 'pdV', detector_horizontal: 'pdH' };
// None is a value for these: the automatic tune, the nominal calibration
const NULLABLE = { drive_kHz: 'drive', spring_constant_N_m: 'calK', deflection_sensitivity_nm_V: 'calS', tip_radius_nm: 'calR' };
const CHOICE = { direction: ['dir', ['trace', 'retrace']], flatten: ['flatten', ['raw', 'plane', 'line']], kpfm_mode: ['kpfmMode', ['am', 'fm']], cafm_feedback: ['cafmFb', ['contact', 'tr']], litho_kind: ['lithoKind', Object.keys(LITHO_NAME)] };
const BOOL = { dark_lift: 'darkLift', laser_on: 'laserOn' };
const ALL_CHANNELS = [...new Set(Object.values(CHANNELS).flat().map((c) => c[0]))];
// settings that change the picture on screen but not what the instrument records
const DISPLAY_KEYS = ['chan', 'dir', 'flatten', 'curU', 'curV'];

// S (optional) is the state the operations will run on: new_probe without a probe type needs it
export function settingsToOps(a, S) {
  const bad = Object.keys(a).filter((k) => !(k in SETTINGS));
  if (bad.length) throw new Error(`unknown setting ${bad.join(', ')}. Settings: ${Object.keys(SETTINGS).join(', ')}`);
  const ops = [], number = (k) => { if (typeof a[k] === 'boolean' || a[k] === '' || !Number.isFinite(+a[k])) throw new Error(`${k} must be a number`); return +a[k]; };
  // specimen, mode and probe first (each sets sensible conditions), then the calibration, then everything else
  if (a.specimen !== undefined) { if (!SPECS.includes(a.specimen)) throw new Error(`specimen must be one of ${SPECS.join(', ')}`); ops.push({ op: 'spec', v: a.specimen }); }
  if (a.mode !== undefined) { if (!MODES.includes(a.mode)) throw new Error(`mode must be one of ${MODES.join(', ')}`); ops.push({ op: 'mode', v: a.mode }); }
  if (a.probe !== undefined && !PROBE_KEYS.includes(a.probe)) throw new Error(`probe must be one of ${PROBE_KEYS.join(', ')}`);
  if (a.new_probe) { const v = a.probe ?? S?.probe; if (!v) throw new Error('new_probe needs the probe type: set probe as well'); ops.push({ op: 'probe', v, fresh: true }); }
  else if (a.probe !== undefined) ops.push({ op: 'probe', v: a.probe });
  for (const [k, sk] of Object.entries(NULLABLE)) if (a[k] !== undefined) { if (a[k] !== null && !(number(k) > 0)) throw new Error(`${k} must be positive, or None`); ops.push({ op: 'set', k: sk, v: a[k] === null ? null : +a[k] }); }
  for (const [k, sk] of Object.entries(KEY)) if (a[k] !== undefined) ops.push({ op: 'set', k: sk, v: number(k) });
  if (a.stage_um !== undefined) { const [x, y] = Array.isArray(a.stage_um) ? a.stage_um : []; if (!Number.isFinite(x) || !Number.isFinite(y)) throw new Error('stage_um must be [x, y] in µm'); ops.push({ op: 'stageTo', x, y }); }
  for (const [k, [sk, list]] of Object.entries(CHOICE)) if (a[k] !== undefined) { if (!list.includes(a[k])) throw new Error(`${k} must be ${list.join(', ')}`); ops.push({ op: 'set', k: sk, v: a[k] }); }
  for (const [k, sk] of Object.entries(BOOL)) if (a[k] !== undefined) ops.push({ op: 'set', k: sk, v: !!a[k] });
  if (a.realistic !== undefined) ops.push({ op: 'set', k: 'clarity', v: a.realistic ? 'real' : 'edu' });
  if (a.cursor !== undefined) { const [u, v] = Array.isArray(a.cursor) ? a.cursor : []; if (!Number.isFinite(u) || !Number.isFinite(v)) throw new Error('cursor must be [u, v], fractions of the image'); ops.push({ op: 'cursor', u, v }); }
  if (a.channel !== undefined) { if (!ALL_CHANNELS.includes(a.channel)) throw new Error(`channel must be one of ${ALL_CHANNELS.join(', ')}`); ops.push({ op: 'set', k: 'chan', v: a.channel }); }
  if (a.scanning !== undefined) ops.push({ op: 'engage', v: !!a.scanning });
  return ops;
}

const r4 = (v, d = 4) => (Number.isFinite(v) ? +(+v).toFixed(d) : null);
// what an operator (or an agent) sees on the instrument: no hidden value is in here
export function stateSummary(S, sim) {
  const pr = sim.probe, c = sim.cal, o = sim.optics, raster = S.mode !== 'setup';
  let done = 0; if (raster && sim.have) for (let j = 0; j < sim.have.length; j++) done += sim.have[j];
  const f = sim.flags ?? {}, scanning = raster && S.mode !== 'fv' && 'rmsErr' in f;
  return {
    mode: S.mode, mode_name: MODE_NAME[S.mode], specimen: S.spec, specimen_name: sim.spec.name,
    probe: { type: S.probe, name: pr.name, coating: pr.coat, nominal: { k_N_m: pr.kNom, f0_kHz: pr.f0Nom, tip_radius_nm: pr.RNom, deflection_sensitivity_nm_V: r4(pr.sNom, 3) },
      assumed: { k_N_m: r4(c.k), deflection_sensitivity_nm_V: r4(c.s, 3), tip_radius_nm: r4(c.R, 2) }, calibrated: { spring_constant: S.calK != null, deflection_sensitivity: S.calS != null, tip_radius: S.calR != null } },
    feedback: { kind: fbOf(S), integral_gain: S.igain, proportional_gain: S.pgain, setpoint_nN: S.mode === 'ssrm' ? S.ssrmF * 1000 : S.setF, amplitude_setpoint: S.rsp, drive_amplitude_nm: S.a0, drive_kHz: r4(sim.drive), drive_auto: S.drive == null,
      peak_force_amplitude_nm: S.pfAmp, peak_force_frequency_kHz: S.pfFreq },
    scan: { size_um: S.fov, rate_Hz: S.rate, lines: S.px, pixel_nm: r4((S.fov * 1000) / S.px, 3), stage_um: [r4(S.cx), r4(S.cy)], frame_time_s: r4(S.px / S.rate, 1), scanning: raster && !S.paused,
      frames_completed: raster ? sim.frames : 0, lines_scanned: done },
    optics: { laser_on: !!S.laserOn, sum: r4(o.sum, 3), vertical_deflection_V: r4(o.vert, 3), horizontal_deflection_V: r4(o.horz, 3), laser_xy: [S.laserX, S.laserY], detector_vh: [S.pdV, S.pdH] },
    electrical: { bias_V: S.bias, ac_bias_V: S.vac, amplifier_pA_V: S.amp, lift_nm: S.lift, kpfm_mode: S.kpfmMode, cafm_feedback: S.cafmFb, dark_lift: !!S.darkLift, ssrm_force_uN: S.ssrmF },
    spectroscopy: { ramp_nm: S.ramp, trigger_nN: S.trig, fv_points: S.fvN, cursor: [S.curU, S.curV] },
    lithography: { kind: S.lithoKind, force_uN: S.lithoF, bias_V: S.lithoV, strokes: S.strokes.length, kinds_here: LITHO_KINDS[S.spec] ?? [] },
    display: { channel: S.chan, direction: S.dir, flatten: S.flatten },
    channels: (CHANNELS[S.mode] ?? []).map(([id, label, unit]) => ({ id, array: channelName(S, id), label, unit: id === 'error' && fbOf(S) === 'pft' ? 'nN' : unit })),
    analyses: applicable(S),
    // how the feedback loop is doing on the last line scanned, and what the operator should notice
    flags: scanning ? { engaged: !!f.engaged, oscillation: r4(f.ring), error_sign_changes: r4(f.osc, 3), off_surface: r4(f.off, 3), amplifier_saturated: r4(f.sat, 3), attractive: r4(f.attr, 3), rms_error: r4(f.rmsErr), deformation_nm: r4(f.def, 3) } : null,
    warning: raster ? sim.warn ?? null : null,
    clarity: S.clarity, instrument: S.profile.name,
  };
}

const plain = (html) => String(html).replace(/<kbd>(.*?)<\/kbd>/g, '$1').replace(/<[^>]+>/g, '').replace(/&amp;/g, '&').replace(/\\'/g, "'").replace(/\s+/g, ' ').trim();
const list = (a, d = 4) => Array.from(a, (v) => +v.toFixed(d));
const frac = (v, name) => { if (!(Number.isFinite(+v) && +v >= 0 && +v <= 1)) throw new Error(`${name} must be a fraction of the image, 0–1`); return +v; };
// a measurement without the simulator's own answer (challenges keep it hidden)
const measuredOnly = (r) => ({ ...r, rows: r.rows.map(({ label, value, unit, text }) => ({ label, value, unit, text })) });

export class ScriptCore {
  // host: { name, S, sim, run(op) → description or result, busy() → reason | null, refresh(), scenarioApi, scenarios (optional: the training tasks, default js/scenarios.js) }
  constructor(host) { this.h = host; this.ch = null; this.sig = null; }
  get S() { return this.h.S; }
  get sim() { return this.h.sim; }
  get scenarios() { return this.h.scenarios ?? SCENARIOS; }
  guard() { const b = this.h.busy?.(); if (b) throw new Error(b); }
  run(op) { return this.h.run(op); }
  // Scan until a complete frame shows the instrument as it is set now. ops.settle() alone stops at the first complete
  // frame, even one scanned before a gain, a setpoint or a calibration changed, so a change restarts the frame here.
  settled(frames = 1, fresh = false) {
    const S = this.S, sim = this.sim;
    const sig = JSON.stringify(SESSION_KEYS.filter((k) => !DISPLAY_KEYS.includes(k)).map((k) => S[k]));
    const touched = sim.frames > 0 || sim.line > 0 || sim.fvk > 0 || !!sim.have?.[0];
    if (S.mode !== 'setup' && (fresh || sig !== this.sig) && touched && !sim.stale?.grid) sim.invalidate('stage');
    settle(S, sim, Math.max(1, Math.min(8, frames | 0)));
    this.sig = sig;
  }

  // ---------------------------------------------------------------- calls (each takes one object of arguments)
  info() {
    const sc = this.scenarios;
    return {
      api: SCRIPT_API, backend: this.h.name, modes: Object.fromEntries(MODES.map((m) => [m, MODE_NAME[m]])), specimens: Object.fromEntries(SPECS.map((k) => [k, P.SPECIMENS[k].name])),
      probes: Object.fromEntries(PROBE_KEYS.map((k) => [k, P.PROBES[k].name])), channels: Object.fromEntries(MODES.map((m) => [m, CHANNELS[m].map((c) => c[0])])), main_channel: MAIN_CHANNEL,
      probes_for: PROBE_FOR, specimens_for: SPEC_FOR, lithography: LITHO_KINDS, settings: SETTINGS, analyses: Object.fromEntries(Object.entries(ANALYSES).map(([k, v]) => [k, v.desc])),
      challenges: Object.keys(sc).map((id) => ({ id, title: sc[id].title })), profiles: Object.fromEntries(Object.entries(PRESETS).map(([k, v]) => [k, v.name])),
      webgpu: typeof navigator !== 'undefined' && !!navigator.gpu, compute: 'cpu',
    };
  }
  state() { return { ...stateSummary(this.S, this.sim), challenge: this.ch?.id ?? null }; }
  // the settings by the names set() takes; the calibration and the drive frequency are the values in use
  get({ keys } = {}) {
    const S = this.S, c = this.sim.cal, all = { mode: S.mode, specimen: S.spec, probe: S.probe, stage_um: [S.cx, S.cy], cursor: [S.curU, S.curV], channel: S.chan, realistic: S.clarity === 'real', scanning: !S.paused,
      drive_kHz: r4(this.sim.drive), spring_constant_N_m: c.k, deflection_sensitivity_nm_V: c.s, tip_radius_nm: c.R };
    for (const [k, sk] of Object.entries(KEY)) all[k] = S[sk];
    for (const [k, [sk]] of Object.entries(CHOICE)) all[k] = S[sk];
    for (const [k, sk] of Object.entries(BOOL)) all[k] = !!S[sk];
    if (keys === undefined) return all;
    const bad = [keys].flat().filter((k) => !(k in all));
    if (bad.length) throw new Error(`unknown setting ${bad.join(', ')}. Settings: ${Object.keys(all).join(', ')}`);
    return Object.fromEntries([keys].flat().map((k) => [k, all[k]]));
  }
  set(a = {}) {
    this.guard();
    const done = settingsToOps(a, this.S).map((op) => this.run(op));
    if (a.channel !== undefined && this.S.chan !== a.channel) throw new Error(`${this.S.mode} mode does not record the channel ${a.channel}: it has ${(CHANNELS[this.S.mode] ?? []).map((c) => c[0]).join(', ') || 'none'}`);
    this.h.refresh?.();
    return done;
  }
  command({ text } = {}) {
    this.guard();
    const S = this.S, r = parseCommand(String(text ?? ''), { paused: S.paused, mode: S.mode, probe: S.probe, fov: S.fov, cafmFb: S.cafmFb });
    if (!r.ops) return r.help ? { understood: false, text, help: HELP } : { understood: false, text };
    const done = r.ops.filter((op) => op.op !== 'export').map((op) => this.run(op));
    this.h.refresh?.();
    return { understood: true, done };
  }
  // the instrument's own buttons (autotune and autoalign are disabled in challenges that test your own)
  action({ name } = {}) {
    this.guard();
    const op = { autotune: { op: 'action', v: 'autotune' }, autoalign: { op: 'action', v: 'autoalign' }, restart: { op: 'action', v: 'restart' }, erase: { op: 'action', v: 'erase' }, engage: { op: 'engage', v: true }, withdraw: { op: 'engage', v: false } }[name];
    if (!op) throw new Error('action must be autotune, autoalign, restart, erase, engage or withdraw');
    if (this.ch && (this.scenarios[this.ch.id].blocked ?? []).includes(name)) throw new Error(`${name} is disabled in the ${this.ch.id} challenge: that is the job of your script`);
    const done = this.run(op);
    if (done?.error) throw new Error(done.error);
    this.h.refresh?.();
    return { done, drive_kHz: r4(this.sim.drive), laser_sum: r4(this.sim.optics.sum, 3) };
  }
  // the digital twin's instrument profile: read it, pick a preset, or change fields (calibrations)
  profile(a = {}) {
    if (Object.keys(a).length) {
      this.guard();
      if (a.preset !== undefined) { if (!PRESETS[a.preset]) throw new Error(`preset must be one of ${Object.keys(PRESETS).join(', ')}`); this.S.profile = newProfile(a.preset); }
      for (const [k, v] of Object.entries(a)) {
        if (k === 'preset') continue;
        const f = FIELDS.find((x) => x[0] === k);
        if (!f) throw new Error(`unknown profile field ${k}: ${FIELDS.map((x) => x[0]).join(', ')}`);
        if (!(+v >= f[3] && +v <= f[4])) throw new Error(`${f[1]} must be within ${f[3]}–${f[4]} ${f[2]}`);
        this.S.profile[k] = +v;
      }
      this.sim.invalidate('all'); this.h.refresh?.();
    }
    return structuredClone(this.S.profile);
  }
  // record the scan: every channel of the mode, trace and retrace, as a NumPy .npz (bytes), with shapes, units and metadata.
  // A complete frame is scanned first with the settings as they are; fresh=True scans a new one even if nothing changed.
  acquire({ frames, fresh } = {}) {
    this.guard();
    this.settled(frames ?? 1, !!fresh);
    const data = collectData(this.sim, this.S);
    if (!Object.keys(data.arrays).length) throw new Error(`nothing to record in ${this.S.mode} mode yet`);
    const main = MAIN_CHANNEL[this.S.mode] ? `${channelName(this.S, MAIN_CHANNEL[this.S.mode])}_trace` : Object.keys(data.arrays)[0];
    return { npz: toNpz(data), arrays: Object.fromEntries(Object.entries(data.arrays).map(([k, v]) => [k, { shape: v.shape, units: v.units }])), main, meta: data.meta, warning: this.S.mode === 'setup' ? null : this.sim.warn ?? null };
  }
  // measure the recorded data (js/analyze.js); apply=True puts a calibration it found (spring constant, sensitivity) to use
  analyze({ name, apply } = {}) {
    this.guard();
    this.settled();
    const r = analyze(this.sim, this.S, name ?? undefined);
    if (apply && r.apply) { for (const [k, v] of Object.entries(r.apply)) this.run({ op: 'set', k, v }); this.h.refresh?.(); }
    return this.ch ? measuredOnly(r) : r;
  }
  // advance the live scan n display steps of 50 ms; settle() scans until a complete frame shows the current settings
  step({ n = 1 } = {}) { const k = Math.max(1, Math.min(4000, n | 0)); for (let i = 0; i < k; i++) this.sim.update(0.05); return { time_s: +(this.sim.clock ?? 0).toFixed(2), frames_completed: this.sim.frames, line: this.sim.line }; }
  settle({ frames, fresh } = {}) {
    this.guard();
    this.settled(frames ?? 1, !!fresh);
    const s = stateSummary(this.S, this.sim);
    return { frames_completed: s.scan.frames_completed, lines_scanned: s.scan.lines_scanned, flags: s.flags, warning: s.warning };
  }

  // ---------------------------------------------------------------- spectroscopy at a point (u, v: fractions of the image; default the cursor)
  at({ u, v }) { if (u === undefined && v === undefined) return; this.guard(); this.run({ op: 'cursor', u: frac(u, 'u'), v: frac(v, 'v') }); }
  // a force–distance curve as the instrument reports it: forces use the spring constant and sensitivity in use
  force_curve({ u, v, points, ramp_nm, trigger_nN } = {}) {
    const S = this.S, uu = u === undefined ? S.curU : frac(u, 'u'), vv = v === undefined ? S.curV : frac(v, 'v');
    const c = this.sim.forceCurve(uu, vv, Math.max(16, Math.min(2000, points ?? 160)), { ramp: ramp_nm, trig: trigger_nN });
    return { z_nm: list(c.z), approach_nN: list(c.app), retract_nN: list(c.ret), at: [uu, vv], trigger_nN: c.trig, units: { z_nm: 'piezo travel past contact (+ pushes in)', force: 'nN, with the spring constant and deflection sensitivity in use' } };
  }
  // the cantilever tune: amplitude and phase against drive frequency
  tune({ points } = {}) {
    const t = this.sim.tune(Math.max(16, Math.min(4000, points ?? 240)));
    // where the automatic tune would put the drive is not said in a challenge that asks for a tune by hand
    const own = this.ch && (this.scenarios[this.ch.id].blocked ?? []).includes('autotune');
    return { frequency_kHz: list(t.f), amplitude_nm: list(t.amp), phase_deg: list(t.ph, 3), drive_kHz: r4(t.drive), ...(own ? {} : { auto_drive_kHz: r4(t.auto) }) };
  }
  // the thermal noise spectrum of the free lever, in detector volts (the deflection sensitivity turns it into nm)
  thermal({ points, averages } = {}) {
    const t = this.sim.thermal(Math.max(32, Math.min(8000, points ?? 400)), Math.max(1, Math.min(10000, averages ?? 60)));
    return { frequency_kHz: list(t.f), psd_V2_per_kHz: Array.from(t.psd), units: t.units ?? 'V²/kHz', kT_aJ: P.KT };
  }
  // current against sample bias at the cursor (C-AFM, TUNA)
  iv({ u, v, points } = {}) {
    this.at({ u, v });
    const c = this.sim.iv(Math.max(11, Math.min(2001, points ?? 121)));
    return { bias_V: list(c.V), current_pA: list(c.I, 5), at: [this.S.curU, this.S.curV], amplifier_pA_V: this.S.amp };
  }
  // the piezoresponse switching loop at the cursor: amplitude and phase against tip bias, up and back
  pfm_loop({ u, v, points } = {}) {
    this.at({ u, v });
    const c = this.sim.pfmLoop(Math.max(10, Math.min(1000, points ?? 100)));
    return { bias_V: list(c.V), amplitude_pm: list(c.amp), phase_deg: list(c.ph, 1), at: [this.S.curU, this.S.curV] };
  }

  // ---------------------------------------------------------------- lithography and manipulation
  // write along a path of [x, y] points (µm on the specimen, as stage_um) with the tip: scratch, oxidize, pole or push
  write({ points, kind, force_uN, bias_V } = {}) {
    this.guard();
    if (!Array.isArray(points) || points.length < 2 || points.some((p) => !Array.isArray(p) || !Number.isFinite(p[0]) || !Number.isFinite(p[1]))) throw new Error('points must be at least two [x, y] positions in µm on the specimen');
    if (kind !== undefined && !LITHO_NAME[kind]) throw new Error(`kind must be ${Object.keys(LITHO_NAME).join(', ')}`);
    if (force_uN !== undefined) this.run({ op: 'set', k: 'lithoF', v: +force_uN });
    if (bias_V !== undefined) this.run({ op: 'set', k: 'lithoV', v: +bias_V });
    const op = { op: 'write', pts: points.map((p) => [+p[0], +p[1]]), kind: kind ?? this.S.lithoKind }, n = this.S.strokes.length;
    this.h.run(op);
    if (op.error) throw new Error(op.error);
    // a host whose executor does not report back: write here if it did not
    const r = op.result ?? (this.S.strokes.length > n ? { kind: op.kind, done: 'written', stroke: this.S.strokes.at(-1) } : this.sim.write(op.pts, op.kind));
    this.h.refresh?.();
    return { kind: r.kind, done: r.done, stroke: structuredClone(r.stroke), strokes: this.S.strokes.length };
  }
  // what the simulator knows to be true: the probe on the holder, the specimen, the scanner. Hidden while a training
  // task runs in the exhibit, and during a challenge (reveal() shows what the challenge hid).
  truth() {
    this.guard();
    if (this.ch) throw new Error(`the true values stay hidden during the ${this.ch.id} challenge: reveal() shows what it hid`);
    const t = this.sim.truth(), p = this.S.profile;
    return { probe: { k_N_m: t.k, deflection_sensitivity_nm_V: t.invols, tip_radius_nm: t.R, f0_kHz: t.f0, Q: t.Q }, specimen: structuredClone(this.sim.spec.truth ?? {}), surface_rq_nm: t.rq_surface,
      scanner: { xCal: p.xCal, yCal: p.yCal, zCal: p.zCal, ortho_deg: p.ortho } };
  }

  // ---------------------------------------------------------------- challenges: a training task's hidden misalignment, scored
  challenge({ id, seed } = {}) {
    this.guard();
    const all = this.scenarios, ids = Object.keys(all);
    if (!ids.length) throw new Error('this build has no challenges');
    if (!ids.includes(id)) throw new Error(`challenge must be one of ${ids.join(', ')}`);
    if (!this.h.scenarioApi) throw new Error('this host has no scenario API');
    const sc = all[id], s = Number.isInteger(seed) ? seed : (Math.random() * 2 ** 31) | 0;
    // the instrument as it was, restored by end_challenge (a new challenge keeps the first snapshot)
    this.saved ??= structuredClone(Object.fromEntries(SESSION_KEYS.filter((k) => k !== 'mis').map((k) => [k, this.S[k]])));
    const info = sc.setup(this.h.scenarioApi, P.mulberry32(s)) ?? {};
    this.sim.invalidate('all');
    this.h.refresh?.();
    this.ch = { id, seed: s, ...info };
    // the target holds the task's goals and tolerances, which its brief states too; what it hid stays in ch.hidden until reveal()
    return { id, seed: s, title: sc.title, task: plain(sc.brief ?? sc.short ?? ''), target: structuredClone(info.target ?? {}) };
  }
  score() {
    if (!this.ch) throw new Error('no challenge is running: call challenge() first');
    this.settled(1);
    // how far the instrument is from the goal, without the hidden values themselves (reveal() gives those)
    return Object.fromEntries(Object.entries(this.scenarios[this.ch.id].metrics(this.h.scenarioApi, this.ch)).filter(([k]) => !k.startsWith('true_')));
  }
  reveal() {
    if (!this.ch) throw new Error('no challenge is running');
    return { id: this.ch.id, seed: this.ch.seed, hidden: this.ch.hidden };
  }
  end_challenge() {
    const was = this.ch?.id ?? null;
    this.ch = null; this.S.mis = null;
    if (this.saved) {
      const st = this.saved; this.saved = null;
      if (this.h.scenarioApi?.restoreState) this.h.scenarioApi.restoreState({ ...st, mis: null });
      else { Object.assign(this.S, structuredClone(st)); this.S.mis = null; }
    }
    this.sim.invalidate('all'); this.h.refresh?.();
    return { ended: was, restored: true };
  }

  // one entry point for remote callers (desktop Python): only these names can be called
  call(name, args = {}) {
    if (!CALLS.includes(name)) throw new Error(`unknown call ${name}`);
    return this[name](args ?? {});
  }
}
export const CALLS = ['info', 'state', 'get', 'set', 'command', 'action', 'profile', 'acquire', 'analyze', 'step', 'settle', 'force_curve', 'tune', 'thermal', 'iv', 'pfm_loop', 'write', 'truth', 'challenge', 'score', 'reveal', 'end_challenge'];

// bytes ↔ base64 for transports that carry JSON
export function b64(bytes) { let s = ''; for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000)); return typeof btoa === 'function' ? btoa(s) : Buffer.from(bytes).toString('base64'); }
