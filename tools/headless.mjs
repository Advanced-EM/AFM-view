// Run the simulator without a browser: scan a frame, measure it, and save what the instrument records as a NumPy .npz.
//   node tools/headless.mjs --mode tapping --analyze calibrate_scanner
//   node tools/headless.mjs --mode pft --spec blend --set scan_size_um=5 --set integral_gain=3 --out pft.npz
//   node tools/headless.mjs --session my-session.json --out run.npz
//   node tools/headless.mjs --serve
// Options: --mode, --spec (or --specimen), --probe; --set k=v (repeatable) with any setting of the Python package
// (scan_size_um, scan_rate_Hz, lines, integral_gain, amplitude_setpoint, setpoint_nN, lift_nm, bias_V, realistic, ...;
// they can also be given directly, --scan_size_um 5) or a state key of the command grammar (fov, igain, rsp, ...);
// --session <file saved from the exhibit>; --frames <n>; --analyze [name] (no name: the analysis the mode suggests);
// --out <file.npz>: load it with numpy.load(), metadata.json inside holds calibrations, probe, feedback and state.
// --serve keeps one simulator in this process, driven by JSON lines on stdin (the headless backend of tools/afmview-py):
//   request  {"id": 1, "call": "set", "args": {"mode": "pft"}}
//   reply    {"id": 1, "result": ...}  or  {"id": 1, "error": "..."}     (bytes travel as {"$bytes": "<base64>"})
import { readFileSync, writeFileSync } from 'node:fs';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { Sim } from '../js/sim.js';
import { defaultState, SESSION_KEYS } from '../js/state.js';
import { sanitizeProfile } from '../js/profile.js';
import * as O from '../js/ops.js';
import { ScriptCore, b64 } from '../js/scripting.js';
import { describe } from '../js/voice.js';

const args = process.argv.slice(2), opt = {}, pairs = [];
for (let i = 0; i < args.length; i++) {
  if (!args[i].startsWith('--')) continue;
  const k = args[i].slice(2).replace(/-/g, '_'), v = args[i + 1], bare = v === undefined || (v.startsWith('--') && !/^--?\d/.test(v));
  if (k === 'set') { if (!bare) { pairs.push(v); i++; } } else if (bare) opt[k] = true; else { opt[k] = v; i++; }
}
// "5" → 5, "true" → true, "none" → null, "1,2" → [1, 2]; anything else stays text
const value = (v) => (v === true || v === 'true' ? true : v === 'false' ? false : /^(none|null)$/i.test(v) ? null : v !== '' && Number.isFinite(+v) ? +v : /^[-+.\d]+(,[-+.\d]+)+$/.test(v) ? v.split(',').map(Number) : v);

const S = defaultState(), sim = new Sim(S);
if (typeof opt.session === 'string') {
  const ses = JSON.parse(readFileSync(opt.session, 'utf8'));
  for (const k of SESSION_KEYS) if (k in (ses.state ?? {})) S[k] = k === 'profile' ? sanitizeProfile(ses.state.profile) : ses.state[k];
  sim.invalidate('all');
}
const run = (op) => { O.runOpState(S, sim, op); return op.op === 'analyze' ? (op.result ?? { error: op.error }) : describe(op); };
const core = new ScriptCore({
  name: 'headless', S, sim, run, busy: () => null,
  scenarioApi: { S, sim, setSpec: (v) => O.specState(S, sim, v), setMode: (m) => { if (m !== S.mode) O.modeState(S, sim, m); } },
});

const { session, frames, out, analyze, analysis, serve, help, spec, ...direct } = opt;
if (help) { console.log(readFileSync(fileURLToPath(import.meta.url), 'utf8').split('\n').filter((l) => l.startsWith('//')).map((l) => l.slice(3)).join('\n')); process.exit(0); }
const known = core.info().settings, set = {}, raw = [];
let done = [];
try {
  if (spec !== undefined) direct.specimen = spec;
  for (const p of pairs) { const i = p.indexOf('='); if (i < 1) throw new Error(`--set takes name=value, not "${p}"`); direct[p.slice(0, i).trim().replace(/-/g, '_')] = p.slice(i + 1).trim(); }
  for (const [k, v] of Object.entries(direct)) {
    if (k in known) set[k] = value(v);
    else if (k in S && typeof S[k] !== 'object') raw.push({ op: 'set', k, v: value(v) });
    else throw new Error(`unknown setting ${k}. Settings: ${Object.keys(known).join(', ')}`);
  }
  done = [...(Object.keys(set).length ? core.set(set) : []), ...raw.map((op) => core.run(op))];
} catch (e) { console.error(e.message); process.exit(2); }

if (serve) {
  const enc = (v) => (v instanceof Uint8Array ? { $bytes: b64(v) } : Array.isArray(v) ? v.map(enc) : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, enc(x)])) : v);
  const send = (o) => process.stdout.write(JSON.stringify(o) + '\n');
  send({ id: 0, result: { ready: true, root: fileURLToPath(new URL('../', import.meta.url)) } });
  for await (const line of createInterface({ input: process.stdin })) {
    if (!line.trim()) continue;
    let m; try { m = JSON.parse(line); } catch { send({ id: null, error: 'not JSON' }); continue; }
    try { send({ id: m.id, result: enc(core.call(m.call, m.args)) }); }
    catch (e) { send({ id: m.id, error: e.message ?? String(e) }); }
  }
  process.exit(0);
}

if (done.length) console.log(done.join(' · '));
const a = core.acquire(frames === undefined ? {} : { frames: +frames });
const st = core.state();
console.log(`${st.mode_name} on ${st.specimen_name}; probe: ${st.probe.name} (assumed ${st.probe.assumed.k_N_m} N/m, ${st.probe.assumed.deflection_sensitivity_nm_V} nm/V, tip radius ${st.probe.assumed.tip_radius_nm} nm)`);
if (S.mode !== 'setup') console.log(`scan ${S.fov} µm, ${S.px} lines at ${S.rate} Hz; ${st.feedback.kind} feedback, integral gain ${S.igain}, proportional gain ${S.pgain}; ${st.scan.frames_completed} frame(s)`);
if (a.warning) console.log(`warning: ${a.warning}`);
if (typeof out === 'string') { writeFileSync(out, a.npz); console.log(`${out}: ${Object.entries(a.arrays).map(([k, v]) => `${k} ${v.shape.join('×')}`).join(', ')}`); }
else console.log(`recorded (not saved: give --out file.npz): ${Object.keys(a.arrays).join(', ')}`);
const which = analyze ?? analysis;
if (which) {
  try {
    const r = core.analyze(which === true || which === 'auto' ? {} : { name: which });
    console.log(`${r.title} (${r.analysis})`);
    for (const x of r.rows) console.log(`  ${x.label}: ${x.text}${x.truthText ? `   (true ${x.truthText}${x.error ? `, ${x.error}` : ''})` : ''}`);
    if (r.note) console.log(`  ${r.note}`);
  } catch (e) { console.log(`analysis: ${e.message}`); process.exitCode = 1; }
}
