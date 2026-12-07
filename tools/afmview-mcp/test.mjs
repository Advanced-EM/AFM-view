// Test the MCP server as an agent would: list tools, simulate headless, drive the twin; with --live, also an open exhibit.
//   node test.mjs            headless only
//   node test.mjs --live     then open the exhibit and click "Connect agent" within 90 s
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { mkdtempSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const out = mkdtempSync(join(tmpdir(), 'afmview-'));
const client = new Client({ name: 'afmview-test', version: '0.0.0' });
await client.connect(new StdioClientTransport({ command: 'node', args: [fileURLToPath(new URL('./server.mjs', import.meta.url))], env: { ...process.env, AFMVIEW_OUT: out, AFMVIEW_PORT: process.env.AFMVIEW_PORT ?? '8794' }, stderr: 'inherit' }));
const ok = (c, m) => { console.log(c ? 'ok  ' : 'FAIL', m); if (!c) process.exitCode = 1; };
const body = (r) => r.content.filter((c) => c.type === 'text').map((c) => c.text).join('\n');
const twin = async (call, args) => { const r = await client.callTool({ name: 'twin', arguments: { call, args } }); return r.isError ? { error: body(r) } : JSON.parse(body(r)); };

const { tools } = await client.listTools();
ok(tools.length === 10, `10 tools: ${tools.map((t) => t.name).join(', ')}`);

let r = await client.callTool({ name: 'simulate', arguments: { mode: 'tapping', specimen: 'grating', scan_size_um: 40, lines: 128, integral_gain: 4, analysis: 'calibrate_scanner' } });
const sim = JSON.parse(body(r));
ok(!r.isError && existsSync(sim.file) && sim.arrays.height_sensor_trace, `simulate wrote ${sim.file.split('/').pop()} (${Object.keys(sim.arrays).join(', ')})`);
ok(Math.abs(sim.analysis?.values?.step_nm - 180) < 5, `simulate analysis: ${sim.analysis?.rows?.map((x) => `${x.label} ${x.text}`).join('; ')}`);
r = await client.callTool({ name: 'simulate', arguments: { mode: 'pft', specimen: 'blend', lines: 128 } });
ok(!r.isError && JSON.parse(body(r)).arrays.modulus_trace, 'simulate PeakForce records the modulus');
r = await client.callTool({ name: 'simulate', arguments: { mode: 'tapping', integral_gain: 500 } });
ok(r.isError, 'simulate refuses a gain out of range');

let t = await twin('challenge', { id: 'calibrate', seed: 4 });
ok(t.id === 'calibrate' && t.target.sensitivity_tolerance > 0, `twin challenge started: ${t.title}`);
ok(/hidden/.test((await twin('truth')).error ?? ''), 'twin truth is hidden during a challenge');
const before = await twin('score');
await twin('set', { mode: 'fv', trigger_nN: 100 });
await twin('analyze', { name: 'calibrate_sensitivity', apply: true });
await twin('set', { mode: 'setup' });
await twin('analyze', { name: 'calibrate_probe', apply: true });
const after = await twin('score');
ok(!before.success && after.success, `twin calibrated the probe: sensitivity ${after.sens_err_pct} %, spring constant ${after.k_err_pct} % off (score ${before.score} → ${after.score})`);
ok((await twin('end_challenge')).ended === 'calibrate', 'twin challenge ended');
await twin('set', { mode: 'tapping', specimen: 'grating', lines: 128 });
t = await twin('acquire');
ok(existsSync(t.file ?? '') && t.arrays.height_sensor_trace.shape[0] === 128, 'twin acquire saved an .npz');
t = await twin('force_curve', { u: 0.5, v: 0.5 });
ok(t.z_nm?.length === t.retract_nN?.length && t.z_nm.length > 10, 'twin force curve');
r = await client.callTool({ name: 'exhibit_set', arguments: { mode: 'tapping' } });
ok(r.isError && /No exhibit is connected/.test(body(r)), 'exhibit_set without an exhibit explains how to connect');
r = await client.callTool({ name: 'exhibit_status', arguments: {} });
ok(!r.isError && JSON.parse(body(r)).connected === false, 'exhibit_status: not connected');

if (process.argv.includes('--live')) {
  console.log('waiting up to 90 s for the exhibit to connect…');
  let st;
  for (let i = 0; i < 90; i++) { st = JSON.parse(body(await client.callTool({ name: 'exhibit_status', arguments: {} }))); if (st.connected) break; await new Promise((s) => setTimeout(s, 1000)); }
  ok(st.connected, `exhibit connected: ${st.mode_name} on ${st.specimen_name}`);
  r = await client.callTool({ name: 'exhibit_set', arguments: { specimen: 'grating', mode: 'tapping', scan_size_um: 30, integral_gain: 4 } });
  ok(!r.isError && /grating/i.test(body(r)), `exhibit_set: ${JSON.parse(body(r)).done?.join(' · ')}`);
  r = await client.callTool({ name: 'exhibit_command', arguments: { text: 'zoom in and acquire' } });
  ok(!r.isError && JSON.parse(body(r)).understood, `exhibit_command: ${JSON.parse(body(r)).done?.join(' · ')}`);
  r = await client.callTool({ name: 'exhibit_action', arguments: { action: 'autotune' } });
  ok(!r.isError, `exhibit_action: ${JSON.parse(body(r)).done?.join(' · ')}`);
  r = await client.callTool({ name: 'exhibit_acquire', arguments: { save: true } });
  const saved = JSON.parse(r.content.at(-1).text).saved;
  ok(!r.isError && r.content.some((c) => c.type === 'image') && existsSync(saved.npz), `exhibit_acquire: image + ${saved.npz.split('/').pop()}`);
  r = await client.callTool({ name: 'exhibit_analyze', arguments: { name: 'calibrate_scanner' } });
  ok(!r.isError, `exhibit_analyze: ${JSON.parse(body(r)).rows?.map((x) => `${x.label} ${x.text}`).join('; ')}`);
  r = await client.callTool({ name: 'exhibit_say', arguments: { text: 'This is the calibration grating in tapping mode: the pits are 180 nanometres deep.' } });
  ok(!r.isError, 'exhibit_say');
}
await client.close();
