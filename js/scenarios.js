// Training scenarios: operator tasks with a hidden answer, recorded (with consent) for behavior research.
// Each scenario hides something the controls do not show (a seeded laser and photodetector misalignment in S.mis, a
// detuned drive, a badly tuned loop, or a probe whose true stiffness and sensitivity are not the values on its box)
// and defines metrics the participant never sees until the end: how far the true instrument is from the target.
// The same scenarios run as scripting challenges (js/scripting.js), headless or in the exhibit: nothing here needs
// a document until a screen is shown.
import * as P from './physics.js';
import { Recorder } from './telemetry.js';
import { SHARE } from './config.js';
import { SESSION_KEYS } from './state.js';
import { newProfile } from './profile.js';
import { flatten } from './export.js';
import { analyze } from './analyze.js';
import { specState, modeState, probeState } from './ops.js';

const DOM = typeof document !== 'undefined';
const esc = (t) => String(t).replace(/[<>&"]/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;' })[c]);
const store = (k, v) => { try { if (v === undefined) return localStorage.getItem(k); localStorage.setItem(k, v); } catch {} return null; };
const r1 = (v, d = 1) => +(+v).toFixed(d);
const sgn = (rng) => (rng() < 0.5 ? -1 : 1);
const pct = (v) => `${v >= 0 ? '+' : '−'}${Math.abs(v).toFixed(1)} %`;
// 1 inside the tolerance (x ≤ 1), falling off smoothly outside it
const within = (x, w) => (x <= 1 ? 1 : Math.exp(-(((x - 1) / w) ** 2)));

// ---------------------------------------------------------------------------------------------- thresholds
// Feedback task, calibrated headless on the grating (30 µm, 256 lines, tapping, 40 N/m lever): the RMS difference of
// plane-flattened trace and retrace is 22–28 nm at integral gain 2–5 and 1 Hz (16–21 nm at 0.5 Hz, 29–39 nm at
// 2 Hz), 36–61 nm at gain 0.3–1 and 1 Hz, 44 nm at gain 0.3 and 0.5 Hz. The walls alone leave about 14 nm, because
// each pass meets them from its own side. Ringing (Z motion within a pixel of flat surface, the largest of a frame)
// stays under 0.03 nm up to gain 6 at 1 Hz, reaches 0.16 nm at 7.5, 2 nm at 9 and 5–20 nm from 10 (the instrument
// warns above 0.3 nm). So gains 2–5 pass at 1 Hz or slower, gain 5 just passes at 2 Hz, 0.3 and 12 never do.
export const FEEDBACK = { diff_nm: 30, ring_nm: 0.1, rate_Hz: 0.5, fov_um: [25, 35], px: 256, step_tol: 0.1 };
// Calibration and modulus tasks: the tolerances of the task, and how far off the box label of the hidden probe must be
export const CALIBRATE = { sens: 0.05, k: 0.1, probes: ['tap150', 'scanasyst', 'ptir', 'contact'] };
export const MODULUS = { tol: 0.25 };
// Alignment task
export const ALIGN = { sum: 0.9, defl_V: 0.5, drop: [0.02, 0.1] };

// ---------------------------------------------------------------------------------------------- helpers
// the instrument every task starts from: the standard scanner, nothing written on the specimen, nothing hidden,
// knobs centred, nominal calibrations and the default loop
function baseline(api) {
  Object.assign(api.S, { profile: newProfile('icon'), strokes: [], path: null, mis: null, laserX: 0, laserY: 0, pdV: 0, pdH: 0, drive: null, calK: null, calS: null, calR: null,
    a0: 50, rsp: 0.7, igain: 2, pgain: 5, px: 256, rate: 1, clarity: 'edu', paused: false, dir: 'trace', flatten: 'plane', curU: 0.5, curV: 0.5, laserOn: true, darkLift: false });
}
// mount one particular probe out of the box, chosen so that `ok(true properties)` holds; the calibrations start over
function mount(api, rng, key, ok = () => true) {
  const { S, sim } = api;
  let seed = 1;
  for (let i = 0; i < 400; i++) { seed = 1 + Math.floor(rng() * 97); if (ok(P.probeTrue(key, seed))) break; }
  S.probeSeed = seed;
  probeState(S, sim, key);
  return P.probeTrue(key, seed);
}
const off = (a, b) => Math.abs(a / b - 1);

// what the frame says about the feedback loop: the RMS difference between plane-flattened trace and retrace height
// over the lines scanned (the two passes see the same surface, so what is left is what the loop did not follow), and
// the height of the step between the two levels of the image (nm)
export function frameStats(sim) {
  const n = sim.aux.n, have = sim.have, a = flatten(sim.ch.height[0], n, 'plane', have), b = flatten(sim.ch.height[1], n, 'plane', have);
  let s = 0, N = 0, lo = 1e9, hi = -1e9;
  for (let j = 0; j < n; j++) {
    if (!have[j]) continue;
    for (let i = 0; i < n; i++) { const v = a[j * n + i], d = v - b[j * n + i]; s += d * d; if (v < lo) lo = v; if (v > hi) hi = v; }
    N += n;
  }
  if (!N) return { diff: 0, step: 0, lines: 0 };
  // two levels by k-means on a subsample
  let c0 = lo, c1 = hi;
  for (let k = 0; k < 8; k++) {
    let s0 = 0, n0 = 0, s1 = 0, n1 = 0; const mid = (c0 + c1) / 2;
    for (let j = 0; j < n; j += 2) { if (!have[j]) continue; for (let i = 0; i < n; i += 3) { const v = a[j * n + i]; if (v < mid) { s0 += v; n0++; } else { s1 += v; n1++; } } }
    c0 = n0 ? s0 / n0 : c0; c1 = n1 ? s1 / n1 : c1;
  }
  return { diff: Math.sqrt(s / N), step: c1 - c0, lines: N / n };
}
// follow the raster between calls: how many lines have been scanned since the loop settings last changed, and the
// largest ringing seen on them. Called every frame in the exhibit (tick) and whenever the metrics are asked for, so a
// headless script that sets the gains, scans and then asks is counted from its last question.
function watch(api, sc) {
  const { S, sim } = api, n = sim.aux.n, w = (sc.fb ??= { key: null, aux: null, since: 0, total: 0, ring: [0, 0], frames: 0 });
  const key = [S.mode, S.spec, S.probe, S.probeSeed, S.igain, S.pgain, S.rate, S.rsp, S.a0, S.drive, S.clarity].join('|');
  const total = sim.frames * n + (sim.up ? n - 1 - sim.line : sim.line);
  if (sim.aux !== w.aux) Object.assign(w, { aux: sim.aux, key, since: 0, ring: [0, 0], frames: sim.frames });       // the scan started over
  else if (key !== w.key) Object.assign(w, { key, since: Math.min(w.total, total), ring: [0, 0], frames: sim.frames }); // changed since the last look
  if (sim.frames !== w.frames) { w.frames = sim.frames; w.ring = [0, w.ring[0]]; } // keep the last frame and the one being scanned
  if (total > w.since) w.ring[0] = Math.max(w.ring[0], sim.flags?.ring ?? 0);
  w.total = total;
  return { lines: total - w.since, n, ring: Math.max(w.ring[0], w.ring[1]) };
}
// what "Modulus of each phase" reads on the frame as it is (null when there is nothing to measure)
function reading(api) {
  const { S, sim } = api;
  if (!['pft', 'harmonix', 'fv'].includes(S.mode) || !sim.ch?.modulus || sim.stale.grid || sim.frames < 1) return null;
  try { return measured(api, analyze(sim, S, 'measure_modulus')); } catch { return null; }
}
function measured(api, r) {
  const { S, sim } = api, p = sim.probe, c = sim.cal;
  return { E_GPa: r.values.E_stiff_GPa ?? r.values.E_GPa, soft_GPa: r.values.E_soft_GPa ?? null, spec: S.spec, mode: S.mode,
    sens_err_pct: r1((c.s / p.invols - 1) * 100), k_err_pct: r1((c.k / p.k - 1) * 100), radius_err_pct: r1((c.R / p.R - 1) * 100) };
}
// an analysis result without what the simulator knows to be true (shown during a task, when the truth stays hidden)
export function redact(r) {
  if (!r || !Array.isArray(r.rows)) return r;
  return { ...r, rows: r.rows.map((x) => ({ ...x, truth: null, truthText: null, error: null })) };
}

export const SCENARIOS = {
  align: {
    title: 'Align the laser and tune the cantilever',
    short: 'A new lever is on the holder: the laser misses it, the spot is off the photodetector and the drive is off resonance. Set the instrument up by hand.',
    brief: 'A new tapping lever has just been mounted. The <b>laser</b> is not on its end (the sum signal is low), the reflected spot is <b>off the centre of the photodetector</b>, and the <b>drive frequency</b> is off the resonance. Move <b>Laser X</b> and <b>Y</b> until the sum is above 90 %, zero the vertical and horizontal deflection with the <b>photodetector</b> knobs (within ±0.5 V), then set the <b>drive</b> just below the resonance peak, where the amplitude is 2–10 % under its maximum. Auto align and auto tune are disabled. Press <b>I\'m done</b> when the instrument is ready to engage.',
    ask: 'How well is it set up?', done: 'I\'m done: it\'s ready to engage', verdict: ['Ready to engage ✓', 'Not quite'], word: 'set up',
    cues: ['Sum signal near its maximum', 'Deflection near zero on both axes', 'Watched the spot on the lever', 'Read the tune curve', 'Drive just below the peak', 'Guessed'],
    setup(api, rng) {
      const { S } = api;
      baseline(api);
      api.setSpec('grating'); api.setMode('setup');
      const p = mount(api, rng, 'tap300');
      // hidden: where the laser and the photodetector knobs must go. The sum starts at 2–10 % (it cannot engage), the
      // spot 2–7 V off centre, and the drive 1.5–4 half-widths of the resonance to one side
      const rho = 1.5 + 0.5 * rng(), th = rng() * 2 * Math.PI;
      S.mis = { laser: [r1(rho * Math.cos(th) * Math.sqrt(0.18), 3), r1(rho * Math.sin(th) * Math.sqrt(0.05), 3)], pd: [r1(sgn(rng) * (0.15 + 0.45 * rng()), 3), r1(sgn(rng) * (0.15 + 0.45 * rng()), 3)] };
      S.drive = r1(p.f0 * (1 + (sgn(rng) * (1.5 + 2.5 * rng())) / (2 * p.Q)), 4);
      return { hidden: { mis: S.mis, probeSeed: S.probeSeed, drive0_kHz: S.drive, f0_kHz: r1(p.f0, 4), Q: r1(p.Q, 1) }, target: { sum_min: ALIGN.sum, deflection_V_max: ALIGN.defl_V, amplitude_below_peak: ALIGN.drop, side: 'low' } };
    },
    metrics(api) {
      const { S, sim } = api, o = sim.optics, p = sim.probe, f = sim.drive, amp = P.resonance(f, p.f0, p.Q).amp;
      const fLo = P.tuneFreq(p.f0, p.Q, ALIGN.drop[1]), fHi = P.tuneFreq(p.f0, p.Q, ALIGN.drop[0]), hw = p.f0 / (2 * p.Q);
      const out = f < fLo ? (fLo - f) / hw : f > fHi ? (f - fHi) / hw : 0, byHand = S.drive != null; // out: half-widths outside the window
      const d = Math.max(Math.abs(o.vert), Math.abs(o.horz));
      const laser = o.sum > ALIGN.sum, centred = d < ALIGN.defl_V, tuned = byHand && out === 0;
      const score = Math.round(100 * (0.4 * Math.min(1, o.sum / ALIGN.sum) + 0.3 * (centred ? 1 : Math.exp(-(((d - ALIGN.defl_V) / 1.5) ** 2))) + 0.3 * (byHand ? Math.exp(-(out ** 2)) : 0)));
      return { score, sum: r1(o.sum, 3), vert_V: r1(o.vert, 2), horz_V: r1(o.horz, 2), laser_off: [r1(o.lx, 3), r1(o.ly, 3)], drive_kHz: r1(f, 4), detune_kHz: r1(f - p.f0, 4), amp_below_peak_pct: r1((1 - amp) * 100),
        side: f < p.f0 ? 'low' : 'high', tuned_by_hand: byHand, laser_ok: laser, detector_ok: centred, tune_ok: tuned, success: laser && centred && tuned };
    },
    explain: (m) => `The laser ended at <b>${Math.round(m.sum * 100)} %</b> of the full sum signal (goal: above 90 %), and the spot ${m.vert_V} V vertical and ${m.horz_V} V horizontal from the centre of the photodetector (goal: within ±0.5 V). ${m.tuned_by_hand
      ? `The drive ended ${Math.abs(m.detune_kHz).toFixed(3)} kHz ${m.side === 'low' ? 'below' : 'above'} the resonance, where the amplitude is ${m.amp_below_peak_pct} % under the peak (goal: 2–10 % under, on the low side).`
      : 'The drive was left to the automatic tune, so the tune does not count.'} Operators walk the laser along the lever to its end by watching the sum, centre the spot with the detector knobs, and only then tune: with the drive just below the peak, the frequency shift from the tip's contact with the surface lowers the amplitude smoothly, which keeps the amplitude feedback stable.`,
    readout: (m) => ` · sum ${m.sum} · deflection ${m.vert_V}, ${m.horz_V} V · drive ${m.amp_below_peak_pct} % under the peak (${m.side} side)`,
    // (a new probe would also bring back the automatic tune)
    blocked: ['autoalign', 'autotune', 'probe'],
  },

  feedback: {
    title: 'Tune the feedback on the grating',
    short: 'TappingMode on the calibration grating at 2 Hz with badly set gains. Make trace and retrace agree without the loop ringing.',
    brief: 'The 180 nm pits of the calibration grating are being scanned in TappingMode at 2 Hz, and the <b>feedback gains are badly set</b>: either the tip glides off every wall, or the loop oscillates. Adjust the <b>integral gain</b> (and the proportional gain, the scan rate, the setpoint) until <b>trace and retrace overlap</b> and the edges neither smear nor ripple. Keep the 30 µm scan with at least 256 lines, at 0.5 Hz or faster. The goal counts once a <b>whole frame</b> has been scanned with your settings; a quick result scores higher. Press <b>I\'m done</b> then.',
    ask: 'How well does the tip follow the surface?', done: 'I\'m done: it tracks', verdict: ['Tracking ✓', 'Not quite'], word: 'tuned',
    cues: ['Trace and retrace overlap', 'Edges look sharp', 'No ripples after the edges', 'Error signal looks small', 'The warning went away', 'Slowed the scan', 'Guessed'],
    setup(api, rng) {
      const { S } = api;
      baseline(api);
      api.setSpec('grating'); api.setMode('tapping');
      mount(api, rng, 'tap300');
      Object.assign(S, { fov: 30, cx: 2.5, cy: 2.5, px: 256, rate: 2, chan: 'height' });
      // hidden only in the sense that nobody says which it is: far too little integral gain, or enough to oscillate
      const start = rng() < 0.5 ? 'low' : 'high';
      if (start === 'low') Object.assign(S, { igain: r1(0.12 + 0.2 * rng(), 2), pgain: r1(2 * rng(), 1) });
      else Object.assign(S, { igain: r1(11 + 3 * rng(), 1), pgain: r1(5 + 5 * rng(), 1) });
      return { hidden: { mis: null, probeSeed: S.probeSeed, start, igain0: S.igain, pgain0: S.pgain },
        target: { trace_retrace_rms_nm_max: FEEDBACK.diff_nm, ring_nm_max: FEEDBACK.ring_nm, rate_Hz_min: FEEDBACK.rate_Hz, fov_um: FEEDBACK.fov_um, lines_min: FEEDBACK.px, full_frame: true } };
    },
    tick(api, dt, sc) { if (api.sim.aux && !api.sim.stale.grid) watch(api, sc); },
    metrics(api, sc = {}) {
      const { S, sim } = api, secs = sc.t0 != null ? (performance.now() - sc.t0) / 1000 : null;
      const base = { igain: S.igain, pgain: S.pgain, rate_Hz: S.rate, seconds: secs == null ? null : r1(secs), frame_time_s: r1(S.px / S.rate) };
      if (S.mode === 'setup' || !sim.ch?.height || !sim.aux || sim.stale.grid) return { score: 0, ...base, trace_retrace_nm: null, ring_nm: null, step_nm: null, lines: 0, full_frame: false, engaged: false, issues: ['no scan'], success: false };
      const w = watch(api, sc), st = frameStats(sim), depth = sim.spec.truth?.depth_nm ?? 180, issues = [];
      const full = sim.frames >= 1 && w.lines >= w.n, engaged = sim.flags?.engaged !== false && w.lines > 0;
      const relief = Math.abs(st.step / depth - 1) <= FEEDBACK.step_tol;
      if (S.spec !== 'grating' || S.mode !== 'tapping') issues.push('not TappingMode on the grating');
      if (S.fov < FEEDBACK.fov_um[0] || S.fov > FEEDBACK.fov_um[1]) issues.push('scan size changed');
      if (S.px < FEEDBACK.px) issues.push('fewer than 256 lines');
      if (S.rate < FEEDBACK.rate_Hz) issues.push('slower than 0.5 Hz');
      if (!engaged) issues.push('not engaged');
      else if (!relief) issues.push('pits not at their depth');
      if (!full) issues.push('frame not complete');
      const track = P.clamp((48 - st.diff) / 24, 0, 1), quiet = w.ring <= FEEDBACK.ring_nm ? 1 : Math.exp(-(((w.ring - FEEDBACK.ring_nm) / 0.4) ** 2));
      const quick = secs == null ? 1 : 1 - 0.3 * P.smooth(90, 420, secs); // full marks within 90 s, 70 % of them after 7 min
      const valid = engaged && relief && issues.length <= (full ? 0 : 1);
      return { score: valid ? Math.round(100 * track * quiet * quick) : 0, ...base, trace_retrace_nm: r1(st.diff, 2), ring_nm: r1(w.ring, 3), step_nm: r1(st.step), lines: w.lines, full_frame: full, engaged, issues,
        success: !issues.length && st.diff < FEEDBACK.diff_nm && w.ring < FEEDBACK.ring_nm };
    },
    explain: (m, a) => `${a?.hidden ? `It started with the integral gain at ${a.hidden.igain0}: ${a.hidden.start === 'low' ? 'far too low, so the tip glided off every wall (parachuting)' : 'so high that the loop oscillated'}. ` : ''}${m.trace_retrace_nm == null ? 'There was no scan to judge.'
      : `You ended at integral gain ${m.igain}, proportional gain ${m.pgain} and ${m.rate_Hz} Hz, where trace and retrace differed by <b>${m.trace_retrace_nm} nm</b> RMS over the frame (goal: under ${FEEDBACK.diff_nm} nm; the walls alone leave about 14 nm, because each pass meets them from its own side) and the loop ${m.ring_nm >= FEEDBACK.ring_nm ? `was ringing by ${m.ring_nm} nm within a pixel (goal: under ${FEEDBACK.ring_nm} nm)` : 'was quiet'}.`}${m.issues?.length ? ` Not counted: ${m.issues.join(', ')}.` : ''} Operators raise the integral gain until the edges overshoot or the trace ripples, then back off by about a third; what the loop still cannot follow is fixed by scanning slower or tapping harder, not by more gain.`,
    readout: (m) => (m.trace_retrace_nm == null ? '' : ` · trace − retrace ${m.trace_retrace_nm} nm · ringing ${m.ring_nm} nm · I ${m.igain} at ${m.rate_Hz} Hz`),
  },

  calibrate: {
    title: 'Calibrate the probe',
    short: 'A lever straight out of the box: its true stiffness and deflection sensitivity are not the values on the label. Measure both.',
    brief: 'A new lever is on the holder, and the instrument still assumes the <b>values on its box</b>. The real lever is softer or stiffer than its label and its <b>deflection sensitivity</b> (nanometres per volt) depends on where the laser sits. Measure the sensitivity from a <b>force curve on a hard surface</b> (Force volume on the grating, Measure) and apply it; then measure the <b>spring constant</b> from the thermal noise (Align &amp; tune, Measure) and apply it. Goal: sensitivity within 5 %, spring constant within 10 %. Press <b>I\'m done</b> when both are in.',
    ask: 'How good is the calibration?', done: 'I\'m done: it\'s calibrated', verdict: ['Calibrated ✓', 'Not quite'], word: 'calibrated',
    cues: ['Force curve on a hard surface', 'Sensitivity before the thermal tune', 'Compared with the values on the box', 'Repeated a measurement', 'Guessed'],
    setup(api, rng) {
      const { S } = api;
      baseline(api);
      api.setSpec('grating'); api.setMode('setup');
      // a lever whose label is clearly off, so that keeping the nominal values is not an answer
      const key = CALIBRATE.probes[Math.floor(rng() * CALIBRATE.probes.length)];
      const p = mount(api, rng, key, (t) => off(t.sNom, t.invols) > 0.07 && off(t.kNom, t.k) > 0.12);
      S.chan = 'height';
      return { hidden: { mis: null, probe: key, probeSeed: S.probeSeed, truth: { k_N_m: r1(p.k, 4), sensitivity_nm_V: r1(p.invols, 3) } }, target: { sensitivity_tolerance: CALIBRATE.sens, spring_constant_tolerance: CALIBRATE.k } };
    },
    metrics(api) {
      const { S, sim } = api, p = sim.probe, c = sim.cal, eS = c.s / p.invols - 1, eK = c.k / p.k - 1, hasS = S.calS != null, hasK = S.calK != null;
      const okS = hasS && Math.abs(eS) <= CALIBRATE.sens, okK = hasK && Math.abs(eK) <= CALIBRATE.k;
      return { score: Math.round(50 * (hasS ? within(Math.abs(eS) / CALIBRATE.sens, 1.5) : 0) + 50 * (hasK ? within(Math.abs(eK) / CALIBRATE.k, 1.5) : 0)), probe: S.probe,
        sensitivity_nm_V: r1(c.s, 3), true_sensitivity_nm_V: r1(p.invols, 3), sens_err_pct: r1(eS * 100), sens_calibrated: hasS, k_N_m: r1(c.k, 4), true_k_N_m: r1(p.k, 4), k_err_pct: r1(eK * 100), k_calibrated: hasK,
        sens_ok: okS, k_ok: okK, success: okS && okK };
    },
    explain: (m) => `This lever's true deflection sensitivity was <b>${m.true_sensitivity_nm_V} nm/V</b> and its spring constant <b>${m.true_k_N_m} N/m</b>. You ended with ${m.sens_calibrated ? `${m.sensitivity_nm_V} nm/V (${pct(m.sens_err_pct)}, goal ±5 %)` : `the box value for the sensitivity, ${m.sensitivity_nm_V} nm/V (${pct(m.sens_err_pct)})`} and ${m.k_calibrated ? `${m.k_N_m} N/m (${pct(m.k_err_pct)}, goal ±10 %)` : `the label's ${m.k_N_m} N/m (${pct(m.k_err_pct)})`}. The order matters: the thermal tune turns volts of noise into nanometres through the sensitivity, so an error there enters the spring constant twice (as its square). And the sensitivity is only right from a surface that does not give: on a polymer the tip sinks in, the slope reads too soft and the sensitivity too high.`,
    readout: (m) => ` · sensitivity ${m.sens_calibrated ? pct(m.sens_err_pct) : 'not set'} · spring constant ${m.k_calibrated ? pct(m.k_err_pct) : 'not set'}`,
    blocked: ['probe'], // the task is this lever
  },

  modulus: {
    title: 'Measure the modulus of polystyrene',
    short: 'PeakForce on the PS–LDPE blend with an uncalibrated lever. Calibrate it, then measure the modulus of the stiff phase within 25 %.',
    brief: 'The modulus map of the polymer blend is running in PeakForce mode, but the lever is <b>not calibrated</b>: the instrument uses the values on its box, and the numbers on the map are wrong by an unknown factor. Calibrate the <b>deflection sensitivity</b> on a hard sample (Force volume on the grating), then the <b>spring constant</b> (thermal tune in Align &amp; tune), apply both, come back to PeakForce on the blend, let a frame finish and run <b>Measure → Modulus of each phase</b>. Goal: the <b>stiff phase</b> (polystyrene) within 25 % of its true reduced modulus. The tip radius matters too (as 1/√R): the gold nanoparticles measure it. Press <b>I\'m done</b> after your measurement.',
    ask: 'How close is your modulus?', done: 'I\'m done: that\'s the modulus', verdict: ['Within 25 % ✓', 'Not quite'], word: 'right',
    cues: ['Calibrated the sensitivity on a hard sample', 'Ran the thermal tune', 'Measured the tip radius', 'The value is what I expect for polystyrene', 'Repeated the measurement', 'Guessed'],
    notes: ['measure_modulus'],
    setup(api, rng) {
      const { S } = api;
      baseline(api);
      api.setSpec('blend'); api.setMode('pft');
      // a lever whose box sensitivity is 8 % or more off (the modulus then reads at least a third wrong), with a tip
      // close enough to its nominal radius that calibrating the sensitivity and the spring constant is enough
      // (headless, over the 18 such probes of the 97 in the box: 33 % or more off uncalibrated, +6 to +15 % after those
      // two calibrations, +4 to +9 % with the tip radius as well)
      const p = mount(api, rng, 'tap150', (t) => (t.invols / t.sNom < 0.92 || t.invols / t.sNom > 1.1) && t.R / t.RNom < 1.15);
      Object.assign(S, { fov: 10, cx: 0, cy: 0, px: 256, rate: 1, pfAmp: 150, pfFreq: 2, chan: 'modulus' });
      return { hidden: { mis: null, probeSeed: S.probeSeed, truth: { k_N_m: r1(p.k, 4), sensitivity_nm_V: r1(p.invols, 3), tip_radius_nm: r1(p.R, 2), E_PS_reduced_GPa: r1(P.Ered(P.MAT.PS, p.Et), 3) } }, target: { stiff_phase_modulus_tolerance: MODULUS.tol } };
    },
    // the exhibit tells the task about each measurement (Scenarios.noteAnalysis); the last one on the blend counts
    note(api, sc, r) { if (r?.analysis === 'measure_modulus' && r.values) { sc.measured = measured(api, r); sc.measurements = (sc.measurements ?? 0) + 1; } },
    metrics(api, sc = {}) {
      const { sim } = api, p = sim.probe, c = sim.cal, Et = P.Ered(P.MAT.PS, p.Et);
      // a host that does not report measurements (a headless script) is judged on what the frame reads now
      const m = sc.measured !== undefined ? sc.measured : reading(api), onPS = !!m && m.spec === 'blend', e = onPS ? m.E_GPa / Et - 1 : null;
      return { score: e == null ? 0 : Math.round(100 * within(Math.abs(e) / 0.1, 2.5)), measured: !!m, on_blend: onPS, measurements: sc.measurements ?? null,
        modulus_GPa: m ? r1(m.E_GPa, 3) : null, true_modulus_GPa: r1(Et, 3), modulus_err_pct: e == null ? null : r1(e * 100),
        sens_err_pct: m?.sens_err_pct ?? r1((c.s / p.invols - 1) * 100), k_err_pct: m?.k_err_pct ?? r1((c.k / p.k - 1) * 100), radius_err_pct: m?.radius_err_pct ?? r1((c.R / p.R - 1) * 100),
        success: e != null && Math.abs(e) <= MODULUS.tol };
    },
    explain: (m) => `${!m.measured ? 'You did not run <b>Modulus of each phase</b> on a finished frame, so there is no measurement to compare.' : !m.on_blend ? `Your last measurement (${m.modulus_GPa} GPa) was not on the polymer blend.`
      : `You measured <b>${m.modulus_GPa} GPa</b> for the stiff phase; the true reduced modulus of polystyrene under this tip is ${m.true_modulus_GPa} GPa (${pct(m.modulus_err_pct)}, goal ±25 %).`} The calibration in use was ${pct(m.sens_err_pct)} off in deflection sensitivity, ${pct(m.k_err_pct)} in spring constant and ${pct(m.radius_err_pct)} in tip radius. The force is the spring constant times the sensitivity times the detector signal, and the sensitivity also decides how much of the piezo travel counts as indentation, so it weighs most; the tip radius enters as 1/√R. Calibrate on a surface that does not give, then the thermal tune, then the radius if the answer has to be better than 20 %.`,
    readout: (m) => (m.measured ? ` · modulus ${m.modulus_GPa} GPa${m.modulus_err_pct == null ? '' : ` (${pct(m.modulus_err_pct)})`}` : ` · sensitivity ${pct(m.sens_err_pct)} · spring constant ${pct(m.k_err_pct)} · not measured yet`),
    blocked: ['probe'], // the task is this lever
  },
};

// ---------------------------------------------------------------------------------------------- runner
export class Scenarios {
  // api: { S, sim, version, setSpec, setMode, refresh, invalidateAll, download, applyFlat, snapshotState, restoreState, onEvent }
  // Only S and sim are required: the rest defaults to the state operations of js/ops.js, so the runner (without its
  // screens) also works headless.
  constructor(api) {
    this.api = api;
    const { S, sim } = api;
    api.setSpec ??= (v) => specState(S, sim, v);
    api.setMode ??= (m) => { if (m !== S.mode) modeState(S, sim, m); };
    api.invalidateAll ??= () => sim.invalidate('all');
    api.snapshotState ??= () => structuredClone(Object.fromEntries(SESSION_KEYS.map((k) => [k, S[k]])));
    api.restoreState ??= (st) => { Object.assign(S, structuredClone(st)); sim.invalidate('all'); };
    api.applyFlat ??= (st) => { if (st.mode && st.mode !== S.mode) modeState(S, sim, st.mode); for (const [k, v] of Object.entries(st)) if (k !== 'mode' && k !== 'paused' && k in S) S[k] = v; sim.invalidate('all'); };
    this.recorder = new Recorder({ S, version: api.version ?? 'dev' });
    // the exhibit records each analysis as a button event 'analyze:<name>': tasks that judge a measurement hear of it here
    const event = this.recorder.event.bind(this.recorder);
    this.recorder.event = (k, data = {}) => { if (k === 'button' && typeof data.id === 'string' && data.id.startsWith('analyze:')) this.noteAnalysis(data.id.slice(8)); return event(k, data); };
    this.api.noteSource ??= (src) => this.recorder.noteSource(src);
    this.active = null; this.lastSession = null; this.replay = null; this.saved = null;
    this.el = (id, cls, html = '') => { let e = document.getElementById(id); if (!e) { e = document.createElement('div'); e.id = id; e.className = cls; document.body.appendChild(e); } e.innerHTML = html; e.hidden = false; return e; };
  }
  blocked(id) { return !!this.active && (SCENARIOS[this.active.id].blocked ?? []).includes(id); }
  // an analysis was run: its result, or its name (the measurement is then read again from the same frame)
  noteAnalysis(r) {
    const a = this.active, sc = a && SCENARIOS[a.id];
    if (!sc?.note) return;
    const name = typeof r === 'string' ? r : r?.analysis, t = performance.now();
    if (!sc.notes?.includes(name)) return;
    if (typeof r === 'string') {
      if (a.noted?.name === name && t - a.noted.t < 250) return; // its result was given just before
      try { r = analyze(this.api.sim, this.api.S, name); } catch { return; }
    } else a.noted = { name, t };
    sc.note(this.api, a, r);
  }
  // what to show of an analysis: during a task the truth stays hidden
  redact(r) { return this.active ? redact(r) : r; }

  // ---------------------------------------------------------------- the Training menu (top-right button)
  menu({ replay, last }) {
    if (!DOM) return;
    const m = this.el('scnModal', 'modal', `<div class="card"><button class="close" aria-label="Close">×</button>
      <p class="eyebrow">Training mode</p><h2>Operate the <em>AFM</em></h2>
      <p>Each task hides something, as a real instrument does: a laser off the lever, a loop that is badly tuned, a probe that is not what its label says. Fix it from what you see, say how good you think it is, then see the truth.</p>
      <div class="scnlist">${Object.entries(SCENARIOS).map(([id, s]) => `<button class="scnpick" data-id="${id}"><b>${s.title}</b><small>${s.short}</small></button>`).join('')}</div>
      <div class="crow"><button class="btn" data-x="replay">Replay a session file…</button><button class="btn" data-x="last" ${this.lastSession ? '' : 'disabled'}>Download last session</button>${this.active ? '<button class="btn" data-x="stop">Stop the current task</button>' : ''}</div></div>`);
    const close = () => { m.hidden = true; this.leave(); };
    m.querySelector('.close').onclick = close;
    m.onclick = (e) => { if (e.target === m) close(); };
    m.querySelectorAll('.scnpick').forEach((b) => { b.onclick = () => { if (this.active) this.finish('abandoned'); this.start(b.dataset.id); }; });
    m.querySelector('[data-x="replay"]').onclick = () => { close(); replay(); };
    m.querySelector('[data-x="last"]').onclick = () => { close(); last(); };
    m.querySelector('[data-x="stop"]')?.addEventListener('click', () => { m.hidden = true; this.finish('gave_up'); });
  }

  // ---------------------------------------------------------------- start: consent first
  start(id) {
    if (!SCENARIOS[id]) return;
    if (this.replay) this.stopReplay();
    if (!DOM) return this.begin(id, false, 'novice'); // no screen to ask on: nothing is recorded
    const exp = store('afm-exp') ?? 'novice';
    const m = this.el('scnModal', 'modal', `<div class="card"><button class="close" aria-label="Close">×</button>
      <p class="eyebrow">Training scenario · research</p><h2>${SCENARIOS[id].title}</h2>
      <p>You can record this session to help us understand how people operate a microscope: which controls you use, in what order, and when you decide the result is good. It will be used to build better guidance and assistance for real microscopes through the digital twin.</p>
      <ul class="cons"><li><b>Recorded:</b> the settings you change and when, which input you used, your own rating at the end, and the true quality of the result computed by the simulator.</li>
        <li><b>Not recorded:</b> your name, email, location, or any images of you. The session gets a random id.</li>
        ${SHARE.url ? `<li><b>Shared only if you choose:</b> <i>Record and share</i> sends the anonymous session file to the research dataset${SHARE.dataset ? ` <b>${esc(SHARE.dataset)}</b> on Hugging Face` : ''} automatically when the task ends, to study how instruments are operated and train models that assist real microscopes; it may be included in published data. <i>Record only</i> keeps it on this computer.</li>` : '<li><b>Stays with you:</b> nothing is sent anywhere. At the end you can download the session file.</li>'}</ul>
      <div class="cgrid"><label>Your experience with scanning probe microscopes<select id="scnExp">
        ${[['novice', 'Never used one'], ['student', 'Student / occasional user'], ['trained', 'Trained user'], ['expert', 'Expert / facility staff']].map(([k, l]) => `<option value="${k}" ${k === exp ? 'selected' : ''}>${l}</option>`).join('')}</select></label></div>
      <div class="crow">${SHARE.url ? '<button class="btn primary" id="scnShare">Record and share</button><button class="btn" id="scnRec">Record only</button>' : '<button class="btn primary" id="scnRec">Record and start</button>'}<button class="btn" id="scnNoRec">Start without recording</button></div></div>`);
    const close = () => { m.hidden = true; };
    m.querySelector('.close').onclick = () => { close(); this.leave(); };
    m.onclick = (e) => { if (e.target === m) { close(); this.leave(); } };
    const go = (rec, share = false) => { const e = m.querySelector('#scnExp').value; store('afm-exp', e); close(); this.begin(id, rec, e, share); };
    m.querySelector('#scnShare')?.addEventListener('click', () => go(true, true));
    m.querySelector('#scnRec').onclick = () => go(true);
    m.querySelector('#scnNoRec').onclick = () => go(false);
  }

  // seed: give one to repeat a task exactly (tests, scripts); otherwise it is drawn at random
  begin(id, record, experience, share = false, seed = (Math.random() * 2 ** 31) | 0) {
    if (this.replay) this.stopReplay();
    if (this.active) this.finish('abandoned');
    // the visitor's instrument as it was: put back when the task (or a run of tasks) is over
    this.saved ??= this.api.snapshotState();
    const sc = SCENARIOS[id], rng = P.mulberry32(seed);
    const info = sc.setup(this.api, rng);
    this.api.invalidateAll();
    this.active = { id, seed, ...info, t0: performance.now(), record, share: record && share && !!SHARE.url };
    if (sc.note) this.active.measured = null;
    const metrics = () => sc.metrics(this.api, this.active);
    if (record) this.recorder.start({ experience, scenario: { id, seed, hidden: info.hidden, target: info.target }, metrics });
    this.api.onEvent?.('start', id);
    this.card();
    return this.active;
  }
  card() {
    if (!DOM) return;
    const sc = SCENARIOS[this.active.id];
    const c = this.el('scnCard', 'card scncard', `<div class="scnhead"><b>${sc.title}</b><span id="scnTime">0:00</span>${this.active.record ? `<i class="rec">● ${this.active.share ? 'recording · will share' : 'recording'}</i>` : ''}<span class="sp"></span><button data-x="brief" title="Show or hide the task">?</button></div>
      <p class="scnbrief">${sc.brief}</p>
      <div class="crow"><button class="btn primary" data-x="done">${sc.done ?? 'I\'m done'}</button><button class="btn" data-x="give">Give up</button></div>`);
    c.querySelector('[data-x="brief"]').onclick = () => c.classList.toggle('mini');
    c.querySelector('[data-x="done"]').onclick = () => this.judge();
    c.querySelector('[data-x="give"]').onclick = () => this.finish('gave_up');
    sc.mount?.(this.api, c);
    this.draggable(c, c.querySelector('.scnhead'));
  }
  // the card can be moved by its header (it would otherwise cover the image or the instrument); the spot is kept
  // for the rest of the visit, and a double-click on the header puts it back
  draggable(c, handle) {
    const place = (x, y) => {
      const r = c.getBoundingClientRect();
      x = Math.max(4, Math.min(innerWidth - r.width - 4, x)); y = Math.max(4, Math.min(innerHeight - 40, y));
      Object.assign(c.style, { left: `${x}px`, top: `${y}px`, transform: 'none' }); this.cardPos = [x, y];
    };
    if (this.cardPos) place(...this.cardPos);
    handle.title = 'Drag to move · double-click to put back';
    handle.onpointerdown = (e) => {
      if (e.button !== 0 || e.target.closest('button')) return;
      const r = c.getBoundingClientRect(), dx = e.clientX - r.left, dy = e.clientY - r.top;
      handle.setPointerCapture(e.pointerId); c.classList.add('dragging');
      handle.onpointermove = (m) => place(m.clientX - dx, m.clientY - dy);
      handle.onpointerup = handle.onpointercancel = () => { handle.onpointermove = null; c.classList.remove('dragging'); };
    };
    handle.ondblclick = (e) => { if (e.target.closest('button')) return; this.cardPos = null; Object.assign(c.style, { left: '', top: '', transform: '' }); };
  }
  tick() {
    const now = performance.now(), dt = Math.min(0.1, (now - (this.lastTick ?? now)) / 1000); this.lastTick = now;
    if (this.active) SCENARIOS[this.active.id].tick?.(this.api, dt, this.active);
    this.recorder.tick();
    if (this.active && DOM) { const s = Math.floor((performance.now() - this.active.t0) / 1000), t = document.getElementById('scnTime'); if (t) t.textContent = `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`; }
    this.replayTick();
  }

  // ---------------------------------------------------------------- the participant's own judgment
  judge() {
    if (!this.active) return null;
    if (!DOM) return this.finish('done');
    const sc = SCENARIOS[this.active.id];
    const m = this.el('scnModal', 'modal', `<div class="card"><p class="eyebrow">Before we show the answer</p><h2>${sc.ask ?? 'How good is it?'}</h2>
      <div class="rate">${[1, 2, 3, 4, 5].map((r) => `<button data-r="${r}">${r}</button>`).join('')}</div><p class="muted">1 = still clearly off · 5 = as good as it gets</p>
      <h4>What did you use to decide?</h4><div class="cues">${sc.cues.map((c, i) => `<label><input type="checkbox" value="${i}">${c}</label>`).join('')}</div>
      <label class="note">Anything else? (optional, please no personal information)<input id="scnNote" maxlength="140" type="text"></label>
      <div class="crow"><button class="btn primary" id="scnSubmit" disabled>Show me the answer</button><button class="btn" id="scnBack">Keep adjusting</button></div></div>`);
    let rating = 0;
    m.querySelectorAll('[data-r]').forEach((b) => (b.onclick = () => { rating = +b.dataset.r; m.querySelectorAll('[data-r]').forEach((x) => x.classList.toggle('on', x === b)); m.querySelector('#scnSubmit').disabled = false; }));
    m.querySelector('#scnBack').onclick = () => { m.hidden = true; this.recorder.event('judge_cancel'); };
    m.querySelector('#scnSubmit').onclick = () => {
      const cues = [...m.querySelectorAll('.cues input:checked')].map((c) => sc.cues[+c.value]);
      this.recorder.event('judge', { rating, cues, note: m.querySelector('#scnNote').value.slice(0, 140) });
      m.hidden = true;
      this.finish('done', rating);
    };
  }

  // ---------------------------------------------------------------- the reveal
  // returns { id, outcome, metrics, session, seconds } (without a screen the instrument is put back at once)
  finish(outcome, rating = null) {
    const a = this.active;
    if (!a) return null;
    const sc = SCENARIOS[a.id], mt = sc.metrics(this.api, a), secs = (performance.now() - a.t0) / 1000;
    const sess = a.record ? this.recorder.stop(outcome) : null;
    if (sess) this.lastSession = sess;
    const changes = sess ? sess.events.filter((e) => e.k === 'change' && !['paused'].includes(e.key)) : [];
    const bySrc = {};
    for (const e of changes) bySrc[e.src] = (bySrc[e.src] ?? 0) + 1;
    sc.unmount?.(this.api);
    this.active = null;
    const result = { id: a.id, outcome, metrics: mt, session: sess, seconds: secs };
    if (!DOM) { this.clear(); this.api.onEvent?.('end', a.id, mt); return result; }
    const card = document.getElementById('scnCard'); if (card) card.hidden = true;
    const [good, bad] = sc.verdict ?? ['Done ✓', 'Not quite'], word = sc.word ?? 'right';
    const m = this.el('scnModal', 'modal', `<div class="card"><button class="close" aria-label="Close">×</button>
      <p class="eyebrow">${outcome === 'done' ? 'Result' : 'Gave up'} · ${sc.title}</p>
      <h2>${mt.verdict ?? (mt.success ? good : bad)} <em>${mt.score}/100</em></h2>
      ${rating ? `<p>You rated it <b>${rating}/5</b>${mt.success === rating >= 4 ? ', and the simulator agrees.' : mt.success ? `, but it was actually ${word}.` : ', but it was still off.'}</p>` : ''}
      <p>${sc.explain(mt, a)}</p>
      <table class="data">${[['Time', `${Math.floor(secs / 60)} min ${Math.round(secs % 60)} s`], ...(sess ? [['Adjustments', `${changes.length} (${Object.entries(bySrc).map(([k, v]) => `${k} ${v}`).join(', ') || '—'})`]] : [])].map(([k, v]) => `<tr><td>${k}</td><td>${v}</td></tr>`).join('')}</table>
      <div class="crow">${sess ? '<button class="btn primary" id="scnDl">Download the session file</button><button class="btn" id="scnReplay">Replay</button>' : '<span class="muted">This session was not recorded.</span>'}<button class="btn" id="scnAgain">Try another one</button></div>
      ${sess && a.share ? '<div class="share"><h4>Shared with the research dataset</h4><div class="crow"><span class="muted" id="scnSent">Sending…</span></div></div>' : ''}
      ${sess && SHARE.url && !a.share ? `<div class="share"><h4>Share with the research dataset</h4>
        <p>Send this session (the anonymous file you can download above: settings, timing, your rating and cues, no personal data) to the open research dataset${SHARE.dataset ? ` <b>${esc(SHARE.dataset)}</b> on Hugging Face` : ''}, where it will be used to study how instruments are operated and to train models that assist real microscopes. Once sent it may be included in published data. Optional: the exhibit works the same either way.</p>
        <label class="note"><input type="checkbox" id="scnAgree"> I agree to share this session</label>
        <div class="crow"><button class="btn primary" id="scnSend" disabled>Send</button><span class="muted" id="scnSent"></span></div></div>` : ''}</div>`);
    m.querySelector('.close').onclick = () => { m.hidden = true; this.leave(); };
    m.querySelector('#scnAgain').onclick = () => { m.hidden = true; this.begin(a.id, a.record, store('afm-exp') ?? 'novice', a.share); };
    if (sess) {
      m.querySelector('#scnDl').onclick = () => this.downloadSession(sess);
      m.querySelector('#scnReplay').onclick = () => { m.hidden = true; this.startReplay(sess); };
      if (a.share) this.share(sess, null, m.querySelector('#scnSent'));
      const agree = m.querySelector('#scnAgree'), send = m.querySelector('#scnSend');
      if (agree) {
        agree.onchange = () => { send.disabled = !agree.checked; };
        send.onclick = () => this.share(sess, send, m.querySelector('#scnSent'));
      }
    }
    this.api.onEvent?.('end', a.id, mt);
    return result;
  }
  // send one session to the collector (only after the visitor ticked the box); the receipt id lets them ask for removal
  async share(sess, btn, out) {
    if (btn) btn.disabled = true;
    out.textContent = 'Sending…';
    try {
      const r = await fetch(SHARE.url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(sess) });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(j.detail || `error ${r.status}`);
      if (btn) btn.textContent = 'Sent ✓';
      out.innerHTML = `Sent ✓ Thank you. Session id <code>${esc(j.id ?? sess.session.id)}</code>: quote it to have it removed.`;
      this.recorder.sent = (this.recorder.sent ?? 0) + 1;
    } catch (e) {
      if (btn) btn.disabled = false;
      out.textContent = `Not sent (${e.message}). You can download the file instead.`;
    }
  }

  // the page is closing during a shared task: send what was recorded, marked abandoned
  flushOnExit() {
    const a = this.active;
    if (!a?.share || !this.recorder.active) return;
    const sess = this.recorder.stop('abandoned');
    try { navigator.sendBeacon(SHARE.url, new Blob([JSON.stringify(sess)], { type: 'text/plain' })); } catch { /* best effort */ }
  }

  // back to the normal exhibit: the visitor's own instrument as it was before the task, nothing hidden
  clear() {
    const st = this.saved; this.saved = null;
    if (st) this.api.restoreState(st);
    else { this.api.S.mis = null; this.api.invalidateAll(); }
  }
  // a screen was closed: if no task and no replay is running, the task's instrument is not left behind
  leave() { if (!this.active && !this.replay && this.saved) this.clear(); }
  downloadSession(sess) {
    this.api.download(new Blob([JSON.stringify(sess)], { type: 'application/json' }), `afm-view-session-${sess.scenario?.id ?? 'free'}-${sess.session.id.slice(0, 8)}.json`);
  }

  // ---------------------------------------------------------------- replay: drive the exhibit from a recorded session
  startReplay(sess) {
    if (this.active) return;
    const snaps = sess.events.filter((e) => e.k === 'snap');
    if (!snaps.length) return;
    if (this.replay) this.stopReplay();
    // what to go back to afterwards: the instrument as it was before the task that was just replayed, or as it is now
    const saved = this.saved ?? this.api.snapshotState(); this.saved = null;
    this.replay = { sess, snaps, saved, t: 0, playing: true, speed: 1, last: performance.now(), T: sess.events[sess.events.length - 1].t };
    // the task's instrument, with what it hid: the same seed sets it up again, and the recorded values have the last word
    const sc = SCENARIOS[sess.scenario?.id], hid = sess.scenario?.hidden ?? {};
    if (sc && Number.isInteger(sess.scenario.seed)) { try { sc.setup(this.api, P.mulberry32(sess.scenario.seed)); } catch { /* a session from another version */ } }
    this.api.S.mis = hid.mis ?? null;
    if (hid.probeSeed != null) this.api.S.probeSeed = hid.probeSeed;
    const r = this.replay;
    r.cur = null;
    if (!DOM) { this.applyAt(0); return; }
    const marks = sess.events.filter((e) => ['acquire', 'judge', 'end', 'mode', 'button', 'blocked'].includes(e.k));
    const bar = this.el('replayBar', 'card replaybar', `<div class="rbhead"><b>Replay</b><span>${esc(sess.scenario?.id ?? 'free session')} · ${esc(sess.session.experience)} · ${r.T.toFixed(0)} s</span><span class="sp"></span>
      <button data-r="play">❚❚</button><select data-r="speed"><option value="1">1×</option><option value="2">2×</option><option value="5">5×</option><option value="10">10×</option></select><button data-r="close" title="Leave the replay">×</button></div>
      <canvas class="rbchart"></canvas><input type="range" min="0" max="${r.T}" step="0.1" value="0" data-r="scrub"><p class="rblog"></p>`);
    r.bar = bar; r.marks = marks;
    bar.querySelector('[data-r="play"]').onclick = (e) => { r.playing = !r.playing; e.target.textContent = r.playing ? '❚❚' : '▶'; r.last = performance.now(); };
    bar.querySelector('[data-r="speed"]').onchange = (e) => { r.speed = +e.target.value; };
    bar.querySelector('[data-r="scrub"]').oninput = (e) => { r.t = +e.target.value; r.playing = false; bar.querySelector('[data-r="play"]').textContent = '▶'; this.applyAt(r.t); };
    bar.querySelector('[data-r="close"]').onclick = () => this.stopReplay();
    this.applyAt(0);
  }
  loadReplay(text) { this.startReplay(JSON.parse(text)); }
  applyAt(t) {
    const r = this.replay;
    let s = r.snaps[0];
    for (const x of r.snaps) { if (x.t <= t) s = x; else break; }
    if (s !== r.cur) { r.cur = s; this.api.applyFlat(s.state); }
    if (r.bar) this.drawReplay(t, s);
  }
  replayTick() {
    const r = this.replay;
    if (!r || !r.playing) return;
    const now = performance.now();
    r.t = Math.min(r.T, r.t + ((now - r.last) / 1000) * r.speed); r.last = now;
    if (r.bar) r.bar.querySelector('[data-r="scrub"]').value = r.t;
    this.applyAt(r.t);
    if (r.t >= r.T) { r.playing = false; if (r.bar) r.bar.querySelector('[data-r="play"]').textContent = '▶'; }
  }
  drawReplay(t, s) {
    const r = this.replay, cv = r.bar.querySelector('.rbchart'), dpr = Math.min(2, devicePixelRatio || 1);
    cv.width = cv.clientWidth * dpr; cv.height = cv.clientHeight * dpr;
    const q = cv.getContext('2d'), W = cv.width, H = cv.height, X = (x) => (x / (r.T || 1)) * W, Y = (v) => H - 4 * dpr - (v / 100) * (H - 8 * dpr);
    q.fillStyle = '#06080b'; q.fillRect(0, 0, W, H);
    // the true score over time, with the target line and the decision points
    q.strokeStyle = 'rgba(255,255,255,0.15)'; q.beginPath(); q.moveTo(0, Y(100)); q.lineTo(W, Y(100)); q.stroke();
    q.strokeStyle = '#6fd6ff'; q.lineWidth = 1.5 * dpr; q.beginPath();
    r.snaps.forEach((x, i) => { const v = x.m?.score ?? 0; i ? q.lineTo(X(x.t), Y(v)) : q.moveTo(X(x.t), Y(v)); });
    q.stroke();
    for (const e of r.marks) { q.fillStyle = e.k === 'judge' ? '#ffb45e' : e.k === 'acquire' ? '#9be39b' : e.k === 'blocked' ? '#ff8a8a' : '#8a94a3'; q.fillRect(X(e.t) - dpr, 0, 2 * dpr, H); }
    q.fillStyle = '#fff'; q.fillRect(X(t) - dpr, 0, 2 * dpr, H);
    const recent = r.sess.events.filter((e) => e.k === 'change' && e.t <= t && e.t > t - 3 && e.key !== 'paused').slice(-4).map((e) => `${e.key} ${e.from}→${e.to} (${e.src})`);
    const sc = SCENARIOS[r.sess.scenario?.id];
    r.bar.querySelector('.rblog').textContent = `${t.toFixed(1)} s · true score ${s.m?.score ?? '—'}${s.m && sc?.readout ? sc.readout(s.m) : ''}${recent.length ? ' · ' + recent.join(' · ') : ''}`;
  }
  stopReplay() {
    const r = this.replay;
    if (!r) return;
    this.replay = null;
    if (r.bar) r.bar.hidden = true;
    this.api.restoreState(r.saved);
  }
}
