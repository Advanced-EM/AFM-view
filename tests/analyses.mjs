// Every calibration and measurement against what the simulator knows to be true: node tests/analyses.mjs
import * as O from '../js/ops.js';
import * as P from '../js/physics.js';
import { analyze } from '../js/analyze.js';
import { ok, todo, fresh, within, pct, done } from './_util.mjs';

const run = (S, sim, name) => { O.settle(S, sim); return analyze(sim, S, name); };

// ---------------------------------------------------------------- thermal tune: the spring constant
for (const probe of ['tap300', 'tap150', 'contact']) {
  const { S, sim } = fresh();
  O.probeState(S, sim, probe); O.modeState(S, sim, 'setup');
  const p = sim.probe;
  S.calS = p.invols;
  const a = run(S, sim, 'calibrate_probe');
  ok(within(a.values.k_N_m, p.k, 0.1), `calibrate_probe (${probe}, true sensitivity): k ${a.values.k_N_m.toFixed(3)} N/m (true ${p.k.toFixed(3)}, ${pct(a.values.k_N_m, p.k)}; label ${p.kNom})`);
  ok(within(a.values.f0_kHz, p.f0, 0.002) && within(a.values.Q, p.Q, 0.15), `calibrate_probe (${probe}): f0 ${a.values.f0_kHz.toFixed(2)} kHz (true ${p.f0.toFixed(2)}), Q ${a.values.Q.toFixed(0)} (true ${p.Q.toFixed(0)})`);
  // with the box sensitivity the answer is off by its square
  S.calS = null;
  const b = analyze(sim, S, 'calibrate_probe'), want = p.k * (p.invols / p.sNom) ** 2;
  ok(within(b.values.k_N_m, want, 0.1), `calibrate_probe (${probe}, box sensitivity): k ${b.values.k_N_m.toFixed(3)} N/m, wrong by the square of the sensitivity error as expected (${want.toFixed(3)})`);
}

// ---------------------------------------------------------------- deflection sensitivity from a force curve on a hard surface
for (const probe of ['tap150', 'ptir', 'scanasyst', 'contact']) {
  const { S, sim } = fresh({ px: 128 });
  O.probeState(S, sim, probe); O.modeState(S, sim, 'fv');
  const a = run(S, sim, 'calibrate_sensitivity'), p = sim.probe;
  ok(S.spec === 'grating' && within(a.values.sensitivity_nm_V, p.invols, 0.05), `calibrate_sensitivity (${probe}, grating, fv): ${a.values.sensitivity_nm_V.toFixed(2)} nm/V (true ${p.invols.toFixed(2)}, ${pct(a.values.sensitivity_nm_V, p.invols)}; box ${p.sNom.toFixed(2)})`);
}
{
  // CORE BUG: with the exhibit's default lever (tap300, 40 N/m) Force volume on the grating keeps that lever and its
  // 400 nN trigger, the tip indents the silicon by about a tenth of the lever's deflection, and calibrate_sensitivity
  // reads 8–12 % high (7–11 % with the diamond lever) while its note says "on a hard surface the slope is the lever
  // alone". The thermal tune that follows is then 15–23 % low. Not fatal here: reported to the core's author.
  const { S, sim } = fresh({ px: 128 });
  O.modeState(S, sim, 'fv');
  const a = run(S, sim, 'calibrate_sensitivity'), p = sim.probe;
  todo(within(a.values.sensitivity_nm_V, p.invols, 0.05), `calibrate_sensitivity (default ${S.probe}, grating, fv): ${a.values.sensitivity_nm_V.toFixed(2)} nm/V (true ${p.invols.toFixed(2)}, ${pct(a.values.sensitivity_nm_V, p.invols)}): a 40 N/m lever indents the grating`);
}
{
  // on the polymer the tip sinks in: the analysis must not pass for a calibration
  const { S, sim } = fresh({ px: 128 });
  O.specState(S, sim, 'blend'); O.probeState(S, sim, 'tap150'); O.modeState(S, sim, 'fv');
  const a = run(S, sim, 'calibrate_sensitivity'), p = sim.probe;
  ok(a.values.sensitivity_nm_V > 1.1 * p.invols, `calibrate_sensitivity on the polymer blend reads too high (${pct(a.values.sensitivity_nm_V, p.invols)}): not a calibration surface`);
}

// ---------------------------------------------------------------- modulus of the blend in PeakForce
{
  // seed 14 of the 5 N/m lever: softer than its label (k ×0.79), less sensitive (×0.92), blunter tip (×1.27)
  const { S, sim } = fresh({ px: 128 });
  O.specState(S, sim, 'blend'); O.modeState(S, sim, 'pft');
  S.probeSeed = 14; O.probeState(S, sim, 'tap150');
  const p = sim.probe, ps = P.Ered(P.MAT.PS, p.Et), ld = P.Ered(P.MAT.LDPE, p.Et);
  const un = run(S, sim, 'measure_modulus').values;
  Object.assign(S, { calK: p.k, calS: p.invols, calR: p.R }); sim.invalidate('all');
  const cal = run(S, sim, 'measure_modulus').values;
  ok(S.mode === 'pft' && S.probe === 'tap150' && S.spec === 'blend', 'PeakForce on the blend with the 5 N/m lever');
  ok(within(cal.E_stiff_GPa, ps, 0.25) && within(cal.E_soft_GPa, ld, 0.25), `measure_modulus, calibrated to the truth: PS ${cal.E_stiff_GPa.toFixed(2)} GPa (${ps.toFixed(2)}, ${pct(cal.E_stiff_GPa, ps)}), LDPE ${cal.E_soft_GPa.toFixed(3)} GPa (${ld.toFixed(3)}, ${pct(cal.E_soft_GPa, ld)})`);
  ok(!within(un.E_stiff_GPa, ps, 0.25) && !within(un.E_soft_GPa, ld, 0.25) && Math.abs(un.E_stiff_GPa / ps - 1) > 2 * Math.abs(cal.E_stiff_GPa / ps - 1),
    `measure_modulus, uncalibrated (probe seed 14): PS ${un.E_stiff_GPa.toFixed(2)} GPa (${pct(un.E_stiff_GPa, ps)}), LDPE ${un.E_soft_GPa.toFixed(3)} GPa (${pct(un.E_soft_GPa, ld)})`);
  // the operator's own route: sensitivity on the grating, thermal tune, back to the blend (tip radius left nominal)
  Object.assign(S, { calK: null, calS: null, calR: null });
  O.modeState(S, sim, 'fv'); O.specState(S, sim, 'grating');
  S.calS = run(S, sim, 'calibrate_sensitivity').apply.calS;
  O.modeState(S, sim, 'setup');
  S.calK = run(S, sim, 'calibrate_probe').apply.calK;
  O.modeState(S, sim, 'pft');
  const op = run(S, sim, 'measure_modulus').values;
  ok(S.spec === 'blend' && within(S.calS, p.invols, 0.05) && within(S.calK, p.k, 0.1), `operator's calibration: sensitivity ${pct(S.calS, p.invols)}, spring constant ${pct(S.calK, p.k)}; PeakForce loads the blend again`);
  // about 23 % high (±1 % from one thermal tune to the next): 13 % is the nominal tip radius, the rest the sensitivity read 2.4 % high on the grating, squared in the spring constant
  ok(within(op.E_stiff_GPa, ps, 0.3) && Math.abs(op.E_stiff_GPa / ps - 1) < 0.5 * Math.abs(un.E_stiff_GPa / ps - 1), `measure_modulus after the operator's calibration: PS ${op.E_stiff_GPa.toFixed(2)} GPa (${pct(op.E_stiff_GPa, ps)})`);
}

// ---------------------------------------------------------------- particles, oxide, magnetic tracks
{
  const { S, sim } = fresh({ px: 256 });
  O.specState(S, sim, 'nano'); S.fov = 1; sim.invalidate('fov');
  const a = run(S, sim, 'measure_particles');
  ok(within(a.values.diameter_nm, 20, 0.1) && a.values.count >= 3, `measure_particles (nano, 1 µm, 256 lines): height ${a.values.diameter_nm.toFixed(1)} nm over ${a.values.count} particles (20 nm)`);
  ok(a.values.tip_radius_nm > 0.5 * sim.probe.R && a.values.tip_radius_nm < 2 * sim.probe.R, `measure_particles: tip radius ${a.values.tip_radius_nm.toFixed(1)} nm from the widths (true ${sim.probe.R.toFixed(1)} nm)`);
}
{
  const { S, sim } = fresh({ px: 128 });
  O.modeState(S, sim, 'cafm');
  const a = run(S, sim, 'measure_oxide'), t = a.rows[0].truth;
  ok(S.spec === 'oxide' && within(a.values.tox_nm, t, 0.1), `measure_oxide (oxide, cafm): ${a.values.tox_nm.toFixed(2)} nm (true ${t.toFixed(2)} nm under the cursor, ${pct(a.values.tox_nm, t)})`);
}
{
  const { S, sim } = fresh({ px: 256 });
  O.modeState(S, sim, 'mfm');
  const a = run(S, sim, 'measure_period');
  ok(S.spec === 'disk' && S.probe === 'mag' && within(a.values.period_y_um, 1, 0.05), `measure_period (disk, mfm): track pitch ${a.values.period_y_um?.toFixed(3)} µm (1 µm)`);
}

// ---------------------------------------------------------------- a miscalibrated scanner is found from the grating
{
  const { S, sim } = fresh();
  S.profile.zCal = 1.08; sim.invalidate('profile');
  const a = run(S, sim, 'calibrate_scanner');
  ok(within(a.values.zCal, 1.08, 0.01), `calibrate_scanner with profile.zCal = 1.08: ${a.values.zCal.toFixed(4)} (step shown ${a.values.step_nm.toFixed(1)} nm)`);
  S.profile.zCal = 1; S.profile.xCal = 0.95; sim.invalidate('profile');
  const b = run(S, sim, 'calibrate_scanner');
  ok(within(b.values.xCal, 0.95, 0.01), `calibrate_scanner with profile.xCal = 0.95: ${b.values.xCal?.toFixed(4)} (pitch shown ${b.values.pitch_um?.toFixed(3)} µm)`);
}
done('analyses');
