// Connections (afmview-connect/1), the exhibit's side: the twin's state in protocol units, the plan of what to send,
// and the instrument's state back into the twin. With Python and numpy present it also talks to the test AFM and to
// the Bruker path without hardware (tools/connect): node tests/connect.mjs
import { spawn } from 'node:child_process';
import { toConnect, toTwin, plan, unzip, traceGap, CONNECT_FORMAT } from '../js/connect.js';
import { readNpy } from '../js/npy.js';
import * as O from '../js/ops.js';
import { ok, fresh, done } from './_util.mjs';

// ---- the twin's state in protocol units
{
  const { S } = fresh();
  const c = toConnect(S);
  ok(c.mode === 'tapping' && c.engaged === true && c.scan_size_um === 30 && c.samples_per_line === 256, 'tapping: mode, engaged, scan size and lines');
  ok(Math.abs(c.amplitude_setpoint_nm - S.a0 * S.rsp) < 1e-9 && c.force_setpoint_nN === undefined, 'tapping sends an amplitude setpoint in nm, no force');
  ok(c.drive_frequency_kHz === undefined && c.free_amplitude_nm === undefined && c.spring_constant_N_m === undefined, 'the tune and the calibration are never sent');
  const k = fresh({ mode: 'contact' }).S, kc = toConnect(k);
  ok(kc.force_setpoint_nN === k.setF && kc.amplitude_setpoint_nm === undefined, 'contact sends a force setpoint in nN');
  ok(toConnect(fresh({ mode: 'mfm' }).S).lift_height_nm === 50 && c.lift_height_nm === undefined, 'the lift height only in lift modes');
  ok(toConnect(fresh({ mode: 'cafm' }).S).sample_bias_V !== undefined && c.sample_bias_V === undefined, 'the bias only in the modes that use it');
  ok(toConnect(fresh({ paused: true }).S).engaged === false, 'a withdrawn twin reports engaged: false');
}

// ---- what to send
const num = (o) => ({ kind: 'number', unit: '', writable: true, ...o });
const DESC = { controls: {
  mode: { kind: 'choice', unit: '', writable: true, choices: ['contact', 'tapping'], withdrawn_only: true }, engaged: { kind: 'bool', unit: '', writable: true },
  scan_size_um: num({ min: 0.1, max: 90, unit: 'µm' }), offset_x_um: num({ min: -45, max: 45, max_step: 20, unit: 'µm' }), integral_gain: num({ min: 0.05, max: 20 }),
  force_setpoint_nN: num({ min: 0.05, max: 500, unit: 'nN' }), stage_x_um: num({ withdrawn_only: true }), spring_constant_N_m: { kind: 'number', unit: 'N/m', writable: false },
} };
{
  const inst = { mode: 'tapping', engaged: false, scan_size_um: 30, offset_x_um: 0, integral_gain: 2, stage_x_um: 0, spring_constant_N_m: 40 };
  let p = plan(DESC, inst, { mode: 'tapping', engaged: false, scan_size_um: 30, offset_x_um: 0, integral_gain: 2 });
  ok(!Object.keys(p.send).length && !p.skip.length, 'nothing to send when the instrument matches');
  p = plan(DESC, inst, { mode: 'tapping', engaged: true, scan_size_um: 10, offset_x_um: 5, integral_gain: 3, spring_constant_N_m: 2 });
  ok(p.send.scan_size_um === 10 && p.send.integral_gain === 3 && p.send.engaged === true && !('spring_constant_N_m' in p.send), 'what differs and is writable is sent; read-only never');
  p = plan(DESC, inst, { scan_size_um: 200, offset_x_um: 30, mode: 'mfm', integral_gain: 2 });
  ok(!Object.keys(p.send).length && p.skip.length === 3, 'out of range, too large a step and an unavailable mode are skipped, with the reason');
  p = plan(DESC, inst, { force_setpoint_nN: 5 });
  ok(!Object.keys(p.send).length && !p.skip.length, 'a setting the instrument does not have in its present mode is left alone');
  p = plan(DESC, { ...inst, engaged: true }, { mode: 'contact', engaged: true, stage_x_um: 100, scan_size_um: 10 });
  ok(p.send.scan_size_um === 10 && !('mode' in p.send) && !('stage_x_um' in p.send) && p.skip.length === 2, 'the mode and the stage are not sent while the tip is engaged');
  p = plan(DESC, { ...inst, engaged: true }, { mode: 'contact', engaged: false, stage_x_um: 100 });
  ok(p.send.mode === 'contact' && p.send.stage_x_um === 100 && p.send.engaged === false, 'they are sent when the same request withdraws');
}

// ---- the instrument's state into the twin
{
  const { S, sim } = fresh();
  const st = { mode: 'contact', engaged: false, scan_size_um: 12, scan_rate_Hz: 0.5, samples_per_line: 512, offset_x_um: 3, offset_y_um: -2, integral_gain: 4, proportional_gain: 8,
    force_setpoint_nN: 1.5, spring_constant_N_m: 0.4, z_position_nm: -800, laser_sum_V: 6 };
  for (const op of toTwin(st, S)) O.runOpState(S, sim, op);
  ok(S.mode === 'contact' && S.fov === 12 && S.rate === 0.5 && S.px === 512 && S.igain === 4 && S.pgain === 8 && S.setF === 1.5, 'the twin takes the mode, the scan, the gains and the setpoint');
  ok(S.cx === 3 && S.cy === -2 && S.paused === true, 'and the offsets and the withdrawn tip');
  ok(S.calK === null, 'the instrument\'s calibration is not copied onto the twin\'s own probe');
  const t = fresh(), tap = { mode: 'tapping', free_amplitude_nm: 80, amplitude_setpoint_nm: 60, engaged: true };
  for (const op of toTwin(tap, t.S)) O.runOpState(t.S, t.sim, op);
  ok(t.S.a0 === 80 && Math.abs(t.S.rsp - 0.75) < 1e-9 && t.S.paused === false, 'tapping: the free amplitude, and the setpoint as a ratio of it');
  const u = fresh();
  for (const op of toTwin({ mode: 'nanoindentation', scan_size_um: 1e9, integral_gain: 'high' }, u.S)) O.runOpState(u.S, u.sim, op);
  ok(u.S.mode === 'tapping' && u.S.fov <= 90 && u.S.igain === 2, 'an unknown mode, an absurd size and a non-number do no harm');
}

ok(Math.abs(traceGap(new Float32Array([1, 2, 3, 4]), new Float32Array([1, 2, 5, 6]), 2) - Math.SQRT2) < 1e-6 && traceGap(new Float32Array([1, 2, 3, 4]), new Float32Array([1, 2, 5, 6]), 2, [1, 0]) === 0, 'trace − retrace RMS, over the lines scanned');

// ---- against the connectors (skipped without Python + numpy)
function serve(args) {
  return new Promise((resolve) => {
    const p = spawn('python3', ['-m', 'afmview_connect.cli', 'serve', '--port', '0', '--token', 'secret', '--log', '', ...args], { cwd: new URL('../tools/connect/', import.meta.url), stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, PYTHONUNBUFFERED: '1' } });
    let out = '';
    p.stdout.on('data', (d) => { out += d; const m = /http:\/\/127\.0\.0\.1:(\d+)/.exec(out); if (m) resolve({ p, url: `http://127.0.0.1:${m[1]}` }); });
    p.on('exit', () => resolve(null)); p.on('error', () => resolve(null));
  });
}
const call = async (url, path, body) => { const r = await fetch(url + path, body === undefined ? {} : { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }); const j = r.headers.get('content-type')?.includes('json') ? await r.json() : await r.arrayBuffer(); if (!r.ok) throw new Error(j.error); return j; };
async function frame(url, mode) {
  const { id } = await call(url, '/jobs', { format: CONNECT_FORMAT, kind: 'acquire', what: 'frame', mode, token: 'secret' });
  for (;;) { const s = await call(url, `/jobs/${id}`); if (s.status === 'error') throw new Error(s.error); if (s.status === 'done') break; await new Promise((r) => setTimeout(r, 100)); }
  return unzip(await call(url, `/jobs/${id}/result`));
}

const mock = await serve(['--adapter', 'mock']);
if (!mock) console.log('skip the connector checks: python3 with numpy is not available');
else {
  try {
    const { url } = mock, d = await call(url, '/describe'), { S, sim } = fresh({ fov: 20, igain: 3, px: 128, rate: 5 });
    ok(d.format === CONNECT_FORMAT && d.kind === 'instrument' && d.controls.stage_x_um.withdrawn_only, 'the test AFM describes itself');
    let { state } = await call(url, '/state');
    const p = plan(d, state, toConnect(S));
    ok(p.send.scan_size_um === 20 && p.send.engaged === true && !p.skip.length, `the plan for the test AFM: ${Object.keys(p.send).join(', ')}`);
    let refused = ''; try { await call(url, '/state', { set: p.send }); } catch (e) { refused = e.message; }
    ok(/token/.test(refused), 'sending without the token is refused');
    ({ state } = await call(url, '/state', { token: 'secret', set: p.send }));
    ok(!Object.keys(plan(d, state, toConnect(S)).send).length, 'after sending, the instrument matches the twin');
    const files = await frame(url, 'tapping'), h = readNpy(files['height_sensor_trace.npy']), meta = JSON.parse(new TextDecoder().decode(files['metadata.json']));
    ok(h.shape[0] === 128 && h.shape[1] === 128 && meta.format === 'afm-view-data/1' && meta.calibration.fov_um === 20, 'its frame reads as AFM-view data');
    O.settle(S, sim);
    const gi = traceGap(h.data, readNpy(files['height_sensor_retrace.npy']).data, 128), gt = traceGap(sim.ch.height[0], sim.ch.height[1], sim.aux.n);
    ok(gi > 0 && gt > 0 && gi < 60 && gt < 60, `on the same grating and settings both loops follow the surface: instrument ${gi.toFixed(1)} nm, twin ${gt.toFixed(1)} nm RMS trace − retrace`);
    const stopped = await call(url, '/stop', {});
    ok(stopped.state.engaged === false, 'stop withdraws, with no token');
    for (const op of toTwin(stopped.state, S)) O.runOpState(S, sim, op);
    ok(S.paused === true, 'and the twin follows it off the surface');
  } finally { mock.p.kill(); }

  const bru = await serve(['--adapter', 'bruker', '--binding', 'fake']);
  try {
    const { url } = bru, d = await call(url, '/describe'), { state } = await call(url, '/state'), { S, sim } = fresh({ mode: 'contact' });
    ok(d.vendor === 'Bruker' && !Object.values(d.controls).some((c) => c.writable) && !d.acquisitions.length, 'the Bruker connector starts read-only');
    ok(!Object.keys(plan(d, state, toConnect(S)).send).length, 'so the plan sends it nothing');
    for (const op of toTwin(state, S)) O.runOpState(S, sim, op);
    ok(S.mode === 'tapping' && S.fov === 30 && Math.abs(S.a0 - 50) < 0.1 && Math.abs(S.rsp - 0.7) < 0.01, 'the twin mirrors it: NanoScope\'s millivolts arrive as nm and a setpoint ratio');
  } finally { bru.p.kill(); }
}
done('connect');
