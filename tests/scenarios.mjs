// The training tasks, headless: each one starts, hides what it says it hides, is not solved by doing nothing, is
// solved by what an expert would do, records a session and puts the visitor's instrument back: node tests/scenarios.mjs
import { Sim } from '../js/sim.js';
import { defaultState, SESSION_KEYS } from '../js/state.js';
import * as O from '../js/ops.js';
import * as P from '../js/physics.js';
import { analyze } from '../js/analyze.js';
import { Scenarios, SCENARIOS, FEEDBACK, redact } from '../js/scenarios.js';
import { TELEMETRY_FORMAT, KEYS } from '../js/telemetry.js';
import { ok, within, done } from './_util.mjs';

// a fake clock, so the sessions' timing is reproducible (no document: the runner shows no screens)
let now = 0;
globalThis.performance = { now: () => now };
const snap = (S) => JSON.stringify(Object.fromEntries(SESSION_KEYS.map((k) => [k, S[k]])));

// the visitor's instrument before the task: not the defaults, so that putting it back can be told apart
function visitor() {
  const S = defaultState(), sim = new Sim(S), events = [];
  O.specState(S, sim, 'hopg'); O.modeState(S, sim, 'contact');
  Object.assign(S, { igain: 4, rate: 3, calK: 0.3, laserX: 0.01, probeSeed: 5 });
  const scn = new Scenarios({ S, sim, version: 'test', onEvent: (...a) => events.push(a) });
  return { S, sim, scn, events, before: snap(S) };
}
// what the exhibit does every frame: scan a little, let the task and the recorder look
const frame = (v, k = 1) => { for (let i = 0; i < k; i++) { v.sim.update(0.05); now += 50; v.scn.tick(); } };
const set = (v, key, val) => { v.scn.recorder.noteSource('mouse'); O.setState(v.S, v.sim, key, val); frame(v, 3); };
const mode = (v, m) => { O.modeState(v.S, v.sim, m); v.scn.recorder.event('mode', { to: m }); frame(v, 3); };
// run an analysis the way the exhibit does: the result is shown and the button is recorded
const measure = (v, name) => { O.settle(v.S, v.sim); const r = analyze(v.sim, v.S, name); v.scn.recorder.event('button', { id: `analyze:${name}` }); frame(v, 2); return r; };
const frames = (v, n) => { const f = v.sim.frames + n; let guard = 0; while (v.sim.frames < f && guard++ < 20000) frame(v); };

// ---------------------------------------------------------------- the contract main.js and the scripts rely on
{
  ok(['align', 'feedback', 'calibrate', 'modulus'].every((id) => SCENARIOS[id]) && Object.keys(SCENARIOS).length === 4, `tasks: ${Object.keys(SCENARIOS).join(', ')}`);
  const need = ['title', 'short', 'brief', 'cues', 'setup', 'metrics', 'explain'];
  ok(Object.values(SCENARIOS).every((s) => need.every((k) => s[k]) && Array.isArray(s.cues) && s.cues.length >= 4), 'every task has a title, a brief, cues, setup, metrics and an explanation');
  const v = visitor(), members = ['blocked', 'menu', 'start', 'begin', 'tick', 'judge', 'finish', 'clear', 'downloadSession', 'loadReplay', 'startReplay', 'stopReplay', 'flushOnExit', 'noteAnalysis', 'redact'];
  ok(members.every((m) => typeof v.scn[m] === 'function') && v.scn.api.S === v.S && v.scn.active === null && v.scn.replay === null && v.scn.lastSession === null && typeof v.scn.recorder.event === 'function' && typeof v.scn.recorder.noteSource === 'function',
    'Scenarios has the members main.js uses (blocked, recorder, active, replay, lastSession, downloadSession, menu, loadReplay, flushOnExit, tick, api, start)');
  ok(!v.scn.blocked('autoalign') && TELEMETRY_FORMAT === 'afm-view-telemetry/1' && KEYS.includes('igain') && !KEYS.includes('probeSeed') && !KEYS.includes('mis'), 'nothing is blocked outside a task; the telemetry format is afm-view-telemetry/1 and never tracks the hidden keys');
  v.scn.flushOnExit(); v.scn.tick(); v.scn.menu({ replay() {}, last() {} });
  ok(snap(v.S) === v.before, 'tick, menu and flushOnExit do nothing to an idle instrument (and need no document)');
  // start() without a screen begins the task unrecorded
  v.scn.start('align');
  ok(v.scn.active?.id === 'align' && v.scn.active.record === false && v.S.mode === 'setup' && v.S.mis?.laser && v.events[0]?.[0] === 'start', 'start(id) without a document begins the task, unrecorded');
  const r = v.scn.finish('gave_up');
  ok(r.session === null && r.metrics.success === false && v.scn.active === null && snap(v.S) === v.before && v.events.at(-1)[0] === 'end', 'giving up puts the visitor\'s instrument back exactly, hidden misalignment gone');
}

// ---------------------------------------------------------------- align
for (const seed of [11, 12, 13]) {
  const v = visitor(), a = v.scn.begin('align', true, 'expert', false, seed), sc = SCENARIOS.align, { S, sim } = v;
  frame(v, 12);
  const m0 = sc.metrics(v.scn.api, a), p = sim.probe;
  ok(S.mode === 'setup' && S.probe === 'tap300' && S.laserX === 0 && S.pdV === 0 && sim.optics.sum < 0.12 && Math.abs(sim.optics.vert) > 1.5 && P.resonance(S.drive, p.f0, p.Q).amp < 0.6,
    `align #${seed}: starts with the sum at ${(sim.optics.sum * 100).toFixed(0)} %, the spot ${sim.optics.vert.toFixed(1)} V off and the drive ${(S.drive - p.f0).toFixed(2)} kHz from resonance, knobs reading zero`);
  ok(!m0.success && m0.score < 50, `align #${seed}: doing nothing scores ${m0.score}`);
  ok(v.scn.blocked('autoalign') && v.scn.blocked('autotune') && !v.scn.blocked('pause'), `align #${seed}: auto align and auto tune are blocked`);
  // the automatic tune is not an answer, and neither is one of the three steps alone
  const hid = structuredClone(S.mis), d0 = S.drive;
  S.drive = null; [S.laserX, S.laserY] = hid.laser; [S.pdV, S.pdH] = hid.pd;
  const mAuto = sc.metrics(v.scn.api, a);
  ok(!mAuto.success && mAuto.laser_ok && mAuto.detector_ok && !mAuto.tune_ok, `align #${seed}: with the drive left to the automatic tune the task is not solved`);
  Object.assign(S, { drive: d0, laserX: 0, laserY: 0, pdV: 0, pdH: 0 });
  // an expert: walk the laser onto the lever, centre the spot, then tune 5 % below the peak
  for (const f of [0.5, 0.9, 1]) { set(v, 'laserX', hid.laser[0] * f); set(v, 'laserY', hid.laser[1] * f); }
  ok(!sc.metrics(v.scn.api, a).success, `align #${seed}: the laser alone is not enough`);
  set(v, 'pdV', hid.pd[0] + 0.01); set(v, 'pdH', hid.pd[1] - 0.01);
  set(v, 'drive', p.f0); set(v, 'drive', P.tuneFreq(p.f0, p.Q, 0.05));
  const m1 = sc.metrics(v.scn.api, a);
  ok(m1.success && m1.score >= 95 && m1.side === 'low' && m1.amp_below_peak_pct > 2 && m1.amp_below_peak_pct < 10, `align #${seed}: expert scores ${m1.score} (sum ${m1.sum}, ${m1.vert_V} and ${m1.horz_V} V, drive ${m1.amp_below_peak_pct} % under the peak)`);
  // the same detuning on the high side does not count
  S.drive = +(2 * p.f0 - P.tuneFreq(p.f0, p.Q, 0.05)).toFixed(4);
  ok(!sc.metrics(v.scn.api, a).success, `align #${seed}: the same amplitude on the high side of the resonance does not count`);
  S.drive = +P.tuneFreq(p.f0, p.Q, 0.05).toFixed(4);
  now += 2000; v.scn.recorder.event('judge', { rating: 4, cues: [sc.cues[0]], note: '' });
  const r = v.scn.finish('done', 4), ev = r.session.events;
  ok(r.metrics.success && r.session.format === TELEMETRY_FORMAT && r.session.scenario.id === 'align' && r.session.scenario.seed === seed && r.session.scenario.hidden.mis.laser[0] === hid.laser[0],
    `align #${seed}: the session (${ev.length} events) carries the format, the seed and the hidden misalignment`);
  ok(ev.some((e) => e.k === 'change' && e.key === 'laserX' && e.src === 'mouse') && ev.some((e) => e.k === 'snap' && e.m?.score != null) && ev.at(-1).k === 'end' && ev.at(-1).m.success && ev.find((e) => e.k === 'judge').m.success,
    `align #${seed}: changes, snapshots with the hidden score, the judgment and the end are recorded`);
  ok(!JSON.stringify(ev.filter((e) => e.k === 'snap').map((e) => e.state)).includes('probeSeed') && snap(S) === v.before && S.mis === null && v.scn.lastSession === r.session, `align #${seed}: the visitor's instrument is back as it was`);
}

// ---------------------------------------------------------------- feedback
for (const seed of [21, 22, 23, 24]) {
  const v = visitor(), a = v.scn.begin('feedback', true, 'trained', false, seed), sc = SCENARIOS.feedback, { S, sim } = v, start = a.hidden.start;
  frames(v, 1);
  const m0 = sc.metrics(v.scn.api, a);
  ok(S.mode === 'tapping' && S.spec === 'grating' && S.rate === 2 && S.px === 256 && S.fov === 30 && S.profile.preset === 'icon' && (start === 'low' ? S.igain < 0.4 : S.igain > 10),
    `feedback #${seed}: TappingMode on the grating at 2 Hz, starting ${start} (integral gain ${S.igain}, proportional ${S.pgain})`);
  ok(!m0.success && m0.score < 50 && m0.full_frame && (start === 'low' ? m0.trace_retrace_nm > FEEDBACK.diff_nm || m0.issues.length : m0.ring_nm > 1),
    `feedback #${seed}: doing nothing scores ${m0.score} (trace − retrace ${m0.trace_retrace_nm} nm, ringing ${m0.ring_nm} nm, pits ${m0.step_nm} nm${m0.issues.length ? `, ${m0.issues.join(', ')}` : ''})`);
  // an expert: integral gain 3, 1 Hz
  set(v, 'igain', 3); set(v, 'pgain', 5); set(v, 'rate', 1);
  const mid = sc.metrics(v.scn.api, a);
  ok(!mid.success && !mid.full_frame && mid.lines < 256, `feedback #${seed}: right after the change the frame does not count yet (${mid.lines} lines with these settings)`);
  frames(v, 2);
  const m1 = sc.metrics(v.scn.api, a);
  ok(m1.success && m1.score >= 60 && m1.full_frame && m1.trace_retrace_nm < FEEDBACK.diff_nm && m1.ring_nm < FEEDBACK.ring_nm, `feedback #${seed}: expert (gain 3, 1 Hz) scores ${m1.score}: trace − retrace ${m1.trace_retrace_nm} nm, ringing ${m1.ring_nm} nm, pits ${m1.step_nm} nm, ${m1.seconds} s`);
  if (seed === 21) {
    // slow answers score less, and the ways around the task do not count
    const t = now; now += 600000;
    const late = sc.metrics(v.scn.api, a);
    ok(late.success && late.score < m1.score && late.score >= 0.65 * m1.score, `feedback: the same result ten minutes later scores ${late.score} instead of ${m1.score}`);
    now = t;
    set(v, 'rsp', 0.99); frames(v, 2);
    const fe = sc.metrics(v.scn.api, a);
    ok(!fe.success && !fe.engaged && fe.score === 0, `feedback: a false engage (setpoint above the free amplitude) is not a flat, perfect image: ${fe.issues.join(', ')}`);
    set(v, 'rsp', 0.7); set(v, 'fov', 4); frames(v, 2);
    const zoom = sc.metrics(v.scn.api, a);
    ok(!zoom.success && zoom.issues.includes('scan size changed'), `feedback: zooming in on a flat terrace does not count (${zoom.issues.join(', ')})`);
    set(v, 'fov', 30); set(v, 'rate', 0.1); frames(v, 1);
    ok(!sc.metrics(v.scn.api, a).success, 'feedback: crawling at 0.1 Hz does not count');
    set(v, 'rate', 1); set(v, 'igain', 12); frames(v, 2);
    const osc = sc.metrics(v.scn.api, a);
    ok(!osc.success && osc.ring_nm > 1, `feedback: integral gain 12 fails on ringing (${osc.ring_nm} nm)`);
    set(v, 'igain', 0.3); frames(v, 2);
    const slow = sc.metrics(v.scn.api, a);
    ok(!slow.success && slow.trace_retrace_nm > FEEDBACK.diff_nm, `feedback: integral gain 0.3 fails on tracking (${slow.trace_retrace_nm} nm)`);
    set(v, 'igain', 3); frames(v, 2);
    ok(sc.metrics(v.scn.api, a).success, 'feedback: and back to gain 3 it passes again');
  }
  const r = v.scn.finish('done', 5);
  ok(r.metrics.success && r.session.scenario.hidden.start === start && r.session.events.some((e) => e.k === 'change' && e.key === 'igain' && e.to === 3) && snap(S) === v.before, `feedback #${seed}: recorded, and the visitor's instrument is back as it was`);
}
{
  // the way a headless script meets the task (SEM-view's scripting challenge): setup, set, restart, settle, metrics
  const S = defaultState(), sim = new Sim(S), api = { S, sim, setSpec: (x) => O.specState(S, sim, x), setMode: (m) => O.modeState(S, sim, m) };
  const sc = SCENARIOS.feedback, ch = { id: 'feedback', seed: 5, ...sc.setup(api, P.mulberry32(5)) };
  sim.invalidate('all'); O.settle(S, sim);
  const m0 = sc.metrics(api, ch);
  O.setState(S, sim, 'igain', 4); O.setState(S, sim, 'rate', 1); O.runOpState(S, sim, { op: 'action', v: 'restart' }); O.settle(S, sim);
  const m1 = sc.metrics(api, ch);
  ok(!m0.success && m1.success && m1.seconds === null, `feedback as a script challenge: ${m0.score} before, ${m1.score} after gain 4 at 1 Hz (no clock, so the time is not scored)`);
  O.setState(S, sim, 'igain', 0.3); sim.frame(); sim.frame();
  ok(!sc.metrics(api, ch).success, 'feedback as a script challenge: a worse gain set after the last look is judged on the frames scanned since');
}

// ---------------------------------------------------------------- calibrate
for (const seed of [31, 32, 33, 34, 35, 36]) {
  const v = visitor(), a = v.scn.begin('calibrate', true, 'student', false, seed), sc = SCENARIOS.calibrate, { S, sim } = v;
  frame(v, 6);
  const m0 = sc.metrics(v.scn.api, a), p = sim.probe;
  ok(S.mode === 'setup' && S.spec === 'grating' && S.calK === null && S.calS === null && S.calR === null && a.hidden.probeSeed === S.probeSeed && !m0.success && m0.score === 0 && Math.abs(m0.sens_err_pct) > 5 && Math.abs(m0.k_err_pct) > 10,
    `calibrate #${seed}: a ${S.probe} lever with its label ${m0.sens_err_pct} % off in sensitivity and ${m0.k_err_pct} % in spring constant; doing nothing scores ${m0.score}`);
  // typing the truth of the box is not a calibration; the thermal tune before the sensitivity is not one either
  mode(v, 'setup');
  const early = measure(v, 'calibrate_probe');
  set(v, 'calK', early.apply.calK);
  const mE = sc.metrics(v.scn.api, a);
  ok(!mE.success && !mE.k_ok, `calibrate #${seed}: the thermal tune with the box sensitivity gives k ${mE.k_err_pct} % off`);
  // an expert: force curve on the grating, apply; thermal tune, apply
  mode(v, 'fv');
  const s = measure(v, 'calibrate_sensitivity'); set(v, 'calS', s.apply.calS);
  ok(!sc.metrics(v.scn.api, a).success, `calibrate #${seed}: the sensitivity alone is not enough`);
  mode(v, 'setup');
  const k = measure(v, 'calibrate_probe'); set(v, 'calK', k.apply.calK);
  const m1 = sc.metrics(v.scn.api, a);
  ok(m1.success && m1.score >= 95 && within(S.calS, p.invols, 0.05) && within(S.calK, p.k, 0.1), `calibrate #${seed}: expert scores ${m1.score} (sensitivity ${m1.sens_err_pct} %, spring constant ${m1.k_err_pct} %)`);
  const r = v.scn.finish('done', 4);
  ok(r.metrics.success && r.session.events.some((e) => e.k === 'button' && e.id === 'analyze:calibrate_sensitivity' && e.m) && r.session.events.some((e) => e.k === 'mode' && e.to === 'fv') && snap(S) === v.before,
    `calibrate #${seed}: recorded with its analyses, and the visitor's instrument (and its own calibration) is back`);
}

// ---------------------------------------------------------------- modulus
for (const seed of [41, 42, 43]) {
  const v = visitor(), a = v.scn.begin('modulus', true, 'expert', false, seed), sc = SCENARIOS.modulus, { S, sim } = v;
  S.px = 128; sim.invalidate('px'); // the measurement does not depend on the number of lines: a faster test
  frames(v, 1);
  const m0 = sc.metrics(v.scn.api, a), p = sim.probe;
  ok(S.mode === 'pft' && S.spec === 'blend' && S.probe === 'tap150' && S.calS === null && S.calK === null && !m0.success && m0.score === 0 && !m0.measured, `modulus #${seed}: PeakForce on the blend, lever uncalibrated (sensitivity ${m0.sens_err_pct} % off); nothing measured scores ${m0.score}`);
  // measuring without calibrating is not an answer
  measure(v, 'measure_modulus');
  const mU = sc.metrics(v.scn.api, a);
  ok(mU.measured && !mU.success && Math.abs(mU.modulus_err_pct) > 25 && mU.score < 50, `modulus #${seed}: measured uncalibrated it reads ${mU.modulus_GPa} GPa (${mU.modulus_err_pct} %), score ${mU.score}`);
  // an expert: sensitivity on the grating, thermal tune, back to the blend, measure
  mode(v, 'fv'); O.specState(S, sim, 'grating'); frame(v, 3);
  set(v, 'calS', measure(v, 'calibrate_sensitivity').apply.calS);
  // a measurement on the grating is not the polystyrene
  measure(v, 'measure_modulus');
  ok(!sc.metrics(v.scn.api, a).success && !sc.metrics(v.scn.api, a).on_blend, `modulus #${seed}: a modulus measured on the grating does not count`);
  mode(v, 'setup');
  set(v, 'calK', measure(v, 'calibrate_probe').apply.calK);
  mode(v, 'pft'); frames(v, 1);
  const before = sc.metrics(v.scn.api, a);
  ok(!before.success, `modulus #${seed}: calibrated but not measured again, the task is not solved`);
  const res = measure(v, 'measure_modulus');
  const m1 = sc.metrics(v.scn.api, a);
  ok(S.spec === 'blend' && m1.success && m1.score >= 70 && Math.abs(m1.modulus_err_pct) <= 25 && m1.modulus_GPa === +res.values.E_stiff_GPa.toFixed(3),
    `modulus #${seed}: expert measures ${m1.modulus_GPa} GPa (true ${m1.true_modulus_GPa}, ${m1.modulus_err_pct} %), score ${m1.score}; calibration ${m1.sens_err_pct} % / ${m1.k_err_pct} % / radius ${m1.radius_err_pct} %`);
  // with the tip radius as well it is closer
  set(v, 'calR', p.R); frames(v, 2); v.scn.noteAnalysis(analyze(sim, S, 'measure_modulus'));
  const m2 = sc.metrics(v.scn.api, a);
  ok(m2.success && Math.abs(m2.modulus_err_pct) < Math.abs(m1.modulus_err_pct) && m2.score >= 95, `modulus #${seed}: with the tip radius calibrated ${m2.modulus_GPa} GPa (${m2.modulus_err_pct} %), score ${m2.score}`);
  const r = v.scn.finish('done', 5);
  ok(r.metrics.success && r.session.scenario.hidden.truth.E_PS_reduced_GPa > 2 && snap(S) === v.before, `modulus #${seed}: recorded, and the visitor's instrument is back as it was`);
}
{
  // as a script challenge nobody reports measurements: the frame as it reads is judged
  const S = defaultState(), sim = new Sim(S), api = { S, sim, setSpec: (x) => O.specState(S, sim, x), setMode: (m) => O.modeState(S, sim, m) };
  const sc = SCENARIOS.modulus, ch = { id: 'modulus', seed: 9, ...sc.setup(api, P.mulberry32(9)) };
  S.px = 128; sim.invalidate('all'); O.settle(S, sim);
  const m0 = sc.metrics(api, ch), p = sim.probe;
  Object.assign(S, { calS: p.invols, calK: p.k }); O.runOpState(S, sim, { op: 'action', v: 'restart' }); O.settle(S, sim);
  const m1 = sc.metrics(api, ch);
  ok(m0.measured && !m0.success && m1.success, `modulus as a script challenge: the frame reads ${m0.modulus_err_pct} % off uncalibrated, ${m1.modulus_err_pct} % with sensitivity and spring constant right`);
}

// ---------------------------------------------------------------- what every hidden start guarantees, over many seeds
{
  let bad = [];
  for (let seed = 1; seed <= 300; seed++) {
    const S = defaultState(), sim = new Sim(S), api = { S, sim, setSpec: (x) => O.specState(S, sim, x), setMode: (m) => O.modeState(S, sim, m) };
    for (const id of ['align', 'calibrate', 'modulus']) {
      const info = SCENARIOS[id].setup(api, P.mulberry32(seed * 7919)), m = SCENARIOS[id].metrics(api, { ...info, measured: null }), p = sim.probe, o = sim.optics;
      if (m.success || m.score >= 50) bad.push(`${id} ${seed} solved at the start`);
      if (id === 'align' && !(o.sum < 0.12 && Math.abs(S.mis.laser[0]) < 0.95 && Math.abs(S.mis.laser[1]) < 0.95 && Math.abs(S.mis.pd[0]) <= 0.6 && Math.abs(o.vert) > 1.79 && S.drive > p.f0 * 0.95 && S.drive < p.f0 * 1.05 && P.resonance(S.drive, p.f0, p.Q).amp < 0.6 && S.probe === 'tap300')) bad.push(`align ${seed} start`);
      if (id === 'calibrate' && !(Math.abs(p.sNom / p.invols - 1) > 0.07 && Math.abs(p.kNom / p.k - 1) > 0.12)) bad.push(`calibrate ${seed} label too close`);
      if (id === 'modulus' && !((p.invols / p.sNom < 0.92 || p.invols / p.sNom > 1.1) && p.R / p.RNom < 1.15 && S.probe === 'tap150')) bad.push(`modulus ${seed} probe`);
      if (JSON.stringify(info.target).match(/probeSeed|"k_N_m"|laser/)) bad.push(`${id} target leaks the answer`);
    }
  }
  ok(!bad.length, `300 seeds: the hidden starts are never solved, the knobs can reach the answer, and the public target never holds it${bad.length ? `: ${bad.slice(0, 4).join('; ')}` : ''}`);
}

// ---------------------------------------------------------------- hiding the truth, replay
{
  const v = visitor(), { S, sim } = v;
  v.scn.begin('calibrate', true, 'expert', false, 77);
  mode(v, 'fv');
  const r = measure(v, 'calibrate_sensitivity'), red = v.scn.redact(r);
  ok(r.rows.some((x) => x.truth != null) && red.rows.every((x) => x.truth === null && x.truthText === null && x.error === null) && red.rows[1].value === r.rows[1].value, 'during a task redact() strips the truth from an analysis result and keeps the measurement');
  set(v, 'calS', r.apply.calS); frame(v, 12); // (the recorder takes a snapshot every half second)
  const fin = v.scn.finish('done', 3), sess = JSON.parse(JSON.stringify(fin.session));
  ok(v.scn.redact(r) === r && redact(r).rows[1].truth === null, 'outside a task redact() leaves results alone');
  // replay: the recorded settings on the task's instrument, then back
  S.igain = 6; const mine = snap(S);
  v.scn.loadReplay(JSON.stringify(sess));
  ok(v.scn.replay && S.mode === 'setup' && S.probeSeed === sess.scenario.hidden.probeSeed && S.calS === null, 'replay starts on the task\'s instrument with its hidden probe');
  v.scn.replay.playing = false; v.scn.applyAt(sess.events.at(-1).t);
  ok(S.mode === 'fv' && S.calS === sess.events.at(-1).m.sensitivity_nm_V, 'replay applies the recorded settings at the end of the session');
  now += 1000; v.scn.tick(); v.scn.stopReplay();
  ok(v.scn.replay === null && snap(S) === mine, 'leaving the replay restores the visitor\'s instrument');
  // a task begun over another one keeps the first snapshot
  v.scn.begin('align', false, 'novice', false, 3); v.scn.begin('feedback', false, 'novice', false, 4);
  ok(v.scn.active.id === 'feedback' && S.mis === null, 'a task begun during another ends the first');
  v.scn.finish('gave_up');
  ok(snap(S) === mine, 'and at the end the instrument is the one from before the first task');
}
done('scenarios');
