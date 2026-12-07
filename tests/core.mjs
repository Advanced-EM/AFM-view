// Every mode runs headless and records finite data, the export is a valid .npz, and switching mode mounts a probe and
// a specimen the mode can use: node tests/core.mjs
import * as O from '../js/ops.js';
import * as P from '../js/physics.js';
import { MODES, CHANNELS, PROBE_FOR, SPEC_FOR, MAIN_CHANNEL } from '../js/modes.js';
import { collectData, toNpz, flatten } from '../js/export.js';
import { readNpy } from '../js/npy.js';
import { ok, fresh, done } from './_util.mjs';

const finite = (a) => { for (let i = 0; i < a.length; i++) if (!Number.isFinite(a[i])) return false; return true; };
// read a stored (uncompressed) zip: { name: bytes }
function unzip(u8) {
  const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength), end = u8.length - 22, files = {};
  if (dv.getUint32(0, true) !== 0x04034b50 || dv.getUint32(end, true) !== 0x06054b50) throw new Error('not a zip');
  const count = dv.getUint16(end + 10, true);
  let p = dv.getUint32(end + 16, true);
  for (let i = 0; i < count; i++) {
    if (dv.getUint32(p, true) !== 0x02014b50) throw new Error('bad central directory');
    const size = dv.getUint32(p + 24, true), nl = dv.getUint16(p + 28, true), at = dv.getUint32(p + 42, true), name = new TextDecoder().decode(u8.subarray(p + 46, p + 46 + nl));
    if (dv.getUint32(at, true) !== 0x04034b50 || dv.getUint16(at + 8, true) !== 0) throw new Error(`bad entry ${name}`);
    files[name] = u8.slice(at + 30 + nl, at + 30 + nl + size);
    p += 46 + nl;
  }
  return files;
}

// ---------------------------------------------------------------- every mode settles a frame at 128 lines
for (const m of MODES) {
  const { S, sim } = fresh({ px: 128 }), t = performance.now();
  try {
    if (m !== S.mode) O.modeState(S, sim, m);
    O.settle(S, sim);
    const bad = [];
    for (const [id] of CHANNELS[m]) for (const pass of [0, 1]) { const a = sim.ch[id]?.[pass]; if (!a || a.length !== 128 * 128 || !finite(a)) bad.push(`${id}[${pass}]`); }
    const d = collectData(sim, S), arrs = Object.entries(d.arrays);
    for (const [k, a] of arrs) if (!finite(a.data)) bad.push(k);
    const scanned = m === 'setup' ? arrs.length >= 5 : sim.frames >= 1 && sim.aux.n === 128 && arrs.length >= 2 * CHANNELS[m].length;
    ok(scanned && !bad.length, `${m}: ${m === 'setup' ? 'tune and thermal spectra' : `a frame of ${CHANNELS[m].length} channels`} on ${S.spec} with ${S.probe}, all finite${bad.length ? ` EXCEPT ${bad.join(', ')}` : ''} (${(performance.now() - t).toFixed(0)} ms)`);
    if (m !== 'setup') ok(finite(flatten(sim.ch.height[0], 128, 'plane')) && finite(flatten(sim.ch.height[0], 128, 'line')), `${m}: plane and line flattening stay finite`);
  } catch (e) { ok(false, `${m}: ${e.message}`); }
}

// ---------------------------------------------------------------- the export is a zip NumPy can open
for (const m of ['tapping', 'setup', 'fv', 'cafm']) {
  const { S, sim } = fresh({ px: 128 });
  if (m !== S.mode) O.modeState(S, sim, m);
  O.settle(S, sim);
  const d = collectData(sim, S), z = toNpz(d);
  try {
    const files = unzip(z), names = Object.keys(files), meta = JSON.parse(new TextDecoder().decode(files['metadata.json']));
    ok(names.length === Object.keys(d.arrays).length + 1 && names.includes('metadata.json'), `${m}: .npz holds ${names.length - 1} arrays and metadata.json`);
    ok(meta.format === 'afm-view-data/1' && meta.mode === m && meta.simulated === true && !('mis' in meta.state), `${m}: metadata.json parses (format ${meta.format}), and does not carry the hidden misalignment`);
    let same = true;
    for (const [k, a] of Object.entries(d.arrays)) {
      const r = readNpy(files[`${k}.npy`].buffer);
      if (r.shape.join() !== a.shape.join() || r.data.length !== a.data.length || r.data[0] !== Math.fround(a.data[0]) || r.data.at(-1) !== Math.fround(a.data.at(-1))) same = false;
      if (JSON.stringify(meta.arrays[k]?.shape) !== JSON.stringify(a.shape)) same = false;
    }
    ok(same, `${m}: every array reads back with its shape and values`);
  } catch (e) { ok(false, `${m}: export ${e.message}`); }
}

// ---------------------------------------------------------------- switching mode mounts what the mode needs
{
  const suits = (S) => (!PROBE_FOR[S.mode] || PROBE_FOR[S.mode].includes(S.probe)) && (!SPEC_FOR[S.mode] || SPEC_FOR[S.mode].includes(S.spec));
  let bad = [];
  // from the default instrument, and from every specimen and probe an operator may have left on it
  for (const m of MODES) for (const sp of Object.keys(P.SPECIMENS)) for (const pr of Object.keys(P.PROBES)) {
    const { S, sim } = fresh({ mode: m === 'setup' ? 'tapping' : 'setup' }); // set-up takes any probe and specimen
    O.specState(S, sim, sp); O.probeState(S, sim, pr);
    O.modeState(S, sim, m);
    if (S.mode !== m || !suits(S) || !(CHANNELS[m].length === 0 || CHANNELS[m].some((c) => c[0] === S.chan))) bad.push(`${sp}+${pr}→${m}: ${S.spec}, ${S.probe}, ${S.chan}`);
  }
  ok(!bad.length, `mode switch from any specimen and probe mounts a compatible pair and shows one of the mode's channels${bad.length ? `: ${bad.slice(0, 5).join('; ')}` : ''}`);
  // a walk through all the modes and back on one instrument
  const { S, sim } = fresh({ px: 128 }); bad = [];
  for (const m of [...MODES, ...[...MODES].reverse()]) { if (m !== S.mode) O.modeState(S, sim, m); if (!suits(S)) bad.push(m); }
  ok(!bad.length, `a walk through all ${MODES.length} modes and back keeps a compatible probe and specimen${bad.length ? `: ${bad.join(', ')}` : ''}`);
  ok(MODES.every((m) => m === 'setup' || CHANNELS[m].some((c) => c[0] === MAIN_CHANNEL[m])), 'every mode has its main channel');
  // mounting a probe starts its calibration over; a fresh one is another lever
  const a = fresh(); Object.assign(a.S, { calK: 30, calS: 50, calR: 9, drive: 299 });
  O.probeState(a.S, a.sim, 'tap150', true);
  ok(a.S.calK === null && a.S.calS === null && a.S.calR === null && a.S.drive === null && a.S.probeSeed !== 1, 'a new probe clears the calibrations and the tune');
}
done('core');
