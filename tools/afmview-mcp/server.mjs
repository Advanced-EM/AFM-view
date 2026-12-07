#!/usr/bin/env node
// afmview-mcp: an MCP server that lets an AI agent (an emskills agent, Claude, …) use the AFM-view digital twin.
//
//   Live:      the exhibit (browser) connects to ws://127.0.0.1:8794 after the visitor clicks "Connect agent".
//              The agent can then read the state, change settings, acquire images, speak through the exhibit,
//              and receive the visitor's spoken questions (commands the exhibit itself doesn't understand).
//   Headless:  `simulate` runs the same simulator in Node, no browser needed, and writes NumPy .npz data;
//              `twin` drives one persistent headless AFM with the scripting calls (challenges, profile, analyses,
//              force curves, the thermal tune).
//
// Run it from an MCP client (stdio), e.g. in Claude Code: claude mcp add afmview -- node /path/to/AFM-view/tools/afmview-mcp/server.mjs
// Environment: AFMVIEW_PORT (8794; the exhibit also tries 8795), AFMVIEW_ORIGINS (comma-separated; default the
//              exhibit's site and localhost), AFMVIEW_OUT (folder for acquisitions and simulations; default ./afmview-out).
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { WebSocketServer } from 'ws';
import { z } from 'zod';
import { Sim } from '../../js/sim.js';
import { defaultState } from '../../js/state.js';
import * as P from '../../js/physics.js';
import * as O from '../../js/ops.js';
import { ANALYSES } from '../../js/analyze.js';
import { ScriptCore, settingsToOps, CALLS } from '../../js/scripting.js';
import { describe } from '../../js/voice.js';

const PORT = +(process.env.AFMVIEW_PORT ?? 8794);
const ORIGINS = (process.env.AFMVIEW_ORIGINS ?? 'https://advanced-em.github.io').split(',').map((s) => s.trim()).filter(Boolean);
const OUT = resolve(process.env.AFMVIEW_OUT ?? 'afmview-out');
const log = (...a) => console.error('[afmview-mcp]', ...a); // stdout belongs to the MCP protocol

// ------------------------------------------------------------------ bridge to the exhibit
let page = null, nextId = 1;
const pending = new Map(), utterances = [], waiters = [];
const allowed = (origin) => !origin || ORIGINS.includes(origin) || /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin);

const wss = new WebSocketServer({ host: '127.0.0.1', port: PORT, verifyClient: ({ origin }) => allowed(origin) });
wss.on('listening', () => log(`waiting for the exhibit on ws://127.0.0.1:${PORT}`));
wss.on('error', (e) => log('websocket error:', e.message));
wss.on('connection', (ws) => {
  if (page) page.close(4000, 'replaced by a newer exhibit tab');
  page = ws; log('exhibit connected');
  ws.on('message', (buf) => {
    let m; try { m = JSON.parse(buf); } catch { return; }
    if (m.id && pending.has(m.id)) { const p = pending.get(m.id); pending.delete(m.id); clearTimeout(p.t); m.error ? p.reject(new Error(m.error)) : p.resolve(m.result); }
    else if (m.event === 'utterance' && typeof m.text === 'string') {
      const u = { text: m.text.slice(0, 500), at: new Date().toISOString() };
      const w = waiters.shift(); if (w) w(u); else { utterances.push(u); if (utterances.length > 20) utterances.shift(); }
    }
  });
  ws.on('close', () => { if (page === ws) { page = null; log('exhibit disconnected'); } });
});

function call(method, params = {}, timeoutMs = 30000) {
  if (!page || page.readyState !== 1) return Promise.reject(new Error('No exhibit is connected. Open the exhibit and click "Connect agent" (Controls → Voice and agent).'));
  const id = nextId++;
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => { pending.delete(id); reject(new Error(`the exhibit did not answer ${method} in time`)); }, timeoutMs);
    pending.set(id, { resolve, reject, t });
    page.send(JSON.stringify({ id, method, params }));
  });
}

const text = (s) => ({ content: [{ type: 'text', text: typeof s === 'string' ? s : JSON.stringify(s, null, 2) }] });
const fail = (e) => ({ isError: true, content: [{ type: 'text', text: e.message ?? String(e) }] });
const safe = (fn) => async (args) => { try { return await fn(args); } catch (e) { return fail(e); } };

// ------------------------------------------------------------------ settings (the same names as the Python package)
const L = O.LIMITS, num = (k) => z.number().min(L[k][0]).max(L[k][1]).optional();
const settings = {
  mode: z.enum(O.MODES).optional().describe('setup (align the laser, tune the cantilever), contact, tapping, pft (PeakForce tapping: modulus, adhesion, deformation), lfm (friction), harmonix, fv (force volume), tr (torsional resonance), cafm (TUNA, C-AFM), scm, ssrm, pfm, mfm, efm, kpfm (surface potential), litho (lithography)'),
  specimen: z.enum(Object.keys(P.SPECIMENS)).optional().describe('grating (10 µm pitch, 180 nm pits: the scanner standard), blend (PS–LDPE polymer blend), hopg (graphite steps and atoms), nano (20 nm gold particles), disk (magnetic bits), kpfm (aluminium and gold stripes), device (dopant staircase), ferro (PZT film), oxide (thin gate oxide)'),
  probe: z.enum(Object.keys(P.PROBES)).optional().describe('contact (soft nitride), scanasyst (0.4 N/m, 2 nm tip), tap150 (5 N/m), tap300 (40 N/m), hmx (torsional harmonic), ptir (conductive), mag (magnetic), diamond (doped diamond, 80 N/m); a mode mounts a suitable one by itself'),
  new_probe: z.boolean().optional().describe('another probe of the same type out of the box: the calibrations and the tune start over'),
  scan_size_um: z.number().positive().max(100).optional().describe('scan size (field of view)'),
  scan_rate_Hz: num('rate').describe('lines per second'),
  lines: z.number().optional().describe('128, 256 or 512 lines, and samples per line'),
  stage_um: z.array(z.number()).length(2).optional().describe('[x, y] centre of the scan on the specimen'),
  integral_gain: num('igain'), proportional_gain: num('pgain'),
  amplitude_setpoint: num('rsp').describe('fraction of the free amplitude (tapping, lift modes, torsional resonance)'),
  drive_amplitude_nm: num('a0').describe('free amplitude'),
  setpoint_nN: num('setF').describe('force setpoint (contact modes: deflection; PeakForce: the peak force)'),
  drive_kHz: z.number().positive().nullable().optional().describe('drive frequency; null returns to the automatic tune'),
  peak_force_amplitude_nm: num('pfAmp'), peak_force_frequency_kHz: z.number().optional().describe('0.5, 1 or 2'),
  spring_constant_N_m: z.number().positive().nullable().optional().describe('the calibration in use; null is the value on the box'),
  deflection_sensitivity_nm_V: z.number().positive().nullable().optional().describe('the calibration in use; null is nominal'),
  tip_radius_nm: z.number().positive().nullable().optional().describe('assumed by the modulus fit; null is nominal'),
  lift_nm: num('lift').describe('lift height (MFM, EFM, KPFM)'),
  bias_V: num('bias').describe('sample bias'), ac_bias_V: num('vac'),
  amplifier_pA_V: z.number().optional().describe('current amplifier gain: 1, 10, 1000 or 100000'),
  ssrm_force_uN: num('ssrmF'),
  kpfm_mode: z.enum(['am', 'fm']).optional(), cafm_feedback: z.enum(['contact', 'tr']).optional(), dark_lift: z.boolean().optional(), laser_on: z.boolean().optional(),
  ramp_nm: num('ramp').describe('force curve ramp'), trigger_nN: num('trig').describe('force curve trigger force'), fv_points: z.number().optional().describe('force volume grid: 16, 32 or 64'),
  litho_kind: z.enum(['scratch', 'oxidize', 'pole', 'push']).optional(), litho_force_uN: num('lithoF'), litho_bias_V: num('lithoV'),
  laser_x: num('laserX').describe('laser spot along the lever'), laser_y: num('laserY'), detector_vertical: num('pdV'), detector_horizontal: num('pdH'),
  channel: z.string().optional().describe('the channel on screen: height, error, phase, modulus, adhesion, friction, current, potential, ... (exhibit_status lists the mode\'s channels)'),
  direction: z.enum(['trace', 'retrace']).optional(), flatten: z.enum(['raw', 'plane', 'line']).optional(),
  cursor: z.array(z.number().min(0).max(1)).length(2).optional().describe('[u, v] fractions of the image: where force curves, I–V curves and PFM loops are taken'),
  realistic: z.boolean().optional().describe('noise and drift as on the instrument instead of the clean educational view'),
  scanning: z.boolean().optional().describe('true: engaged and scanning; false: withdrawn'),
};
const analysisNames = Object.entries(ANALYSES).map(([k, v]) => `${k} (${v.name})`).join(', ');

// ------------------------------------------------------------------ headless: one persistent twin, and one-shot simulations
function headlessCore() {
  const S = defaultState(), sim = new Sim(S);
  const run = (op) => { O.runOpState(S, sim, op); return op.op === 'analyze' ? (op.result ?? { error: op.error }) : describe(op); };
  return new ScriptCore({ name: 'headless', S, sim, run, busy: () => null, scenarioApi: { S, sim, setSpec: (v) => O.specState(S, sim, v), setMode: (m) => { if (m !== S.mode) O.modeState(S, sim, m); } } });
}
const twin = headlessCore();
const save = (name, npz) => { mkdirSync(OUT, { recursive: true }); const file = join(OUT, name); writeFileSync(file, npz); return file; };

function simulate(a) {
  const core = headlessCore(), { out, frames, analysis, ...set } = a;
  core.set(set);
  const r = core.acquire({ frames });
  let file;
  if (out) { file = resolve(out); writeFileSync(file, r.npz); } else file = save(`sim-${core.S.mode}-${core.S.spec}-${Date.now()}.npz`, r.npz);
  let an;
  if (analysis) { try { an = core.analyze(analysis === 'auto' ? {} : { name: analysis }); } catch (e) { an = { error: e.message }; } }
  return { file, ...core.state(), arrays: r.arrays, calibration: r.meta.calibration, analysis: an };
}

// ------------------------------------------------------------------ MCP tools
const server = new McpServer({ name: 'afmview', version: '0.1.0' }, {
  instructions: 'AFM-view is a physics-based atomic force microscope simulator (a digital twin of a large-sample tip-scanning AFM): contact, tapping and PeakForce imaging with a real feedback loop, force curves and force volume, friction, electrical modes (TUNA, SCM, SSRM, PFM), lift modes (MFM, EFM, surface potential) and lithography. Forces and moduli are reported through the probe calibration in use, which starts at the values on the box. Use simulate for one-off headless data and twin for a persistent headless instrument (challenges, instrument profile, probe calibration). The exhibit_* tools act on a live exhibit a visitor has open; a person may be watching and listening, so keep exhibit_say short and plain. Never change settings during a training task the visitor is doing (the exhibit refuses).',
});

server.registerTool('simulate', {
  title: 'Simulate an AFM-view acquisition (headless)',
  description: 'Run the AFM-view simulator without a browser: scan a complete frame and save every channel the mode records, trace and retrace, as a NumPy .npz (height sensor, error, phase, modulus, adhesion, friction, current, potential, ... in physical units) with metadata.json (calibrations, probe, feedback, state). Returns the file path, array shapes and units, the state (probe, feedback, the warning an operator would see) and optionally an analysis; feed the file to analysis skills.',
  inputSchema: { ...settings, frames: z.number().int().min(1).max(8).optional().describe('complete frames to scan first (1)'), out: z.string().optional().describe('output .npz path'),
    analysis: z.enum(['auto', ...Object.keys(ANALYSES)]).optional().describe(`also measure the result: ${analysisNames}; auto picks by mode`) },
  annotations: { readOnlyHint: false, openWorldHint: false },
}, safe(async (a) => text(simulate(a))));

server.registerTool('twin', {
  title: 'Drive the headless digital twin',
  description: 'One persistent headless AFM, with the same calls as the Python package (afmview): info, state, get {keys}, set {settings}, command {text}, action {name: autotune | autoalign | restart | erase | engage | withdraw}, profile {preset | fields}, analyze {name, apply}, step {n}, settle {frames}, force_curve {u, v, points, ramp_nm, trigger_nN}, tune, thermal {points, averages}, iv {u, v}, pfm_loop {u, v}, write {points, kind}, truth, challenge {id, seed} (align, feedback, calibrate, modulus), score, reveal, end_challenge. acquire returns array shapes and metadata and saves the .npz to disk.',
  inputSchema: { call: z.enum(CALLS), args: z.record(z.string(), z.any()).optional() },
}, safe(async ({ call: c, args = {} }) => {
  const r = twin.call(c, args);
  if (c !== 'acquire') return text(r);
  return text({ file: save(`twin-${twin.S.mode}-${twin.S.spec}-${Date.now()}.npz`, r.npz), arrays: r.arrays, main: r.main, calibration: r.meta.calibration, probe: r.meta.probe, feedback: r.meta.feedback, warning: r.warning });
}));

server.registerTool('exhibit_status', {
  title: 'Exhibit status',
  description: 'Is a live exhibit connected, and what is it showing: mode, specimen, probe and its calibration, feedback (gains, setpoint, drive), scan, laser and photodetector, channels, how the loop is tracking and the warning on screen, and whether a training task is running.',
  inputSchema: {}, annotations: { readOnlyHint: true },
}, safe(async () => text(page ? { connected: true, ...(await call('state')) } : { connected: false, how: 'Open the exhibit (https://advanced-em.github.io/AFM-view/) and click "Connect agent" in Controls → Voice and agent.' })));

server.registerTool('exhibit_set', {
  title: 'Change exhibit settings',
  description: 'Change the live microscope: mode, specimen, probe, scan size, rate and lines, gains, setpoint, drive, lift height, bias, calibrations, laser and photodetector, channel, realistic view. Settings apply in a sensible order (specimen, mode, probe, the rest). Returns what changed and the new state.',
  inputSchema: settings,
}, safe(async (a) => {
  // another probe of the same type: the exhibit says which type is on the holder
  const ops = settingsToOps(a, a.new_probe && !a.probe ? { probe: (await call('state')).probe?.type } : undefined);
  if (!ops.length) throw new Error('nothing to change');
  return text(await call('run', { ops }));
}));

server.registerTool('exhibit_action', {
  title: 'Exhibit action',
  description: 'Press a control on the live microscope: autotune (find the resonance and set the drive), autoalign (laser on the lever, spot centred on the photodetector), engage, withdraw, restart (start the frame over), new_probe (mount another probe of the same type), erase (remove what lithography wrote), narrate (the exhibit explains the current mode aloud).',
  inputSchema: { action: z.enum(['autotune', 'autoalign', 'engage', 'withdraw', 'restart', 'new_probe', 'erase', 'narrate']) },
}, safe(async ({ action }) => {
  const op = action === 'new_probe' ? { op: 'probe', v: (await call('state')).probe?.type, fresh: true }
    : { autotune: { op: 'action', v: 'autotune' }, autoalign: { op: 'action', v: 'autoalign' }, engage: { op: 'engage', v: true }, withdraw: { op: 'engage', v: false }, restart: { op: 'action', v: 'restart' }, erase: { op: 'action', v: 'erase' }, narrate: { op: 'narrate' } }[action];
  return text(await call('run', { ops: [op] }));
}));

server.registerTool('exhibit_command', {
  title: 'Run a spoken-style command',
  description: 'Run a plain-language command with the exhibit\'s grammar, exactly as if the visitor had typed or said it: "switch to tapping", "peak force tapping on the polymer blend", "scan size 5 microns", "integral gain 3", "setpoint 70 percent", "auto tune", "measure the step height", "acquire". Returns what was done, or that the command was not understood.',
  inputSchema: { text: z.string().min(1).max(300) },
}, safe(async ({ text: t }) => text(await call('command', { text: t }))));

server.registerTool('exhibit_acquire', {
  title: 'Acquire from the exhibit',
  description: 'Record what the live instrument shows, like the Acquire button. Returns the image(s) on screen and the settings; with save=true also writes the data (.npz: every channel, trace and retrace) and images (.png) to disk and returns their paths, ready for analysis skills.',
  inputSchema: { save: z.boolean().optional() },
}, safe(async ({ save: keep }) => {
  const r = await call('acquire', { data: !!keep }, 60000);
  const content = [{ type: 'text', text: JSON.stringify({ id: r.id, mode: r.mode, specimen: r.spec, settings: r.summary }, null, 2) }];
  for (const png of [r.png, r.png2].filter(Boolean)) content.push({ type: 'image', data: png.split(',')[1], mimeType: 'image/png' });
  if (keep) {
    mkdirSync(OUT, { recursive: true });
    const base = join(OUT, `exhibit-${r.mode}-${r.id}-${Date.now()}`), files = {};
    if (r.npz) { writeFileSync(`${base}.npz`, Buffer.from(r.npz, 'base64')); files.npz = `${base}.npz`; }
    if (r.png) { writeFileSync(`${base}.png`, Buffer.from(r.png.split(',')[1], 'base64')); files.png = `${base}.png`; }
    content.push({ type: 'text', text: JSON.stringify({ saved: files }) });
  }
  return { content };
}));

server.registerTool('exhibit_analyze', {
  title: 'Analyze what the exhibit shows',
  description: `Measure the live data once a frame is complete and compare with the truth: ${analysisNames}. calibrate_probe needs the setup mode (thermal tune), calibrate_sensitivity the force volume mode on a hard specimen. Omit name to pick by mode. Each row carries the measured value and what the simulator knows to be true.`,
  inputSchema: { name: z.enum(Object.keys(ANALYSES)).optional() }, annotations: { readOnlyHint: true },
}, safe(async ({ name }) => text(await call('analyze', { name }, 120000))));

server.registerTool('exhibit_say', {
  title: 'Speak through the exhibit',
  description: 'Show a caption and say it aloud in the exhibit (the browser\'s speech voice). Use it to answer the visitor\'s spoken questions. Keep it to two or three short sentences.',
  inputSchema: { text: z.string().min(1).max(600) },
}, safe(async ({ text: t }) => text(await call('say', { text: t }))));

server.registerTool('exhibit_wait_for_voice', {
  title: 'Wait for the visitor to speak',
  description: 'Wait for the next thing the visitor says or types that is not a built-in command (usually a question), up to timeout_s seconds. Answer it with exhibit_say, and act with exhibit_set / exhibit_action if they asked for something.',
  inputSchema: { timeout_s: z.number().min(1).max(600).optional() }, annotations: { readOnlyHint: true },
}, safe(async ({ timeout_s = 60 }) => {
  if (utterances.length) return text(utterances.shift());
  if (!page) throw new Error('No exhibit is connected.');
  const u = await new Promise((res) => { const t = setTimeout(() => { const i = waiters.indexOf(w); if (i >= 0) waiters.splice(i, 1); res(null); }, timeout_s * 1000); const w = (v) => { clearTimeout(t); res(v); }; waiters.push(w); });
  return text(u ?? { text: null, note: `nothing said in ${timeout_s} s` });
}));

await server.connect(new StdioServerTransport());
log('ready (stdio)');
