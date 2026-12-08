// Calibrate the twin against scans measured on the instrument, and find faster settings with the calibrated twin.
// Copyright © 2026 Roberto dos Reis. All rights reserved.
//   node tools/calibrate.mjs scans/*.spm
//   node tools/calibrate.mjs friday.spm today.spm --out my-afm.json --tolerance 1.5
//   node tools/calibrate.mjs scan.spm --inspect            (only show what the file holds: nothing is fitted)
// Files: NanoScope images (.spm, .000, …) or AFM-view data (.npz: Export data, or a frame from Connections).
// Options:
//   --profile <file.json>   the instrument profile to start from (default: the Dimension Icon class preset)
//   --out <file.json>       save the calibrated profile (load it in the exhibit: Digital twin → Load session)
//   --tolerance <nm>        how far the height may be from the surface (RMS); default: what the twin predicts for the
//                           settings each scan was taken with, that is "no worse than my scan"
//   --max-rate <Hz>         the fastest scan rate to consider (default 20);  --max-gain <n> the highest gain, in the
//                           twin's own units, to recommend (default 5: above it the twin's loop overshoots edges)
//   --no-optimise           calibrate only
//   --inspect               list every channel and every setting read, with the header line it came from
// When the file does not hold a setting, or holds it under a name this reader does not know, give it:
//   --mode tapping|contact|pft   --igain <n>   --pgain <n>   --rate <Hz>   --free-amplitude <nm>   --setpoint-ratio <0–1>
//   --force <nN>   --sensitivity <nm/V>   --spring-constant <N/m>
import { readFileSync, writeFileSync } from 'node:fs';
import { basename } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readMeasured, describeScan } from '../js/measured.js';
import { readHeader } from '../js/nanoscope.js';
import { calibrate, optimise } from '../js/calibrate.js';
import { newProfile, sanitizeProfile } from '../js/profile.js';

const args = process.argv.slice(2), opt = {}, files = [];
for (let i = 0; i < args.length; i++) {
  if (!args[i].startsWith('--')) { files.push(args[i]); continue; }
  const k = args[i].slice(2), v = args[i + 1];
  if (v === undefined || v.startsWith('--')) opt[k] = true; else { opt[k] = v; i++; }
}
if (opt.help || !files.length) { console.log(readFileSync(fileURLToPath(import.meta.url), 'utf8').split('\n').filter((l) => l.startsWith('//')).map((l) => l.slice(3)).join('\n')); process.exit(files.length ? 0 : 2); }
const num = (k) => (opt[k] === undefined ? undefined : +opt[k]), fx = (v, d = 3) => (Number.isFinite(v) ? +v.toPrecision(d) : v);

const scans = [];
for (const f of files) {
  try {
    const b = readFileSync(f), buf = b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength), s = readMeasured(buf, basename(f));
    if (['tapping', 'contact', 'pft'].includes(opt.mode)) { s.mode = opt.mode; s.modeFrom = 'given'; }
    for (const [o, k] of [['igain', 'igain'], ['pgain', 'pgain'], ['rate', 'rate'], ['free-amplitude', 'a0'], ['force', 'force'], ['sensitivity', 'sens'], ['spring-constant', 'k']]) if (num(o) !== undefined) s[k] = num(o);
    if (num('setpoint-ratio') && s.a0) s.ampSet = s.a0 * num('setpoint-ratio');
    if (opt.sensitivity || opt['spring-constant']) { const u = s.error.unit ?? ''; s.error.toNm = /^mV$/.test(u) && s.sens ? s.sens / 1000 : /^V$/.test(u) && s.sens ? s.sens : /^nN$/i.test(u) && s.k ? 1 / s.k : s.error.toNm; }
    scans.push(s);
    console.log(`\n${s.name}: ${s.source}${s.date ? `, ${s.date}` : ''}\n  ${describeScan(s)}`);
    console.log(`  height: ${s.height.name} (${[s.height.trace && 'trace', s.height.retrace && 'retrace'].filter(Boolean).join(' + ')})` + (s.error.name ? `; error: ${s.error.name} (${[s.error.trace && 'trace', s.error.retrace && 'retrace'].filter(Boolean).join(' + ')}, ${s.error.unit})` : '; no error channel'));
    let lo = Infinity, hi = -Infinity; for (const v of s.height.trace ?? s.height.retrace) { if (v < lo) lo = v; if (v > hi) hi = v; }
    console.log(`  height range as read: ${fx(hi - lo, 4)} nm   (compare with the instrument's own software: if it differs, the scaling was misread)`);
    if (opt.inspect) {
      console.log('  channels in the file: ' + s.channels.join('; '));
      for (const r of s.read) console.log(`  ${r.what}: ${fx(r.value, 5)} ${r.unit}   ← ${r.key}`);
      if (s.source === 'NanoScope') { const sec = readHeader(buf); console.log('  header lines that mention a gain or a setpoint:'); for (const x of sec) if (/scan list/i.test(x.name)) for (const [k, v] of x.list) if (/gain|setpoint|set ?amplitude|set ?deflection|mode/i.test(k)) console.log(`    [${x.name}] ${k}: ${v}`); }
    }
    for (const a of s.assumed) console.log(`  assumed: ${a}`);
  } catch (e) { console.log(`\n${basename(f)}: not read (${e.message})`); process.exitCode = 1; }
}
if (opt.inspect || !scans.length) process.exit();

let profile = newProfile('icon');
if (typeof opt.profile === 'string') profile = sanitizeProfile(JSON.parse(readFileSync(opt.profile, 'utf8')));
console.log(`\nFitting ${scans.length} scan${scans.length > 1 ? 's' : ''} against the twin (${profile.name})…`);
const t0 = Date.now(), cal = calibrate(scans, profile);
for (const f of cal.fits) {
  console.log(`\n${f.scan}`);
  for (const a of f.assumed) console.log(`  assumed: ${a}`);
  if (f.gap) console.log(`  trace − retrace on the fitted lines: measured ${fx(f.gap.measured)} nm; twin before ${fx(f.gap.before)} nm, after ${fx(f.gap.after)} nm`);
  if (f.explained) console.log(`  the twin reproduces ${Math.round(Math.max(0, f.explained.after) * 100)} % of the measured trace − retrace difference (${Math.round(Math.max(0, f.explained.before) * 100)} % before)`);
  if (f.gain) console.log(`  gain scale: ${fx(f.gain)}${f.bounded === 'below' ? ' or more' : ''}  (${f.method === 'loop' ? 'from the height and the error signal' : 'from trace − retrace'}; fits about as well from ${fx(f.range[0])} to ${f.bounded === 'below' ? 'any higher value' : fx(f.range[1])})`);
  if (f.loop) console.log(`  the loop's own estimate (dz/dt against the error): ${fx(f.loop.gain)}, correlation ${f.loop.r.toFixed(2)}${f.loop.weak ? ' (too weak to use)' : ''}`);
  console.log(`  height noise: ${fx(f.noise)} nm RMS per pixel${f.noiseIsUpperBound ? ' at most (one direction only: the surface\'s own roughness is in it)' : ''}`);
  for (const n of f.notes) console.log(`  note: ${n}`);
}
console.log(`\nCalibrated profile (${((Date.now() - t0) / 1000).toFixed(1)} s):`);
console.log(`  gain scale: ${cal.gain ? `${cal.profile.gain}${cal.range?.[1] === Infinity ? ' or more' : `  (range ${fx(cal.range[0])}–${fx(cal.range[1])})`}` : 'not fitted'}   (one unit of the instrument's gain is worth this many of the twin's)`);
console.log(`  height noise: ${cal.zNoise ? `${cal.profile.zNoise} nm RMS` : 'not fitted'}`);
for (const n of cal.notes) console.log(`  note: ${n}`);
if (typeof opt.out === 'string') { writeFileSync(opt.out, JSON.stringify(cal.profile, null, 1)); console.log(`  saved: ${opt.out}`); }

if (!opt['no-optimise']) {
  for (let i = 0; i < scans.length; i++) {
    const s = scans[i], f = cal.fits[i];
    if (!cal.gain) break;
    const o = optimise(s, cal.profile, { surf: f.surf, tolerance: num('tolerance') ?? null, maxRate: num('max-rate') ?? 20, maxGain: num('max-gain') ?? 5 });
    console.log(`\nFaster settings for ${s.name}  (height within ${fx(o.tolerance)} nm RMS of the surface${opt.tolerance ? '' : ': what the twin predicts for the scan as taken'})`);
    console.log(`  as taken: ${fx(o.baseline.rate)} Hz, gains ${fx(o.baseline.igain)} / ${fx(o.baseline.pgain)}: ${fx(o.baseline.error)} nm, ${Math.round(o.baseline.frame_s)} s per frame`);
    console.log('  rate (Hz)   integral   proportional   error (nm RMS)   frame (s)');
    for (const r of o.table) console.log(`  ${String(fx(r.rate)).padEnd(11)} ${String(fx(r.igain)).padEnd(10)} ${String(fx(r.pgain)).padEnd(14)} ${String(fx(r.error)).padEnd(16)} ${String(Math.round(r.frame_s)).padEnd(8)} ${r === o.best ? '← recommended' : !r.stable ? 'the loop oscillates' : r.lost ? 'the tip loses the surface' : r.ok ? '' : 'outside the tolerance'}`);
    console.log(o.best ? `  recommended: ${fx(o.best.rate)} Hz with gains ${fx(o.best.igain)} / ${fx(o.best.pgain)}: ${o.speedup >= 1.05 ? `${fx(o.speedup, 2)}× faster` : 'no faster than the scan as taken'}, ${Math.round(o.best.frame_s)} s per frame` : '  no setting keeps the height within that tolerance');
    if (cal.range?.[1] === Infinity) console.log('  (the gain scale is only a lower limit, so the instrument may track better than this)');
  }
  console.log('\nThese are predictions of the twin. Try the recommended settings on the instrument starting from the lower gain, and compare trace with retrace.');
}
