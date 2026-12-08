// Measured scans and the calibration of the twin against them: the NanoScope reader on files written the way the
// instrument writes them, the surface taken from trace and retrace, the gain scale recovered from scans made with a
// known one, and the settings the calibrated twin recommends, checked on the instrument that made the scans.
// (No hardware: the "instrument" is a twin with a hidden gain scale and noise.)   node tests/calibrate.mjs
import { ok, fresh, done, within } from './_util.mjs';
import { writeSpm } from './_spm.mjs';
import * as O from '../js/ops.js';
import * as P from '../js/physics.js';
import { parseValue, readNanoScope } from '../js/nanoscope.js';
import { readMeasured, surfaceOf, twinState, useAsSpecimen, median } from '../js/measured.js';
import { fitScan, calibrate, optimise } from '../js/calibrate.js';
import { newProfile, sanitizeProfile } from '../js/profile.js';
import { collectData, toNpz } from '../js/export.js';
import { traceGap } from '../js/connect.js';

// ---- the instrument: a twin whose gain numbers are worth half the exhibit's, with its own noise
const TRUE = 0.5;
function instrument(over = {}, gain = TRUE) {
  const { S, sim } = fresh({ spec: 'grating', fov: 30, px: 256, rate: 4, igain: 2, pgain: 5, clarity: 'real', ...over });
  Object.assign(S.profile, { gain, zNoise: 0.08, drift: 0 });
  O.settle(S, sim);
  return { S, sim };
}
function spm({ S, sim }, { both = true, error = true, sizeUnit = 'nm' } = {}) {
  const n = S.px, sens = sim.probe.invols, h = sim.ch.height, e = sim.ch.error, Z = ['Sens. ZsensSens', 100, 'nm/V'], E = ['Sens. Amplitude Error', 1, 'mV/V'], images = [];
  images.push({ name: 'Height Sensor', direction: 'Trace', data: h[0], soft: Z });
  if (both) images.push({ name: 'Height Sensor', direction: 'Retrace', data: h[1], soft: Z });
  if (error) images.push({ name: 'Amplitude Error', direction: 'Trace', data: e[0], soft: E });
  if (error && both) images.push({ name: 'Amplitude Error', direction: 'Retrace', data: e[1], soft: E });
  images.push({ name: 'Phase', direction: 'Trace', data: sim.ch.phase[0], soft: ['Sens. Phase', 1, 'º/V'] });
  return writeSpm({ samps: n, lines: n, fovNm: S.fov * 1000, rate: S.rate, images, sizeUnit, scanner: [['Sens. DeflSens', sens.toFixed(4), 'nm/V']],
    scanList: [['@2:TMSetAmplitude', `V [Sens. DeflSens] (0.0003750000 V/LSB) ${((S.rsp * S.a0) / sens).toFixed(6)} V`], ['Integral gain', S.igain], ['Proportional gain', S.pgain], ['LookAhead gain', 0.8], ['Drive feedback integral gain', 9],
      ['Drive frequency', `${sim.drive.toFixed(3)} kHz`], ['Spring Constant', sim.probe.kNom]] });
}

// ---- the reader
{
  const v = parseValue('V [Sens. Zsens] (0.006713867 V/LSB) 14.03256 V');
  ok(v.soft === 'Sens. Zsens' && v.hard === 0.006713867 && v.value === 14.03256 && v.unit === 'V', 'a scaled value: its soft scale, hard scale, value and unit');
  ok(parseValue('S [Height] "Height"').text === 'Height' && parseValue('5 2.5 ~m').values[1] === 2.5 && parseValue('Enabled').text === 'Enabled', 'a channel name, a pair of numbers, plain text');
  const n = 64, data = new Float32Array(n * 32); for (let r = 0; r < 32; r++) for (let c = 0; c < n; c++) data[r * n + c] = r * 2 + c * 0.1 - 20;
  for (const sizeUnit of ['nm', '~m']) {
    const f = readNanoScope(writeSpm({ samps: n, lines: 32, fovNm: 5000, rate: 1, sizeUnit, images: [{ name: 'Height', direction: 'Retrace', data, soft: ['Sens. Zsens', 12.5, 'nm/V'] }] })), im = f.images[0];
    let worst = 0; for (let q = 0; q < data.length; q++) worst = Math.max(worst, Math.abs(im.data[q] - data[q]));
    ok(f.images.length === 1 && im.name === 'Height' && im.direction === 'retrace' && im.unit === 'nm' && im.samps === n && im.lines === 32 && worst < 0.002, `an image comes back in nm, top line first (worst ${worst.toExponential(1)} nm), size in ${sizeUnit}`);
    ok(Math.abs(im.fovX - 5) < 1e-9 && Math.abs(im.fovY - 2.5) < 1e-9, 'with its scan size, and half of it for a 2:1 frame');
  }
  let msg = ''; try { readNanoScope(new TextEncoder().encode('hello').buffer); } catch (e) { msg = e.message; }
  ok(/not a NanoScope file/.test(msg), 'another file is refused');
}

// ---- a tapping scan, 4 Hz: the loop lags visibly
const inst = instrument(), scan = readMeasured(spm(inst), 'grating-4Hz.spm');
{
  ok(scan.mode === 'tapping' && scan.modeFrom === 'channels' && scan.samps === 256 && scan.fovX === 30 && scan.rate === 4, 'the scan: TappingMode (from its error channel), 256 samples, 30 µm, 4 Hz');
  ok(scan.igain === 2 && scan.pgain === 5, 'the feedback gains, not the look-ahead or the drive gains');
  ok(within(scan.sens, inst.sim.probe.invols, 0.001) && within(scan.ampSet, 35, 0.01) && scan.error.unit === 'mV' && within(scan.error.toNm, inst.sim.probe.invols / 1000, 0.001), 'the sensitivity, the amplitude setpoint in nm, the error in mV');
  const { state, assumed } = twinState(scan);
  ok(state.probe === 'tap300' && state.px === 256 && within(state.a0, 50, 0.01) && state.rsp === 0.7 && assumed.some((a) => /free amplitude/.test(a)), 'the twin at its settings: the 300 kHz lever, and the free amplitude assumed and said so');
}
const surf = surfaceOf(scan);
{
  // the true surface under the scan: the tip-dilated grating plus the sample tilt the height sensor records
  const n = 256, A = inst.sim.aux, sp = inst.sim.spec, tx = Math.tan(sp.tilt[0] * P.DEG) * 1000 * A.fx / n, ty = Math.tan(sp.tilt[1] * P.DEG) * 1000 * A.fy / n;
  // (the height sits a constant above the surface, the tip's mean distance: compare after removing the median offset)
  const dH = [], dM = [];
  for (let j = 0; j < n; j += 4) for (let i = 0; i < n; i++) { const q = j * n + i, tr = A.H[q] + tx * (i - n / 2) + ty * (j - n / 2); dH.push(surf.H[q] - tr); dM.push((surf.t[q] + surf.r[q]) / 2 - tr); }
  const spread = (d) => { const m = median(d); return d.reduce((a, v) => a + Math.abs(v - m), 0) / d.length; }, eH = spread(dH), eM = spread(dM);
  ok(eH < 0.5 * eM, `the surface from the settled direction is closer to the truth than the mean of trace and retrace (${eH.toFixed(1)} against ${eM.toFixed(1)} nm)`);
  ok(surf.noise > 0.05 && surf.noise < 0.2 && surf.lag > 10, `the height noise from trace − retrace: ${surf.noise.toFixed(3)} nm (0.08 put in, plus the detector's)`);
}
const fit = fitScan(scan, newProfile('icon'), { surf });
{
  ok(fit.method === 'trace-retrace' && fit.bounded === 'both' && within(fit.gain, TRUE, 0.25), `the gain scale from trace − retrace: ${fit.gain.toFixed(3)} (true ${TRUE}), range ${fit.range.map((v) => v.toFixed(2)).join('–')}`);
  ok(fit.explained.after > 0.9 && fit.explained.before < fit.explained.after - 0.1, `the twin reproduces ${Math.round(fit.explained.after * 100)} % of the measured trace − retrace difference (${Math.round(fit.explained.before * 100)} % before)`);
  ok(fit.loop && fit.loop.r > 0.9 && within(fit.loop.gain, TRUE, 0.2), `the loop's own estimate, from height and error: ${fit.loop.gain.toFixed(3)}`);
  ok(fit.line.measured.t.length === 256 && fit.line.after.r.length === 256, 'with one line to look at: measured and twin, both directions');
}

// ---- what a scan can and cannot tell
{
  const one = fitScan(readMeasured(spm(inst, { both: false }), 'trace-only.spm'));
  ok(one.method === 'loop' && within(one.gain, TRUE, 0.25) && one.notes.some((t) => /one direction/.test(t)), `one direction with its error channel: the loop's estimate is used (${one.gain.toFixed(3)})`);
  const none = fitScan(readMeasured(spm(inst, { both: false, error: false }), 'height-only.spm'));
  ok(none.gain === null && none.bounded === 'none', 'one direction of the height alone cannot calibrate the loop, and says what to capture');
  const fast = fitScan(readMeasured(spm(instrument({ rate: 12 })), 'grating-12Hz.spm'));
  ok(fast.rough && fast.notes.some((t) => /rough estimate/.test(t)) && fast.notes.some((t) => /slower scan/i.test(t)), `a scan too fast for either direction to settle is flagged as a rough estimate (${Math.round(fast.unsettled * 100)} % of the frame unsettled)`);
  const flat = instrument({ spec: 'hopg', fov: 3, rate: 0.5, igain: 4 }), fs = readMeasured(spm(flat, { error: false }), 'graphite-slow.spm'), ff = fitScan(fs);
  ok(ff.bounded === 'below' && ff.notes.some((t) => /lower limit/.test(t)), 'a slow scan of a flat surface gives only a lower limit, and says so');
  const cal = calibrate([fs], newProfile('icon'));
  ok(cal.notes.some((t) => /lower limit/.test(t)) && cal.range[1] === Infinity, 'so does a calibration from that scan alone');
}

// ---- several scans, one profile
const inst1 = instrument({ rate: 1 }), scan1 = readMeasured(spm(inst1), 'grating-1Hz.spm');
const cal = calibrate([scan, scan1, readMeasured(spm(instrument({ rate: 12 })), 'grating-12Hz.spm')], newProfile('icon'));
{
  ok(within(cal.profile.gain, TRUE, 0.25) && cal.profile.calibrated.gain.from.length === 3 && cal.fits[2].rough, `three scans: gain scale ${cal.profile.gain} (the scan that was too fast does not count)`);
  ok(cal.profile.zNoise > 0.05 && cal.profile.zNoise < 0.2 && cal.profile.calibrated.zNoise, `and height noise ${cal.profile.zNoise} nm`);
  ok(sanitizeProfile(JSON.parse(JSON.stringify(cal.profile))).gain === cal.profile.gain, 'the calibrated profile saves and loads');
}

// ---- faster settings, checked on the instrument
{
  const opt = optimise(scan1, cal.profile, { surf: cal.fits[1].surf });
  ok(opt.best && opt.best.rate > scan1.rate && opt.best.error <= opt.tolerance && opt.table.at(-1).error > opt.table[0].error, `from 1 Hz: ${opt.best?.rate} Hz at gains ${opt.best?.igain} / ${opt.best?.pgain} keeps the error within ${opt.tolerance.toFixed(1)} nm (${opt.speedup?.toFixed(1)}× faster)`);
  const again = instrument({ rate: opt.best.rate, igain: opt.best.igain, pgain: opt.best.pgain }), g0 = traceGap(inst1.sim.ch.height[0], inst1.sim.ch.height[1], 256), g1 = traceGap(again.sim.ch.height[0], again.sim.ch.height[1], 256);
  ok(g1 < 1.3 * g0 && !again.sim.warn, `on the instrument those settings give trace − retrace ${g1.toFixed(1)} nm (it was ${g0.toFixed(1)} nm at 1 Hz), with no warning`);
  const tight = optimise(scan1, cal.profile, { surf: cal.fits[1].surf, tolerance: 0.2 });
  ok(tight.best === null, 'a tolerance no setting reaches gives no recommendation');
}

// ---- AFM-view data (a frame from Connections, or exported) goes the same way
{
  const s2 = readMeasured(toNpz(collectData(inst.sim, inst.S)).buffer, 'frame.npz'), f2 = fitScan(s2);
  ok(s2.mode === 'tapping' && s2.igain === 2 && s2.error.unit === 'mV' && within(f2.gain, TRUE, 0.25), `an .npz frame: gain scale ${f2.gain.toFixed(3)}`);
}

// ---- the measured surface as the exhibit's specimen, and the gain scale in the simulator
{
  useAsSpecimen(scan, surf);
  const { S, sim } = fresh({ px: 256, rate: 0.5, igain: 4 });
  O.specState(S, sim, 'measured'); O.settle(S, sim);
  const d = [], n = 256; for (let q = 0; q < n * n; q += 7) d.push(sim.ch.height[0][q] - surf.H[q]);
  const m = median(d), e = d.reduce((a, v) => a + Math.abs(v - m), 0) / d.length;
  ok(S.fov === 30 && sim.aux.K === 0 && e < 3, `the twin scans the measured surface as it is, without adding a tip (${e.toFixed(2)} nm from it at 0.5 Hz)`);
  O.modeState(S, sim, 'pft');
  ok(S.spec === 'measured', 'and it stays when the mode changes');
  delete P.SPECIMENS.measured;
  const a = fresh(), b = fresh(); b.S.profile.gain = 0.25; O.settle(a.S, a.sim); O.settle(b.S, b.sim);
  ok(traceGap(b.sim.ch.height[0], b.sim.ch.height[1], 256) > 1.5 * traceGap(a.sim.ch.height[0], a.sim.ch.height[1], 256), 'a profile with a lower gain scale lags more at the same gain numbers');
}
done('calibrate');
