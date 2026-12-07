// Shared by the test files (not a test itself): one line per check, and the exit code.
import { Sim } from '../js/sim.js';
import { defaultState } from '../js/state.js';

let fails = 0, todos = 0;
export const ok = (c, m) => { console.log(`${c ? 'ok  ' : 'FAIL'} ${m}`); if (!c) { fails++; process.exitCode = 1; } return !!c; };
// a check the core does not pass yet: reported, never fatal (see the CORE BUG comment next to each)
export const todo = (c, m) => { console.log(`${c ? 'ok   (was todo)' : 'todo'} ${m}`); if (!c) todos++; return !!c; };
export const within = (v, t, tol) => Number.isFinite(v) && Math.abs(v / t - 1) <= tol;
export const pct = (v, t) => `${((v / t - 1) * 100).toFixed(1)} %`;
// a new instrument: the exhibit's defaults with some settings changed
export function fresh(over = {}) { const S = defaultState(); Object.assign(S, over); return { S, sim: new Sim(S) }; }
export const done = (name) => console.log(`${name}: ${fails ? `${fails} failed` : 'all passed'}${todos ? `, ${todos} todo` : ''}`);
