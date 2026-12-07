// The command grammar (AI mode, voice, the agent's "command" tool): every example parses, each phrase gives the
// operation it should, and every operation it emits runs headless: node tests/voice.mjs
import { parseCommand, describe, EXAMPLES } from '../js/voice.js';
import { MODES, MODE_NAME } from '../js/modes.js';
import { ANALYSES } from '../js/analyze.js';
import * as O from '../js/ops.js';
import { ok, fresh, done } from './_util.mjs';

const ctx = { mode: 'tapping', paused: false, probe: 'tap300', fov: 30, cafmFb: 'contact' };
const first = (t, c = ctx) => parseCommand(t, c).ops?.[0];
const same = (op, want) => !!op && Object.entries(want).every(([k, v]) => (typeof v === 'number' ? Math.abs(op[k] - v) < 1e-9 : op[k] === v));

for (const e of EXAMPLES) ok(parseCommand(e, ctx).ops?.length > 0, `example "${e}" is a command`);

const CASES = [
  ['tapping mode', { op: 'mode', v: 'tapping' }], ['contact mode', { op: 'mode', v: 'contact' }], ['peak force tapping', { op: 'mode', v: 'pft' }],
  ['mfm', { op: 'mode', v: 'mfm' }], ['load the polymer blend', { op: 'spec', v: 'blend' }], ['mount the conductive probe', { op: 'probe', v: 'ptir' }],
  ['scan size 5 microns', { op: 'set', k: 'fov', v: 5 }], ['scan rate 2 hertz', { op: 'set', k: 'rate', v: 2 }], ['512 lines', { op: 'set', k: 'px', v: 512 }],
  ['integral gain 3', { op: 'set', k: 'igain', v: 3 }], ['setpoint 70 percent', { op: 'set', k: 'rsp', v: 0.7 }], ['lift height 80 nanometers', { op: 'set', k: 'lift', v: 80 }],
  ['sample bias 2 volts', { op: 'set', k: 'bias', v: 2 }], ['show phase', { op: 'set', k: 'chan', v: 'phase' }], ['zoom in', { op: 'zoom', f: 0.5 }],
  ['auto tune', { op: 'action', v: 'autotune' }], ['withdraw', { op: 'engage', v: false }], ['engage', { op: 'engage', v: true }],
  ['measure the roughness', { op: 'analyze', v: 'measure_roughness' }], ['acquire', { op: 'acquire' }],
];
for (const [t, want] of CASES) { const op = first(t); ok(same(op, want), `"${t}" → ${JSON.stringify(op)}`); }

// every mode can be asked for by the name on its button
for (const m of MODES) { const op = first(`${MODE_NAME[m].replace(' · ', ' ')} mode`) ?? first(MODE_NAME[m]); ok(op?.op === 'mode' && op.v === m, `"${MODE_NAME[m]}" switches to ${m}`); }

// nonsense is not a command; a near miss is offered back, never run
ok(!parseCommand('make me a sandwich', ctx).ops, 'an unknown sentence is not run');
ok(!parseCommand('swich to taping', ctx).ops, 'a misspelt command is not run without confirmation');

// what the grammar emits is in the operation vocabulary, runs on the state alone and can be described
const { S, sim } = fresh({ px: 128 });
const HEADLESS = ['mode', 'spec', 'probe', 'set', 'zoom', 'scale', 'stage', 'stageTo', 'cursor', 'engage', 'action', 'write', 'analyze', 'acquire'], PAGE = ['narrate', 'training', 'cycle', 'export', 'stopSpeech'];
let bad = 0, n = 0;
for (const t of [...EXAMPLES, ...CASES.map((c) => c[0]), 'move left', 'faster', 'double the integral gain', 'narrate', 'export the data', 'next mode']) {
  for (const op of parseCommand(t, { ...ctx, mode: S.mode }).ops ?? []) {
    n++;
    if (![...HEADLESS, ...PAGE].includes(op.op)) { bad++; console.log(`     unknown op ${op.op} from "${t}"`); continue; }
    if (op.op === 'analyze' && op.v && !ANALYSES[op.v]) { bad++; continue; }
    if (HEADLESS.includes(op.op) && op.op !== 'analyze' && op.op !== 'write' && O.runOpState(S, sim, { ...op }) !== true) { bad++; console.log(`     ${op.op} did not run headless ("${t}")`); }
    if (typeof describe(op) !== 'string' || !describe(op)) { bad++; console.log(`     no description for ${JSON.stringify(op)}`); }
  }
}
ok(bad === 0 && n > 30, `${n} operations from the grammar are known, run headless and have a description`);
done('voice');
