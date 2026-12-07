// The feedback loop on the calibration grating (TappingMode): good gains measure the standard, too much gain
// oscillates, too little smears the walls, and a laser off the lever cannot engage: node tests/feedback.mjs
import * as O from '../js/ops.js';
import { analyze } from '../js/analyze.js';
import { frameStats, FEEDBACK } from '../js/scenarios.js';
import { ok, fresh, within, pct, done } from './_util.mjs';

// scan one frame, keeping the largest ringing and the warnings met on the way
function scan(over) {
  const { S, sim } = fresh(over);
  let ring = 0; const warns = new Set();
  sim.ready();
  while (sim.frames < 1) { sim.scanLine(); ring = Math.max(ring, sim.flags.ring); if (sim.warn) warns.add(sim.warn); }
  return { S, sim, ring, last: sim.flags.ring, warns: [...warns], ...frameStats(sim) };
}

// default gains (integral 2, 1 Hz, 30 µm, 256 lines): the grating reads its certified values
const d = scan({});
{
  const a = analyze(d.sim, d.S, 'calibrate_scanner');
  ok(d.S.mode === 'tapping' && d.S.spec === 'grating' && d.S.igain === 2, 'the exhibit starts in TappingMode on the grating at integral gain 2');
  ok(within(a.values.step_nm, 180, 0.02), `default gains: step height ${a.values.step_nm.toFixed(1)} nm (180 nm, ${pct(a.values.step_nm, 180)})`);
  ok(within(a.values.pitch_um, 10, 0.02), `default gains: pitch ${a.values.pitch_um.toFixed(3)} µm (10 µm, ${pct(a.values.pitch_um, 10)})`);
  ok(d.ring < 0.1 && !d.warns.some((w) => /oscillat/i.test(w)) && d.sim.flags.engaged, `default gains: engaged, quiet loop (ringing ${d.ring.toFixed(3)} nm), no oscillation warning`);
}

// integral gain 12: the loop oscillates and the instrument says so
{
  const h = scan({ igain: 12 });
  ok(h.last > 1 && h.last > 50 * d.last, `integral gain 12: sim.flags.ring ${h.last.toFixed(1)} nm (${d.last.toFixed(3)} nm at gain 2)`);
  ok(/oscillat/i.test(h.sim.warn ?? ''), `integral gain 12: warning "${h.sim.warn}"`);
}

// too little gain at speed against a good loop: trace and retrace come apart
{
  const lo = scan({ igain: 0.2, rate: 2 }), good = scan({ igain: 3, rate: 1 });
  ok(lo.diff > 1.4 * good.diff, `trace − retrace: ${lo.diff.toFixed(1)} nm RMS at gain 0.2 and 2 Hz, ${good.diff.toFixed(1)} nm at gain 3 and 1 Hz`);
  ok(lo.step < 0.7 * 180 && within(good.step, 180, 0.05), `the pits read ${lo.step.toFixed(0)} nm deep at gain 0.2 and 2 Hz, ${good.step.toFixed(0)} nm at gain 3 and 1 Hz`);
  ok(lo.warns.some((w) => /parachut|losing the surface/i.test(w)), 'gain 0.2 at 2 Hz: the instrument warns that the tip is losing the surface');
  // the threshold of the training task separates them (js/scenarios.js FEEDBACK)
  ok(good.diff < FEEDBACK.diff_nm && good.ring < FEEDBACK.ring_nm && lo.diff > FEEDBACK.diff_nm, `the training threshold (${FEEDBACK.diff_nm} nm, ringing ${FEEDBACK.ring_nm} nm) passes the good loop and fails the slow one`);
}
// the same threshold over the range the task promises: gains 2–5 at 1 Hz or slower pass, 0.3 and 12 do not
{
  const rows = [];
  for (const [igain, rate, want] of [[2, 1, true], [5, 1, true], [2, 0.5, true], [5, 0.5, true], [0.3, 1, false], [0.3, 0.5, false], [0.3, 2, false], [12, 1, false], [12, 0.5, false]]) {
    const r = scan({ igain, rate }), pass = r.diff < FEEDBACK.diff_nm && r.ring < FEEDBACK.ring_nm && within(r.step, 180, FEEDBACK.step_tol);
    rows.push(`${igain}@${rate} Hz ${r.diff.toFixed(1)} nm/${r.ring.toFixed(2)}${pass === want ? '' : ' WRONG'}`);
    if (pass !== want) ok(false, `gain ${igain} at ${rate} Hz should ${want ? 'pass' : 'fail'}: trace − retrace ${r.diff.toFixed(1)} nm, ringing ${r.ring.toFixed(3)} nm, step ${r.step.toFixed(0)} nm`);
  }
  ok(!rows.some((r) => r.endsWith('WRONG')), `task threshold over gain and rate (diff/ring): ${rows.join(', ')}`);
}

// a laser that misses the lever (hidden misalignment in S.mis): no sum signal, no engage, a flat image
{
  const m = scan({ mis: { laser: [0.7, 0.1], pd: [0, 0] } });
  ok(m.sim.optics.sum < 0.12, `laser misaligned by S.mis: sum ${(m.sim.optics.sum * 100).toFixed(1)} %`);
  ok(m.sim.flags.engaged === false && /laser/i.test(m.sim.warn ?? ''), `not engaged: "${m.sim.warn}"`);
  ok(m.step < 5, `no relief recorded without the tip on the surface (${m.step.toFixed(2)} nm)`);
  // the knobs can reach it: auto align puts them on the hidden offsets
  O.runOpState(m.S, m.sim, { op: 'action', v: 'autoalign' });
  ok(m.sim.optics.sum > 0.99 && Math.abs(m.sim.optics.vert) < 0.01, `auto align finds the lever again (sum ${(m.sim.optics.sum * 100).toFixed(0)} %)`);
}
done('feedback');
