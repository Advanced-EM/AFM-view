import * as P from './physics.js';
import { Sim } from './sim.js';
import * as R2 from './render2d.js';
import { Scene3D } from './scene3d.js';
import { modeInfo, changeText, dataRows } from './explain.js';
import { renderComponent } from './components.js';
import { defaultState, SESSION_KEYS } from './state.js';
import { PRESETS, newProfile, sanitizeProfile } from './profile.js';
import * as O from './ops.js';
import { MODE_LIST, MODE_KEYS, MODE_NAME, CHANNELS, channelDef, PROBE_FOR, SPEC_FOR, LITHO_KINDS, LITHO_NAME, LIFT, fbOf } from './modes.js';
import { analyze, ANALYSES, applicable } from './analyze.js';
import { collectData, toNpz } from './export.js';
import { Acquisitions } from './acquire.js';
import { Voice, parseCommand, describe, EXAMPLES } from './voice.js';
import { AgentBridge } from './agent.js';
import { ScriptCore, b64, stateSummary } from './scripting.js';
import { PythonIDE } from './ide.js';
import { Scenarios, SCENARIOS, redact } from './scenarios.js';
import { AGENT, LINKS, SUPPORT } from './config.js';
import { openConnect } from './connect.js';
import { openMeasured } from './fitui.js';

const $ = (s, r = document) => r.querySelector(s);
const clamp = O.clamp;
const esc = (t) => String(t).replace(/[<>&"]/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;' })[c]);
const store = (k, v) => { try { if (v === undefined) return localStorage.getItem(k); localStorage.setItem(k, v); } catch { /* private mode */ } return null; };

// ------------------------------------------------------------------ state
const S = defaultState();
const sim = new Sim(S);
const scene = new Scene3D($('#gl'), $('#labels'));
const mainCv = $('#detMain'), secCv = $('#detSec');

const MODES = MODE_LIST;
const keyOf = (m) => MODE_KEYS[O.MODES.indexOf(m)];
const logMap = (min, max) => ({ to: (v) => (Math.log(v / min) / Math.log(max / min)) * 1000, from: (t) => min * Math.pow(max / min, t / 1000) });
const fam = () => fbOf(S);
const SCAN = O.MODES.filter((m) => m !== 'setup').join(' ');
const ELEC = 'cafm scm ssrm pfm mfm efm kpfm';
const nm = (v) => `${R2.num(v)} nm`;

const CONTROLS = [
  { sec: 'The specimen' },
  { chips: 'spec', dynOpts: () => (SPEC_FOR[S.mode] ? [...SPEC_FOR[S.mode], ...(P.SPECIMENS.measured ? ['measured'] : [])] : Object.keys(P.SPECIMENS)).map((k) => [k, P.SPECIMENS[k].short]) },
  { pFn: () => sim.spec.name },

  { sec: 'The probe' },
  { chips: 'probe', dynOpts: () => (PROBE_FOR[S.mode] ?? Object.keys(P.PROBES)).map((k) => [k, P.PROBES[k].short]) },
  { pFn: () => { const p = sim.probe; return `${p.name}. On the box: ${R2.num(p.kNom)} N/m, ${R2.num(p.f0Nom)} kHz, tip radius ${p.RNom} nm. The one on the holder is somewhere near that.`; } },
  { buttons: [['newProbe', 'Mount a new probe']] },

  { sec: 'Laser & photodetector', modes: 'setup' },
  { p: 'Put the laser on the end of the cantilever (maximum sum), then centre the reflected spot on the photodetector (vertical and horizontal near 0 V). Drag in the camera view or on the detector, or use the knobs.', modes: 'setup' },
  { slider: 'laserX', label: 'Laser, along the lever', min: -1, max: 1, step: 0.005, fmt: (v) => v.toFixed(3), modes: 'setup' },
  { slider: 'laserY', label: 'Laser, across the lever', min: -1, max: 1, step: 0.005, fmt: (v) => v.toFixed(3), modes: 'setup' },
  { slider: 'pdV', label: 'Detector, vertical', min: -1, max: 1, step: 0.005, fmt: (v) => v.toFixed(3), modes: 'setup' },
  { slider: 'pdH', label: 'Detector, horizontal', min: -1, max: 1, step: 0.005, fmt: (v) => v.toFixed(3), modes: 'setup' },
  { buttons: [['autoalign', 'Auto align']], modes: 'setup' },
  { sec: 'Cantilever tune', modes: 'setup' },
  { slider: 'drive', label: 'Drive frequency', get: () => sim.drive, dyn: () => ({ min: sim.probe.f0 * 0.95, max: sim.probe.f0 * 1.05, step: sim.probe.f0 / 20000 }), fmt: (v) => `${v.toFixed(3)} kHz${S.drive == null ? ' · auto' : ''}`, note: 'Or click the tune curve. The thermal noise below it gives the spring constant (Measure).', modes: 'setup' },
  { buttons: [['autotune', 'Auto tune']], modes: 'setup' },

  { sec: 'Scan', modes: SCAN },
  { slider: 'fov', label: 'Scan size', dyn: () => ({ min: sim.spec.fovMin, max: O.fovMax(S, sim) }), log: true, fmt: (v) => R2.fmtLen(v), note: 'Drag the image to move the scan; scroll to change its size; click to place the cursor.', modes: SCAN },
  { slider: 'rate', label: 'Scan rate', min: 0.1, max: 20, log: true, fmt: (v) => `${v.toFixed(v < 1 ? 2 : 1)} Hz · ${R2.num(2 * S.fov * v)} µm/s`, ends: ['slow, faithful', '', 'fast'], modes: SCAN, show: () => fam() !== 'fv' },
  { chips: 'px', label: 'Lines', opts: O.PX_SIZES.map((n) => [n, `${n}`]), modes: SCAN, show: () => fam() !== 'fv' },
  { chips: 'fvN', label: 'Force curves', opts: O.FV_SIZES.map((n) => [n, `${n} × ${n}`]), modes: 'fv' },
  { buttons: [['restart', 'Restart frame']], modes: SCAN },

  { sec: 'Feedback', modes: SCAN, show: () => fam() !== 'fv' },
  { slider: 'rsp', label: 'Amplitude setpoint', min: 0.2, max: 0.99, step: 0.005, fmt: (v) => `${Math.round(v * 100)} % of free`, ends: ['hard', '', 'light'], modes: SCAN, show: () => ['tap', 'tr'].includes(fam()) },
  { slider: 'a0', label: 'Free amplitude', min: 2, max: 200, log: true, fmt: (v) => `${R2.num(v)} nm`, modes: SCAN, show: () => fam() === 'tap' },
  { slider: 'setF', label: 'Force setpoint', min: 0.05, max: 500, log: true, fmt: (v) => `${R2.num(v)} nN`, modes: SCAN, show: () => ['contact', 'pft'].includes(fam()) && S.mode !== 'ssrm' },
  { slider: 'ssrmF', label: 'Contact force', min: 0.1, max: 20, log: true, fmt: (v) => `${R2.num(v)} µN`, ends: ['on the oxide', '', 'through it'], modes: 'ssrm' },
  { slider: 'pfAmp', label: 'PeakForce amplitude', min: 20, max: 300, step: 1, fmt: (v) => `±${v} nm`, modes: 'pft' },
  { chips: 'pfFreq', label: 'PeakForce frequency', opts: O.PF_FREQS.map((f) => [f, `${f} kHz`]), modes: 'pft' },
  { slider: 'igain', label: 'Integral gain', min: 0.05, max: 20, log: true, fmt: (v) => R2.num(v), ends: ['lags', '', 'rings'], modes: SCAN, show: () => fam() !== 'fv' },
  { slider: 'pgain', label: 'Proportional gain', min: 0, max: 80, step: 0.5, fmt: (v) => R2.num(v), modes: SCAN, show: () => fam() !== 'fv' },

  { sec: 'Force curves', modes: 'fv' },
  { slider: 'ramp', label: 'Ramp size', min: 20, max: 1000, step: 5, fmt: (v) => `${v} nm`, modes: 'fv' },
  { slider: 'trig', label: 'Trigger force', min: 0.1, max: 500, log: true, fmt: (v) => `${R2.num(v)} nN`, modes: 'fv' },
  { p: 'Click the map to see the force curve recorded at that point.', modes: 'fv' },

  { sec: 'Lift & electrical', modes: ELEC },
  { chips: 'cafmFb', label: 'Feedback', opts: [['contact', 'Contact · TUNA / C-AFM'], ['tr', 'TR-TUNA']], modes: 'cafm' },
  { slider: 'bias', label: 'Sample bias', min: -10, max: 10, step: 0.05, fmt: (v) => `${v > 0 ? '+' : ''}${v.toFixed(2)} V`, modes: 'cafm scm ssrm efm' },
  { chips: 'amp', label: 'Current amplifier', small: true, opts: O.AMP_GAINS.map((a) => [a, P.AMPS[a].name]), modes: 'cafm' },
  { toggles: [['darkLift', 'Dark Lift (laser off)']], modes: 'cafm' },
  { p: 'Click the image to take a current–voltage curve at that point.', modes: 'cafm' },
  { slider: 'vac', label: 'AC drive', min: 0.1, max: 10, step: 0.1, fmt: (v) => `${v.toFixed(1)} V`, modes: 'scm pfm kpfm' },
  { p: 'Click the image for a piezoresponse hysteresis loop at that point.', modes: 'pfm' },
  { chips: 'kpfmMode', label: 'Detection', opts: [['am', 'AM-KPFM (force)'], ['fm', 'FM-KPFM (gradient)']], modes: 'kpfm' },
  { slider: 'lift', label: 'Lift height', min: 0, max: 300, step: 1, fmt: (v) => `${v} nm`, ends: ['crosstalk', '', 'blurred'], modes: 'mfm efm kpfm' },

  { sec: 'Lithography & manipulation', modes: 'litho' },
  { p: 'Click points on the image to draw a path, then write it with the tip. The next frames image what was written.', modes: 'litho' },
  { chips: 'lithoKind', label: 'Along the path', dynOpts: () => (LITHO_KINDS[S.spec] ?? ['scratch']).map((k) => [k, LITHO_NAME[k]]), modes: 'litho' },
  { slider: 'lithoF', label: 'Force', min: 0.05, max: 20, log: true, fmt: (v) => `${R2.num(v)} µN`, modes: 'litho', show: () => S.lithoKind === 'scratch' },
  { slider: 'lithoV', label: 'Tip bias', min: -12, max: 12, step: 0.5, fmt: (v) => `${v > 0 ? '+' : ''}${v.toFixed(1)} V`, modes: 'litho', show: () => ['oxidize', 'pole'].includes(S.lithoKind) },
  { buttons: [['writePath', 'Write the path'], ['clearPath', 'Clear path']], modes: 'litho' },
  { buttons: [['erase', 'Erase everything written']], modes: 'litho' },

  { sec: 'Display', modes: SCAN },
  { chips: 'chan', label: 'Channel', small: true, dynOpts: () => (CHANNELS[S.mode] ?? []).map((c) => [c[0], c[1].replace(/ \(.*\)$/, '')]), modes: SCAN },
  { chips: 'dir', opts: [['trace', 'Trace →'], ['retrace', '← Retrace']], modes: SCAN, show: () => fam() !== 'fv' },
  { chips: 'flatten', label: 'Height flatten', opts: [['raw', 'Raw'], ['plane', 'Plane'], ['line', 'Lines']], modes: SCAN, show: () => S.chan === 'height' },

  { sec: 'Probe calibration' },
  { pFn: () => { const c = sim.cal; return `Forces are k × sensitivity × volts. In use: ${R2.num(c.k)} N/m${S.calK == null ? ' (nominal)' : ' (thermal tune)'}, ${R2.num(c.s)} nm/V${S.calS == null ? ' (nominal)' : ' (measured)'}, tip radius ${R2.num(c.R)} nm${S.calR == null ? ' (nominal)' : ''}. Measure the sensitivity with a force curve on a hard surface (Force volume), then the spring constant from the thermal noise (Align & tune).`; } },
  { slider: 'calR', label: 'Tip radius assumed', get: () => sim.cal.R, min: 1, max: 200, log: true, fmt: (v) => `${R2.num(v)} nm`, modes: 'pft harmonix fv' },
  { buttons: [['resetCal', 'Back to the nominal values']] },

  { sec: 'Measure' },
  { pFn: () => { const a = applicable(S); return a.length ? `Analyses of what was recorded, checked against the simulator's truth. Here: ${a.map((k) => ANALYSES[k].name).join(', ')}.` : 'Nothing to analyse in this mode.'; } },
  { measure: true },

  { sec: 'Time' },
  { slider: 'speed', inv: 'none', label: 'Simulation speed', min: 0.1, max: 3, step: 0.05, fmt: (v) => `${v.toFixed(2)}×` },
  { buttons: [['pause', 'Withdraw'], ['resetView', 'Reset view']] },
  { sec: 'Show' },
  { toggles: [['showLabels', 'Labels'], ['showLaser', 'Laser beam'], ['showHood', 'Acoustic hood'], ['autoRotate', 'Slow orbit']], grid: true },
  { sec: 'Training' },
  { p: 'Tasks with a hidden answer, as on a real instrument: a misaligned laser, a feedback loop to tune, a probe to calibrate. With your consent the session is recorded anonymously to study how people learn an instrument.' },
  { buttons: [['training', 'Open training tasks…']] },
  { buttons: [['replayFile', 'Replay a session file…'], ['lastSession', 'Download last session']] },
  { sec: 'Experiments' },
  { exp: 'gains', title: 'Tune the feedback', desc: 'A 180 nm grating with the integral gain far too low. Raise it until the tip tracks, then until it rings.', icon: 'wave' },
  { exp: 'bits', title: 'Lift off the surface', desc: 'Magnetic bits in a second pass. Too low and the topography leaks in; too high and the bits blur.', icon: 'grid' },
  { exp: 'domains', title: 'Write, then read', desc: 'Pole a square of ferroelectric domains with the tip, then read it back with piezoresponse.', icon: 'bolt' },
  { exp: 'tour', title: 'Fly through the AFM', desc: 'From the laser and the photodetector down to the tip, the stage and the controller.', icon: 'path' },
  { sec: 'Voice and agent' },
  { p: 'Type commands in AI mode (brain button, or /) or hold M and speak. An AI agent (for example Claude with the afmview-mcp server, tools/afmview-mcp) can run the instrument and answer questions out loud once you connect it.' },
  { buttons: [['agent', 'Connect agent']] },
  { sec: 'Python scripting' },
  { p: 'Script the AFM in Python with NumPy, right here (Pyodide): set the scan and the feedback, acquire calibrated channels, run analyses, and test automation against a hidden probe. The same script runs on a desktop, headless or driving this exhibit (tools/afmview-py).' },
  { buttons: [['ide', 'Open the Python IDE']] },
  { sec: 'Digital twin' },
  { p: 'The instrument profile holds what belongs to one particular AFM: scan range, height noise, drift, open- or closed-loop scanner, its calibration. Save the whole session, export every channel that was recorded.' },
  { chips: 'profile', label: 'Instrument profile', get: () => S.profile.preset, dynOpts: () => Object.entries(PRESETS).map(([k, v]) => [k, v.name.split(',')[0].split(' (')[0]]) },
  { twin: true },
  { buttons: [['saveSession', 'Save session'], ['loadSession', 'Load session']] },
  { buttons: [['exportData', 'Export data (.npz)'], ['exportProfile', 'Export profile']] },
  { p: 'Connect a real AFM through a small local service at the instrument (tools/connect): the twin mirrors its settings, sends it these within the limits its owner set, has it scan, and compares the frame with its own prediction.' },
  { buttons: [['connect', 'Connections…']] },
  { p: 'Load scans measured on the instrument (NanoScope .spm, or .npz): the twin scans the surface under them, its feedback gain scale and height noise are fitted to them, and the calibrated twin looks for faster settings.' },
  { buttons: [['measured', 'Measured scans…']] },
  { sec: 'Instrument readout' },
  { table: true },
];
const ICONS = {
  bolt: '<svg viewBox="0 0 32 32" fill="currentColor"><path d="M18 3 7 18h7l-2 11 11-16h-7z"/></svg>',
  grid: '<svg viewBox="0 0 32 32" fill="none" stroke="currentColor" stroke-width="1.6"><path d="M4 9h24M4 16h24M4 23h24"/><path d="M8 9v7M15 9v7M24 9v7M11 16v7M20 16v7M27 16v7" stroke-width="3"/></svg>',
  path: '<svg viewBox="0 0 32 32" fill="none" stroke="currentColor" stroke-width="1.6"><path d="M16 3v5M10 10h12M16 8c-5 5 5 9 0 14M9 22h14M16 22v7"/><circle cx="16" cy="29" r="1.6" fill="currentColor"/></svg>',
  wave: '<svg viewBox="0 0 32 32" fill="none" stroke="currentColor" stroke-width="1.7"><path d="M3 22h7V10h9v12h10"/><path d="M3 20h6c1-16 3-12 4-10h5c2 18 3 8 5 10h6" stroke="#ffb45e" stroke-width="1.2"/></svg>',
};

// ------------------------------------------------------------------ control builder
const panel = $('#controlsBody'), bound = [];
const folded = new Set(['Time', 'Show', 'Instrument readout', 'Python scripting', 'Digital twin', 'Voice and agent', 'Training']);
function sliderDef(c) { const d = { key: c.slider, min: c.min, max: c.max, step: c.step ?? 0.01, log: c.log, fmt: c.fmt }; if (c.dyn) Object.assign(d, c.dyn()); return d; }
function build() {
  let secName = null;
  for (const c of CONTROLS) {
    let el, b = { c };
    if (c.sec) {
      el = document.createElement('h3'); el.className = 'sec'; el.textContent = c.sec; secName = c.sec;
      const name = c.sec;
      el.addEventListener('click', () => { if (!document.body.classList.contains('stacked')) return; if (folded.has(name)) folded.delete(name); else folded.add(name); refresh(); });
    } else if (c.slider) {
      el = document.createElement('div'); el.className = 'ctl slider';
      el.innerHTML = `<div class="row"><label>${c.label}</label><span class="val"></span></div><input type="range" aria-label="${c.label}">${c.ends ? `<div class="ends">${c.ends.map((e) => `<span>${e}</span>`).join('')}</div>` : ''}${c.note ? `<p class="note">${c.note}</p>` : ''}`;
      const input = el.querySelector('input');
      input.addEventListener('input', () => { const d = sliderDef(c); const v = d.log ? logMap(d.min, d.max).from(+input.value) : +input.value; set(d.key, d.log ? v : +(+v).toFixed(4), c.inv ?? d.key); });
      b.input = input; b.val = el.querySelector('.val');
    } else if (c.chips) {
      el = document.createElement('div'); el.className = 'ctl';
      el.innerHTML = `${c.label ? `<div class="row"><label>${c.label}</label></div>` : ''}<div class="chips${c.small ? ' small' : ''}"></div>`;
      b.box = el.querySelector('.chips');
    } else if (c.buttons) {
      el = document.createElement('div'); el.className = 'ctl buttons';
      for (const [id, text] of c.buttons) { const x = document.createElement('button'); x.className = 'btn'; x.dataset.act = id; x.textContent = text; x.addEventListener('click', () => action(id)); el.appendChild(x); }
    } else if (c.toggles) {
      el = document.createElement('div'); el.className = 'ctl toggles' + (c.grid ? ' grid' : '');
      for (const [key, text] of c.toggles) { const x = document.createElement('button'); x.className = 'tog'; x.dataset.key = key; x.innerHTML = `<i></i>${text}`; x.addEventListener('click', () => toggle(key)); el.appendChild(x); }
    } else if (c.exp) {
      el = document.createElement('button'); el.className = 'exp'; el.dataset.exp = c.exp;
      el.innerHTML = `<span class="ico">${ICONS[c.icon]}</span><span><b>${c.title}</b><small>${c.desc}</small></span>`;
      el.addEventListener('click', () => action(c.exp));
    } else if (c.p || c.pFn) { el = document.createElement('p'); el.className = 'ctl note'; el.textContent = c.p ?? '';
    } else if (c.measure) { el = document.createElement('div'); el.className = 'chips small measure';
    } else if (c.twin) { el = document.createElement('table'); el.className = 'data twin'; el.innerHTML = '<tbody id="twinBody"></tbody>';
    } else if (c.table) { el = document.createElement('table'); el.className = 'data'; el.innerHTML = '<tbody id="dataBody"></tbody>'; }
    b.el = el; b.sec = secName; bound.push(b);
    if (c.modes) el.dataset.modes = c.modes;
    panel.appendChild(el);
  }
}
function renderChips(b) {
  const opts = b.c.dynOpts ? b.c.dynOpts() : b.c.opts, sig = JSON.stringify(opts), cur = b.c.get ? b.c.get() : S[b.c.chips];
  if (b.box.dataset.sig !== sig) {
    b.box.dataset.sig = sig; b.box.innerHTML = '';
    for (const [v, text] of opts) { const el = document.createElement('button'); el.className = 'chip'; el.textContent = text; el.dataset.v = JSON.stringify(v); el.addEventListener('click', () => chip(b.c.chips, v)); b.box.appendChild(el); }
  }
  b.box.querySelectorAll('.chip').forEach((el) => el.classList.toggle('on', JSON.stringify(cur) === el.dataset.v));
}
function refresh() {
  document.body.dataset.mode = S.mode;
  const stacked = document.body.classList.contains('stacked');
  for (const b of bound) {
    if (b.c.sec) b.el.classList.toggle('closed', stacked && folded.has(b.c.sec));
    const vis = (!b.el.dataset.modes || b.el.dataset.modes.split(' ').includes(S.mode)) && (!b.c.show || b.c.show()) && !(stacked && !b.c.sec && folded.has(b.sec));
    b.el.hidden = !vis;
    if (!vis) continue;
    if (b.input) {
      const d = sliderDef(b.c), lm = d.log ? logMap(d.min, d.max) : null, v = b.c.get ? b.c.get() : S[d.key];
      b.input.min = d.log ? 0 : d.min; b.input.max = d.log ? 1000 : d.max; b.input.step = d.log ? 1 : d.step;
      b.input.value = lm ? lm.to(clamp(v, d.min, d.max)) : v;
      b.input.style.setProperty('--p', `${clamp(((+b.input.value - +b.input.min) / (+b.input.max - +b.input.min)) * 100, 0, 100)}%`);
      b.val.textContent = d.fmt(v);
    }
    if (b.box) renderChips(b);
    if (b.c.toggles) b.el.querySelectorAll('.tog').forEach((t) => t.classList.toggle('on', !!S[t.dataset.key]));
    if (b.c.pFn) b.el.textContent = b.c.pFn();
    if (b.c.measure) {
      const ms = applicable(S), sig = ms.join();
      if (b.el.dataset.sig !== sig) { b.el.dataset.sig = sig; b.el.innerHTML = ms.map((id) => `<button class="chip" data-an="${id}" title="${esc(ANALYSES[id].desc ?? '')}">${ANALYSES[id].name}</button>`).join(''); b.el.querySelectorAll('[data-an]').forEach((x) => (x.onclick = () => runAnalysis(x.dataset.an))); }
    }
  }
  document.querySelectorAll('[data-act="pause"]').forEach((b) => (b.textContent = S.paused ? 'Engage' : 'Withdraw'));
  document.querySelectorAll('.modes button').forEach((b) => b.classList.toggle('on', b.dataset.mode === S.mode));
  document.querySelectorAll('.clarity button').forEach((b) => b.classList.toggle('on', b.dataset.v === S.clarity));
  $('.exp[data-exp="tour"]')?.classList.toggle('on', !!scene.tour);
  renderInfo(true); header();
}

// ------------------------------------------------------------------ state changes (all through ops.js, the same code headless scripts run)
function set(key, v, inv = key) {
  if (O.setState(S, sim, key, v, inv) === null) return;
  refresh();
  explain(key);
}
const UI_TOGGLES = ['showLabels', 'showLaser', 'showHood', 'autoRotate'];
function toggle(key) {
  if (UI_TOGGLES.includes(key)) { S[key] = !S[key]; refresh(); return; }
  S[key] = !S[key]; sim.invalidate(key); refresh(); explain(key);
}
function chip(key, v) {
  if (key === 'spec') return setSpec(v);
  if (key === 'probe') return setProbe(v);
  if (key === 'profile') return setProfile(newProfile(v), 'profile');
  set(key, v, key);
}
function setSpec(v) { if (!O.specState(S, sim, v)) return; refresh(); explain('spec'); }
function setProbe(v, fresh = false) {
  if (scn?.blocked('probe')) { blockedMsg('probe', 'This task is about the probe on the holder: it stays.'); return; }
  if (!O.probeState(S, sim, v, fresh)) return;
  scn?.recorder.event('button', { id: `probe:${v}` });
  refresh(); explain('probe');
}
function setProfile(p, why) { S.profile = p; S.fov = Math.min(S.fov, p.xyRange); sim.invalidate('all'); refresh(); explain(why); }
function setMode(m) {
  if (!O.modeState(S, sim, m)) return;
  scn?.recorder.event('mode', { to: m });
  refresh(); explain(null);
  if (autoNarrate) N.speak('mode', modeText());
}
function cycleMode(d) { const i = O.MODES.indexOf(S.mode); setMode(O.MODES[(i + d + O.MODES.length) % O.MODES.length]); }
function moveStage(dx, dy) { S.cx += dx; S.cy += dy; sim.invalidate('stage'); }
function blockedMsg(id, text) { scn.recorder.event('blocked', { id }); flashChange('Not in this task', text); }
function flashChange(title, html) { const box = $('#change'); box.hidden = false; box.innerHTML = `<small>${title}</small><p>${html}</p>`; box.classList.remove('flash'); void box.offsetWidth; box.classList.add('flash'); }

// automatic alignment and tune: the knobs glide to where the routine puts them
function glide(keys, to, done) {
  const from = keys.map((k) => S[k]), t0 = performance.now();
  const step = () => {
    const f = Math.min(1, (performance.now() - t0) / 900), e = 1 - Math.pow(1 - f, 3);
    keys.forEach((k, i) => { S[k] = +(from[i] + (to[i] - from[i]) * e).toFixed(4); });
    sim.invalidate('laser'); refresh();
    if (f < 1) requestAnimationFrame(step); else done?.();
  };
  step();
}
function autoalign() {
  if (scn.blocked('autoalign')) { blockedMsg('autoalign', 'Auto align is disabled: this task is about doing it yourself.'); return; }
  scn.recorder.event('button', { id: 'autoalign' });
  const m = S.mis ?? {};
  glide(['laserX', 'laserY', 'pdV', 'pdH'], [...(m.laser ?? [0, 0]), ...(m.pd ?? [0, 0])], () => explain('autoalign'));
}
function autotune() {
  if (scn.blocked('autotune')) { blockedMsg('autotune', 'Auto tune is disabled in this task.'); return; }
  scn.recorder.event('button', { id: 'autotune' });
  S.drive = null; sim.invalidate('drive'); refresh(); explain('autotune');
}
function writePath(pts = S.path, kind = S.lithoKind) {
  try {
    const r = sim.write(pts, kind);
    S.path = null; scn.recorder.event('button', { id: `write:${kind}` });
    refresh(); flashChange('Written', `The tip ${esc(r.done)}. The scan restarts and images it.`);
    return r;
  } catch (e) { flashChange('Lithography', esc(e.message)); return { error: e.message }; }
}

function action(id) {
  if (id === 'pause') { S.paused = !S.paused; refresh(); }
  if (id === 'resetView') scene.resetView();
  if (id === 'restart') { sim.invalidate('stage'); refresh(); }
  if (id === 'autoalign') autoalign();
  if (id === 'autotune') autotune();
  if (id === 'newProbe') setProbe(S.probe, true);
  if (id === 'resetCal') { S.calK = S.calS = S.calR = null; sim.invalidate('cal'); refresh(); explain('cal'); }
  if (id === 'writePath') writePath();
  if (id === 'clearPath') { S.path = null; sim.version++; refresh(); }
  if (id === 'erase') { S.strokes = []; S.path = null; sim.invalidate('strokes'); refresh(); explain('erase'); }
  if (id === 'training') openTraining();
  if (id === 'replayFile') $('#fileReplay').click();
  if (id === 'lastSession') { if (scn.lastSession) scn.downloadSession(scn.lastSession); else flashChange('No recorded session yet', 'Run a training task with recording on, then download it here.'); }
  if (id === 'ide') ide.toggle();
  if (id === 'agent') { if (agent.connected || agent.status === 'connecting') agent.disconnect(); else agent.connect(); }
  if (id === 'measured') openMeasured({ S, sim, runOp, download, setProfile: (p) => setProfile(p, 'profile'), locked: () => !!scn.active, notify: (t) => flashChange('Measured scan', esc(t)) });
  if (id === 'connect') openConnect({ S, sim, download, runOp, locked: () => !!scn.active, notify: (t) => flashChange('Instrument link', esc(t)) });
  if (id === 'saveSession') saveSession();
  if (id === 'loadSession') $('#fileSession').click();
  if (id === 'exportData') exportData();
  if (id === 'exportProfile') download(new Blob([JSON.stringify(S.profile, null, 1)], { type: 'application/json' }), `afm-view-profile-${S.profile.preset}.json`);
  if (scn?.active && ['gains', 'bits', 'domains'].includes(id)) { flashChange('Not during a task', 'Finish or stop the training task first.'); return; }
  if (id === 'gains') {
    O.specState(S, sim, 'grating'); O.modeState(S, sim, 'tapping');
    if (S.probe !== 'tap300') O.probeState(S, sim, 'tap300');
    Object.assign(S, { fov: 30, px: 256, rate: 1, igain: 0.3, pgain: 5, rsp: 0.7, a0: 50, chan: 'height', dir: 'trace', paused: false });
    sim.invalidate('all'); refresh();
    flashChange('Experiment · feedback gains', 'A grating with 180 nm pits, scanned at 1 Hz with the <b>integral gain at 0.3</b>: the tip cannot follow. Coming off each ledge it <b>parachutes</b> (the amplitude takes time to recover), so the far wall is smeared and trace and retrace disagree in the scope below. Raise the integral gain to <b>1–2</b>: the two lines meet. Go on to <b>5–10</b>: the Z scanner overshoots at every cliff, then rings. Watch the amplitude error: it is what the loop could not correct.');
  }
  if (id === 'bits') {
    O.modeState(S, sim, 'mfm'); if (S.spec !== 'disk') O.specState(S, sim, 'disk');
    Object.assign(S, { fov: 10, lift: 12, chan: 'mfm', paused: false });
    sim.invalidate('all'); refresh();
    flashChange('Experiment · lift height', 'Magnetic force microscopy takes each line twice: once tapping for the height, then again <b>lifted 12 nm</b> along that same profile, recording the phase of the free lever. This close, short-range forces follow the roughness of the film and leak into the picture. Raise the <b>lift height</b> to 50–80 nm: only the long-range magnetic force is left and the written bits stand clear. Go to 250 nm: they blur, because the stray field of each transition spreads with distance.');
  }
  if (id === 'domains') {
    O.modeState(S, sim, 'litho'); O.specState(S, sim, 'ferro');
    Object.assign(S, { fov: 4, lithoKind: 'pole', lithoV: -9, paused: false, path: [[-1, -1], [1, -1], [1, -0.5], [-1, -0.5], [-1, 0], [1, 0], [1, 0.5], [-1, 0.5], [-1, 1], [1, 1]].map(([x, y]) => [S.cx + x, S.cy + y]) });
    sim.invalidate('all'); refresh();
    flashChange('Experiment · write, then read', `A PZT film and a conductive tip. The serpentine path is ready: press <b>Write the path</b> to drag the tip along it at <b>−9 V</b>, beyond the coercive voltage, so the polarisation under it switches. Then choose <b>PFM</b> (key ${keyOf('pfm')}): the phase image shows your domains, 180° from their surroundings, with nothing to see in the height. Try a positive bias, or one below the coercive voltage.`);
  }
  if (id === 'tour') {
    if (scene.tour) { scene.stopTour(); return; }
    scene.startTour(tourStops(), (st, i, n) => {
      const cap = $('#tourCap');
      if (!st) { cap.hidden = true; refresh(); return; }
      cap.hidden = false;
      cap.innerHTML = `<small>${i + 1} / ${n}</small><b>${st.title}</b><p>${st.text}</p>`;
      cap.classList.remove('in'); void cap.offsetWidth; cap.classList.add('in');
      refresh();
    });
  }
}
function tourStops() {
  const pr = sim.probe;
  return [
    { y: 2.2, pos: [3.4, 3.0, 6.6], target: [0.1, 2.2, 0], title: 'Laser and photodetector', text: 'A laser diode in the head shines on the back of the cantilever. The reflection travels to a four-quadrant photodiode: a nanometre of bending at the tip moves the spot far enough to measure, the optical lever. Top minus bottom is the deflection, left minus right the twist.' },
    { y: 1.9, pos: [4.6, 2.4, 4.4], target: [0, 1.9, 0], title: 'The piezo scanner', text: `This AFM scans the <b>tip</b>, not the sample, so wafers and large parts can sit still on the stage. Flexure stages move the probe ${S.profile.xyRange} µm in X and Y under closed-loop position sensors; a fast Z piezo follows the surface, and its motion is the height image.` },
    { y: 0.45, pos: [1.9, 0.9, 2.6], target: [-0.25, 0.45, 0], title: 'Cantilever and tip', text: `A silicon chip carries a lever ${pr.L ?? 125} µm long with a tip a few nanometres sharp at its end. This one: ${esc(pr.name.toLowerCase())}, about ${R2.num(pr.kNom)} N/m and ${R2.num(pr.f0Nom)} kHz. The force between tip and surface bends it (contact), shifts its vibration (tapping) or is read once per cycle (PeakForce).` },
    { y: 0.1, pos: [1.6, 1.5, 2.2], target: [0, 0.1, 0], title: 'The specimen', text: 'The image is built line by line from what the feedback loop had to do to keep the interaction constant. Every pixel is a height, and with it whatever else the mode records: phase, friction, stiffness, current, potential, magnetic force.' },
    { y: -0.3, pos: [7.5, 2.6, 9.5], title: 'Chuck, stage and granite', text: 'A vacuum chuck holds the sample on a motorised XY stage that brings any point of a 200 mm wafer under the tip. The granite base and the stiff bridge keep the mechanical loop between tip and sample short, so drift stays below 200 pm a minute.' },
    { y: 1.2, pos: [-9, 3.4, 17], title: 'Isolation and hood', text: 'An AFM measures picometres, so the building must not reach it. The air table filters floor vibration, the acoustic hood keeps out sound and air currents. Height noise in TappingMode on this instrument is below 30 pm.' },
    { y: 0, pos: [10.5, 1.2, 7.5], target: [4.5, -1.5, -0.4], title: 'The controller', text: 'The controller digitises the photodetector, runs the feedback loop and the lock-in amplifiers, and drives the piezos. Application modules add a current amplifier (TUNA, C-AFM), a capacitance sensor (SCM) or a logarithmic amplifier (SSRM).' },
    { y: scene.home.target.y, pos: scene.home.pos.toArray(), target: scene.home.target.toArray(), title: 'Tip → force → feedback → image', text: 'Every AFM mode is a choice of which force to sense and what to hold constant. Change the probe, the setpoint or the gains and the physics recomputes.', dur: 6 },
  ];
}

// ------------------------------------------------------------------ text panels
let infoOpen = false, infoSig = '';
function renderInfo(force = false) {
  const inf = modeInfo(S, sim), stats = inf.stats.map(([k, v, s]) => `<div><small>${k}</small><b>${v}</b><span>${s}</span></div>`).join('');
  const sig = inf.title + inf.body;
  if (force || sig !== infoSig) { infoSig = sig; $('#infoTitle').innerHTML = inf.title; $('#infoBody').innerHTML = inf.body; }
  if ($('#infoStats').dataset.sig !== stats) { $('#infoStats').dataset.sig = stats; $('#infoStats').innerHTML = stats; }
  const stacked = document.body.classList.contains('stacked');
  $('#infoBody').classList.toggle('clamp', stacked && !infoOpen);
  $('#infoMore').hidden = !stacked; $('#infoMore').textContent = infoOpen ? 'Show less' : 'Read more';
}
function explain(key) {
  const box = $('#change'), t = key ? changeText(key, S, sim) : null;
  if (!t) { box.hidden = true; return; }
  flashChange(`What just changed · ${t[0]}`, t[1]);
}
function header() {
  if (S.mode === 'setup') { $('#detTitle').textContent = 'Laser alignment · photodetector'; $('#secTitle').textContent = 'Cantilever tune · thermal noise'; return; }
  const d = channelDef(S.mode, S.chan), f = fam();
  $('#detTitle').textContent = `${MODE_NAME[S.mode]} · ${d[1].replace(/ \(.*\)$/, '')}${f === 'fv' ? '' : ` · ${S.dir}`}`;
  $('#secTitle').textContent = f === 'fv' ? 'Modulus histogram · force curve' : `Scope: last line · ${{ contact: 'force curve', pft: 'force curve at the cursor', tapping: 'amplitude vs distance', harmonix: 'amplitude vs distance', litho: 'amplitude vs distance', lfm: 'friction loop', tr: 'torsional amplitude vs gap', cafm: 'current–voltage', scm: 'dC/dV vs doping', ssrm: 'resistance vs doping', pfm: 'piezoresponse loop' }[S.mode] ?? (LIFT.includes(S.mode) ? 'lift pass' : '')}`;
}
function updateTwin() {
  const tb = $('#twinBody');
  if (!tb || tb.closest('[hidden]')) return;
  const pr = S.profile, c = sim.cal, hid = pr.mystery ? '?' : null;
  const rows = [['Scanner', esc(pr.scanner)], ['Range', `${pr.xyRange} µm XY · ${pr.zRange} µm Z`], ['Height noise', `${R2.num(pr.zNoise * 1000)} pm RMS`], ['Lateral drift', `${R2.num(pr.drift)} nm/min`],
    ['Position sensors', pr.closedLoop ? 'closed loop' : `open loop, hysteresis ${Math.round(pr.hyst * 100)} %`],
    ['X / Y / Z calibration', hid ?? `${pr.xCal.toFixed(3)} / ${pr.yCal.toFixed(3)} / ${pr.zCal.toFixed(3)}`],
    ['Feedback gain scale', `${R2.num(pr.gain ?? 1)}${pr.calibrated?.gain ? ' ✓ fitted to measured scans' : ''}`],
    ['Probe: k', `${R2.num(c.k)} N/m${S.calK == null ? ' (nominal)' : ' ✓'}`], ['Probe: sensitivity', `${R2.num(c.s)} nm/V${S.calS == null ? ' (nominal)' : ' ✓'}`]];
  tb.innerHTML = rows.map(([k, v]) => `<tr><td>${k}</td><td>${v}</td></tr>`).join('');
}
function updateTable() { updateTwin(); const tb = $('#dataBody'); if (tb && !tb.closest('[hidden]')) tb.innerHTML = dataRows(S, sim).map(([k, v]) => `<tr><td>${k}</td><td>${v}</td></tr>`).join(''); }

// ------------------------------------------------------------------ narration: the browser's speech voice
const N = {
  speaking: null,
  sayText(text) { try { speechSynthesis.cancel(); const u = new SpeechSynthesisUtterance(String(text).replace(/<[^>]+>/g, '')); u.rate = 1.02; u.onend = () => { N.speaking = null; N.mark(); }; speechSynthesis.speak(u); } catch { /* no speech */ } },
  speak(id, text) { N.speaking = id; N.sayText(text); N.mark(); },
  stop() { try { speechSynthesis.cancel(); } catch { /* no speech */ } N.speaking = null; N.mark(); },
  toggle(id, text) { if (N.speaking === id) N.stop(); else N.speak(id, text); },
  mark() { $('#infoSpeak')?.classList.toggle('on', N.speaking === 'mode'); $('#compSpeak')?.classList.toggle('on', !!N.speaking && N.speaking === openComp); },
};
const modeText = () => { const i = modeInfo(S, sim); return `${i.title}. ${i.body}`; };
$('#infoSpeak').addEventListener('click', () => N.toggle('mode', modeText()));
// auto-narration (N): read each mode and component card aloud as it opens
let autoNarrate = store('afm-narrate') === '1';
function setAutoNarrate(on) {
  autoNarrate = on; store('afm-narrate', on ? '1' : '0');
  $('#btnNarrate').setAttribute('aria-pressed', String(on)); $('#btnNarrate').classList.toggle('on', on);
  if (on) N.speak(openComp ?? 'mode', openComp ? $('#comp .compBody').innerText : modeText()); else N.stop();
}
$('#btnNarrate').addEventListener('click', () => setAutoNarrate(!autoNarrate));
$('#btnNarrate').setAttribute('aria-pressed', String(autoNarrate));
$('#btnNarrate').classList.toggle('on', autoNarrate);
$('#compSpeak').addEventListener('click', () => openComp && N.toggle(openComp, $('#comp .compBody').innerText));

// component cards
let openComp = null;
function showComponent(name, el) {
  const card = $('#comp');
  document.querySelectorAll('.lbl.active').forEach((l) => l.classList.remove('active'));
  if (openComp === name && !card.hidden) return closeComponent();
  openComp = name; el.classList.add('active');
  card.querySelector('.compBody').innerHTML = renderComponent(name, S, sim);
  card.hidden = false; card.scrollTop = 0;
  if (autoNarrate) N.speak(name, card.querySelector('.compBody').innerText);
  if (!document.body.classList.contains('stacked')) {
    const r = el.getBoundingClientRect(), W = 360, H = Math.min(card.offsetHeight, innerHeight - 40);
    const x = r.right + 14 + W < innerWidth - 360 ? r.right + 14 : Math.max(16, r.left - W - 14);
    card.style.left = `${x}px`; card.style.top = `${Math.max(16, Math.min(innerHeight - H - 16, r.top - 40))}px`;
  }
}
function closeComponent() { $('#comp').hidden = true; if (N.speaking === openComp) N.stop(); openComp = null; document.querySelectorAll('.lbl.active').forEach((l) => l.classList.remove('active')); }
scene.onLabel = showComponent;
$('#comp .close').addEventListener('click', closeComponent);
document.addEventListener('pointerdown', (e) => { if (openComp && !e.target.closest('#comp') && !e.target.closest('.lbl')) closeComponent(); });
setInterval(() => { if (openComp) { const b = $('#comp .compBody'), st = b.parentElement.scrollTop; b.innerHTML = renderComponent(openComp, S, sim); b.parentElement.scrollTop = st; } }, 700);

// ------------------------------------------------------------------ acquisitions
const download = (blob, name) => { const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = name; document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 4000); };
const stamp = () => new Date().toISOString().slice(0, 16).replace(/[:T]/g, '-');
const acq = new Acquisitions({
  S, sim, mainCv, secCv, download,
  onChange: (a) => {
    const c = $('#acqCount');
    c.hidden = !acq.list.length; c.textContent = acq.list.length;
    if (!a) return;
    const d = $('.detector'); d.classList.remove('shot'); void d.offsetWidth; d.classList.add('shot');
    flashChange(`Acquired #${a.id}`, `${esc(MODE_NAME[a.mode])} on ${esc(a.spec)}: ${esc(a.summary)}. Open the acquisitions (the stacked-frames button next to Acquire) to download the picture or the data.`);
  },
});
function acquireNow() { R2.draw(sim, S, mainCv, secCv); const a = acq.acquire(); scn.recorder.event('acquire'); return a; }

// ------------------------------------------------------------------ analyses (Measure section, command bar, agent, scripts)
function runAnalysis(name, wait = false) {
  let r;
  try { if (wait) O.settle(S, sim); else if (S.mode === 'setup') sim.update(0.05); r = analyze(sim, S, name ?? undefined); } catch (e) { flashChange('Measure', esc(e.message)); return null; }
  // during a training task the truth stays hidden: show the measurement only
  if (scn.active) r = redact(r);
  const rows = r.rows.map((x) => `${esc(x.label)} <b>${esc(x.text ?? x.value)}</b>${x.truthText ? ` <span class="muted">(true ${esc(x.truthText)}${x.error == null ? '' : `, ${typeof x.error === 'number' ? `${x.error >= 0 ? '+' : ''}${x.error.toFixed(1)} %` : esc(x.error)}`})</span>` : ''}`).join('<br>');
  const ap = r.apply ? `<br><button class="btn" id="applyCal">Use this value</button>` : '';
  flashChange(`Measured · ${esc(r.title)}`, `${rows}${r.note ? `<br><span class="muted">${esc(r.note)}</span>` : ''}${ap}`);
  $('#applyCal')?.addEventListener('click', () => applyResult(r));
  scn.recorder.event('button', { id: `analyze:${r.analysis}` });
  return r;
}
function applyResult(r) {
  if (!r?.apply) return;
  for (const [k, v] of Object.entries(r.apply)) O.setState(S, sim, k, v, 'cal');
  scn.recorder.event('button', { id: `apply:${Object.keys(r.apply).join()}` });
  refresh(); explain('calibrated');
}

// ------------------------------------------------------------------ the operation executor for voice, typed commands, the agent and scripts
let setAI = () => {};
const BOOLS = ['darkLift', 'laserOn'];
function runOp(op) {
  switch (op.op) {
    case 'mode': setMode(op.v); break;
    case 'spec': setSpec(op.v); break;
    case 'probe': setProbe(op.v, !!op.fresh); break;
    case 'set':
      if (op.k === 'clarity') { if (['edu', 'real'].includes(op.v)) { S.clarity = op.v; sim.invalidate('clarity'); refresh(); explain('clarity'); } }
      else if (UI_TOGGLES.includes(op.k)) { S[op.k] = !!op.v; refresh(); }
      else if (BOOLS.includes(op.k)) { if (S[op.k] !== !!op.v) toggle(op.k); }
      else if (op.k === 'profile') { if (PRESETS[op.v]) setProfile(newProfile(op.v), 'profile'); }
      else { set(op.k, op.v); op.v = S[op.k]; }
      break;
    case 'zoom': set('fov', S.fov * op.f); break;
    case 'scale': set(op.k, S[op.k] * op.f); break;
    case 'stage': moveStage(op.dx ?? 0, op.dy ?? 0); refresh(); break;
    case 'stageTo': S.cx = op.x; S.cy = op.y; sim.invalidate('stage'); refresh(); break;
    case 'cursor': S.curU = clamp(op.u, 0, 1); S.curV = clamp(op.v, 0, 1); sim.version++; break;
    case 'engage': if (S.paused === !!op.v) action('pause'); break;
    case 'action':
      if (op.v === 'autotune') { autotune(); if (scn.blocked('autotune')) op.error = 'auto tune is disabled in this task'; }
      else if (op.v === 'autoalign') { if (scn.blocked('autoalign')) { blockedMsg('autoalign', 'Auto align is disabled: this task is about doing it yourself.'); op.error = 'auto align is disabled in this task'; } else { const m = S.mis ?? {}; [S.laserX, S.laserY] = m.laser ?? [0, 0]; [S.pdV, S.pdH] = m.pd ?? [0, 0]; sim.invalidate('laser'); scn.recorder.event('button', { id: 'autoalign' }); refresh(); explain('autoalign'); } }
      else if (['pause', 'restart', 'erase'].includes(op.v)) action(op.v);
      break;
    case 'write': { const r = writePath(op.pts ?? S.path, op.kind ?? S.lithoKind); if (r.error) op.error = r.error; else op.result = r; break; }
    case 'analyze': { const r = runAnalysis(op.v ?? undefined, true); if (r) { op.result = r; op.v = r.analysis; } else op.error = $('#change p')?.textContent; break; }
    case 'acquire': acquireNow(); break;
    case 'narrate': N.speak('mode', modeText()); break;
    case 'training': openTraining(); break;
    case 'cycle': cycleMode(op.d); break;
    case 'export': exportData(); break;
    case 'stopSpeech': N.stop(); break;
    default: break;
  }
  return op;
}
const opResult = (op) => (op.error ? { error: op.error } : op.op === 'analyze' || op.op === 'write' ? op.result : describe(op));

const voice = new Voice({
  ctx: () => ({ mode: S.mode, paused: S.paused, spec: S.spec, probe: S.probe, fov: S.fov, cafmFb: S.cafmFb }),
  run: (op) => { scn.recorder.noteSource('voice'); runOp(op); },
  agent: { get connected() { return agent.connected; }, utterance: (t) => agent.utterance(t) },
  onEvent: (kind, data) => { if (kind === 'voice') scn.recorder.event('voice', data); $('#btnMic')?.classList.toggle('on', kind === 'listening' && data === true); },
});
const busy = (who) => () => (scn?.active ? `A training task is running in the exhibit; ${who} cannot change settings until it ends.` : scn?.replay ? 'A session replay is playing.' : null);
const agent = new AgentBridge({
  urls: AGENT.urls,
  state: () => ({ ...stateSummary(S, sim), training_task: scn?.active?.id ?? null }),
  busy: busy('the agent'),
  run: (ops) => ops.filter((op) => op.op !== 'export').map((op) => { scn.recorder.noteSource('agent'); return scriptCore.run(op); }),
  analyze: (name) => { O.settle(S, sim); return analyze(sim, S, name ?? undefined); },
  // desktop Python (tools/afmview-py, connect("live")): the same calls as the IDE; bytes travel as base64
  script: (call, args) => { const enc = (v) => (v instanceof Uint8Array ? { $bytes: b64(v) } : Array.isArray(v) ? v.map(enc) : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, enc(x)])) : v); return enc(scriptCore.call(call, args)); },
  command: (text) => {
    const r = parseCommand(text, { paused: S.paused, mode: S.mode, spec: S.spec, probe: S.probe, fov: S.fov, cafmFb: S.cafmFb });
    if (!r.ops) return { understood: false, text };
    return { understood: true, done: r.ops.filter((op) => op.op !== 'export').map((op) => opResult(runOp(op))) };
  },
  acquire: (withData) => {
    const a = acquireNow();
    if (!a) throw new Error('nothing to acquire in this mode yet');
    return { id: a.id, mode: a.mode, spec: a.spec, summary: a.summary, png: a.png, png2: a.png2, npz: withData ? b64(toNpz(a.data)) : undefined };
  },
  say: (text) => { voice.flash(`<span class="mic agent"></span><b>Agent</b><p>${esc(text)}</p>`, Math.max(5000, text.length * 70)); N.sayText(text); },
  onStatus: (status, msg) => {
    const b = document.querySelector('[data-act="agent"]');
    if (b) b.textContent = status === 'on' ? 'Agent connected · Disconnect' : status === 'connecting' ? 'Connecting…' : 'Connect agent';
    b?.classList.toggle('on', status === 'on');
    if (msg) voice.flash(`<b>Agent</b><p>${esc(msg)}</p>`, 7000);
    else if (status === 'on') voice.flash('<span class="mic agent"></span><b>Agent connected</b><p>Ask a question with the microphone (hold M) or the command bar; the agent can also run the instrument.</p>', 5000);
  },
});

// ------------------------------------------------------------------ training scenarios and telemetry
const scn = new Scenarios({
  S, sim, version: document.querySelector('script[src*="main.js"]')?.getAttribute('src')?.split('v=')[1] ?? 'dev',
  setSpec: (v) => O.specState(S, sim, v), setMode: (m) => { if (m !== S.mode) O.modeState(S, sim, m); }, setProbe: (v, fresh) => O.probeState(S, sim, v, fresh), download,
  invalidateAll: () => { sim.invalidate('all'); refresh(); },
  // replay: set the recorded settings
  applyFlat: (st) => {
    if (st.mode && st.mode !== S.mode) O.modeState(S, sim, st.mode);
    for (const [k, v] of Object.entries(st)) { if (k === 'mode' || k === 'paused') continue; if (k in S && (v === null || typeof v !== 'object')) S[k] = v; }
    sim.invalidate('all'); refresh();
  },
  snapshotState: () => structuredClone(Object.fromEntries(SESSION_KEYS.map((k) => [k, S[k]]))),
  restoreState: (st) => { Object.assign(S, structuredClone(st)); sim.invalidate('all'); refresh(); },
  onEvent: (kind) => { if (kind === 'start' || kind === 'end') refresh(); },
});
window.addEventListener('pagehide', () => scn.flushOnExit());
const openTraining = () => scn.menu({ replay: () => $('#fileReplay').click(), last: () => action('lastSession') });
// which input caused each change
window.addEventListener('pointerdown', (e) => scn.recorder.noteSource(e.pointerType === 'touch' ? 'touch' : 'mouse'), true);
window.addEventListener('wheel', () => scn.recorder.noteSource('mouse'), true);
window.addEventListener('keydown', () => scn.recorder.noteSource('keyboard'), true);

// ------------------------------------------------------------------ Python scripting
const scriptCore = new ScriptCore({
  name: 'exhibit', S, sim,
  run: (op) => opResult(runOp(op)),
  busy: busy('scripts'),
  refresh: () => refresh(),
  get scenarioApi() { return scn.api; },
});
const ide = new PythonIDE({ core: scriptCore, onRun: () => refresh() });
$('#btnScript').addEventListener('click', () => ide.toggle());

// ------------------------------------------------------------------ digital twin: sessions, export
function saveSession() {
  const state = Object.fromEntries(SESSION_KEYS.filter((k) => k !== 'mis').map((k) => [k, S[k]]));
  download(new Blob([JSON.stringify({ format: 'afm-view-session/1', saved: new Date().toISOString(), note: 'Probing with a Tip (AFM-view) session', state }, null, 1)], { type: 'application/json' }), `afm-view-session-${stamp()}.json`);
  explain('session');
}
const KINDS = Object.keys(LITHO_NAME);
const okStroke = (s) => s && KINDS.includes(s.kind) && P.SPECIMENS[s.spec] && Array.isArray(s.pts) && s.pts.length >= 2 && s.pts.length <= 500 && s.pts.every((p) => Array.isArray(p) && p.length === 2 && p.every(Number.isFinite)) && Array.isArray(s.bb) && s.bb.length === 4 && s.bb.every(Number.isFinite);
// a saved session, or an instrument profile on its own
function loadSessionFile(text) {
  const o = JSON.parse(text);
  if (o.format?.startsWith('afm-view-profile')) { setProfile(sanitizeProfile(o), 'profile'); return; }
  if (!o.format?.startsWith('afm-view-session') || !o.state) throw new Error('not an AFM-view session or profile');
  const st = o.state, d = defaultState(), NULLABLE = ['calK', 'calS', 'calR', 'drive'];
  for (const k of SESSION_KEYS) {
    if (!(k in st) || k === 'mode' || k === 'mis') continue;
    if (k === 'profile') S.profile = sanitizeProfile(st.profile);
    else if (k === 'spec') { if (P.SPECIMENS[st.spec]) S.spec = st.spec; }
    else if (k === 'probe') { if (P.PROBES[st.probe]) S.probe = st.probe; }
    else if (k === 'strokes') S.strokes = Array.isArray(st.strokes) ? st.strokes.filter(okStroke).slice(0, 200) : [];
    else if (NULLABLE.includes(k)) { if (st[k] === null || Number.isFinite(st[k])) S[k] = st[k]; }
    else if (typeof st[k] === typeof d[k] && (typeof st[k] !== 'number' || Number.isFinite(st[k]))) S[k] = st[k];
  }
  if (O.MODES.includes(st.mode)) S.mode = st.mode;
  if (!(CHANNELS[S.mode] ?? []).some((c) => c[0] === S.chan)) S.chan = 'height';
  S.path = null;
  sim.invalidate('all'); refresh(); explain('loaded');
}
function exportData() {
  const data = collectData(sim, S);
  if (!Object.keys(data.arrays).length) return;
  download(new Blob([toNpz(data)], { type: 'application/zip' }), `afm-view-${S.mode}-${S.spec}-${stamp()}.npz`);
  explain('exported');
}

// ------------------------------------------------------------------ results panel: enlarge in place, or pop out into a separate window
let redraw = false;
function setExpanded(on) { document.body.classList.toggle('detBig', on); $('#btnExpand').setAttribute('aria-pressed', on); redraw = true; }
let pop = null;
function openPopout() {
  if (pop && !pop.closed) { pop.focus(); return; }
  pop = window.open('', 'afm-results', 'popup,width=1320,height=760');
  if (!pop) { setExpanded(true); return; } // pop-ups blocked: enlarge in place instead
  pop.document.title = 'Probing with a Tip · results';
  pop.document.body.innerHTML = `<style>
    html, body { margin: 0; height: 100%; background: #05070a; color: #e9edf2; font: 500 11px "IBM Plex Mono", ui-monospace, monospace; letter-spacing: 0.08em; text-transform: uppercase; }
    body { display: flex; flex-direction: column; padding: 12px; box-sizing: border-box; gap: 8px; }
    header { display: flex; gap: 16px; } header span:last-child { color: #8a94a3; margin-left: auto; }
    main { flex: 1; display: flex; gap: 12px; min-height: 0; }
    canvas { border-radius: 8px; background: #06080b; height: 100%; }
    #m { aspect-ratio: 1; max-width: 58%; } #s { flex: 1; min-width: 0; }
    @media (max-aspect-ratio: 4/3) { main { flex-direction: column; } #m { height: auto; width: 100%; max-width: none; } #s { height: 40%; flex: none; } }
  </style><header><span id="t1"></span><span id="t2"></span></header><main><canvas id="m"></canvas><canvas id="s"></canvas></main>`;
  // the same guard as in the page: narrow panels must never pass a negative arc radius
  const proto = pop.CanvasRenderingContext2D.prototype, arc = proto.arc;
  proto.arc = function (x, y, r, ...rest) { return arc.call(this, x, y, Math.max(0, r), ...rest); };
  pop.addEventListener('resize', () => (redraw = true));
  pop.addEventListener('keydown', (e) => { if (e.key === 'Escape') pop.close(); });
  $('#btnPopout').classList.add('on');
  redraw = true;
}
function drawPopout() {
  if (!pop) return;
  if (pop.closed) { pop = null; $('#btnPopout').classList.remove('on'); return; }
  const d = pop.document, m = d.getElementById('m'), sc = d.getElementById('s');
  if (!m) return;
  d.getElementById('t1').textContent = $('#detTitle').textContent;
  d.getElementById('t2').textContent = $('#secTitle').textContent;
  R2.draw(sim, S, m, sc);
}

// ------------------------------------------------------------------ wiring
function wire() {
  const nav = $('.modes');
  let grp = null;
  MODES.forEach(([m, name, sub, g], i) => {
    if (!grp || grp.dataset.g !== g) { grp = document.createElement('div'); grp.className = 'grp'; grp.dataset.g = g; grp.innerHTML = `<small>${g}</small><div></div>`; nav.appendChild(grp); }
    const b = document.createElement('button'); b.dataset.mode = m; b.title = `${sub} (key ${MODE_KEYS[i]})`; b.innerHTML = `${name}<kbd>${esc(MODE_KEYS[i])}</kbd>`;
    b.addEventListener('click', () => setMode(m)); grp.lastChild.appendChild(b);
  });
  document.querySelectorAll('.clarity button').forEach((b) => b.addEventListener('click', () => { S.clarity = b.dataset.v; sim.invalidate('clarity'); refresh(); explain('clarity'); }));
  $('#btnLabels').addEventListener('click', () => toggle('showLabels'));
  $('#btnFull').addEventListener('click', () => (document.fullscreenElement ? document.exitFullscreen() : document.documentElement.requestFullscreen?.()));
  $('#btnHelp').addEventListener('click', () => ($('#help').hidden = false));
  $('#infoMore').addEventListener('click', () => { infoOpen = !infoOpen; renderInfo(); });
  // the explanation panel grows up from the bottom: stop it below the hero, so the buttons under the title stay visible
  { const hero = $('.hero'), fitHero = () => document.documentElement.style.setProperty('--heroB', `${Math.round(hero.getBoundingClientRect().bottom)}px`);
    new ResizeObserver(fitHero).observe(hero); addEventListener('resize', fitHero); fitHero(); }
  if (SUPPORT.coffee) { $('#btnCoffee').href = SUPPORT.coffee; $('#btnCoffee').hidden = false; }
  for (const [id, url] of [['btnTem', LINKS.tem], ['btnSem', LINKS.sem], ['btnFib', LINKS.fib], ['temLink', LINKS.tem]]) { const a = document.getElementById(id); if (a) a.href = url; }
  $('#btnNews').addEventListener('click', openNews);
  $('#newsModal').addEventListener('click', (e) => { if (e.target.id === 'newsModal' || e.target.closest('.close')) $('#newsModal').hidden = true; });
  document.querySelectorAll('[data-fold]').forEach((b) => b.addEventListener('click', () => fold(b.dataset.fold)));
  for (const k of ['L', 'R']) if (store(`afm-fold${k}`) === '1') document.body.classList.add(`fold${k}`);
  $('#help').addEventListener('click', (e) => { if (e.target.id === 'help' || e.target.closest('.close')) $('#help').hidden = true; });
  $('#btnTrain').addEventListener('click', openTraining);
  $('#btnAcquire').addEventListener('click', acquireNow);
  $('#btnGallery').addEventListener('click', () => { $('#gallery').hidden = false; acq.render($('#gallery .gBody')); });
  $('#gallery').addEventListener('click', (e) => { if (e.target.id === 'gallery' || e.target.closest('.close')) $('#gallery').hidden = true; });
  $('#btnExpand').addEventListener('click', () => setExpanded(!document.body.classList.contains('detBig')));
  $('#btnPopout').addEventListener('click', openPopout);
  const readFile = (inp, fn, what) => inp.addEventListener('change', async (e) => { const f = e.target.files[0]; e.target.value = ''; if (!f) return; try { fn(await f.text()); } catch (err) { flashChange(`Could not ${what} ${esc(f.name)}`, esc(err.message)); } });
  readFile($('#fileSession'), loadSessionFile, 'load');
  readFile($('#fileReplay'), (t) => scn.loadReplay(t), 'replay');

  // AI mode: the command bar
  const bar = $('#cmdBar'), inp = $('#cmdInput'), hist = []; let hi = 0;
  setAI = (on) => {
    bar.hidden = !on;
    $('#btnAI').classList.toggle('on', on); $('#btnAI').setAttribute('aria-pressed', String(on));
    if (on) inp.focus(); else { inp.blur(); voice.escape(); }
  };
  $('#btnAI').addEventListener('click', () => setAI(bar.hidden));
  $('#cmdList').innerHTML = EXAMPLES.map((e) => `<option value="${esc(e)}"></option>`).join('');
  bar.addEventListener('submit', (e) => { e.preventDefault(); const v = inp.value.trim(); if (!v) return; hist.push(v); hi = hist.length; inp.value = ''; scn.recorder.noteSource('keyboard'); voice.handle(v, true); });
  inp.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowUp' && hist.length) { e.preventDefault(); hi = Math.max(0, hi - 1); inp.value = hist[hi]; }
    else if (e.key === 'ArrowDown' && hist.length) { e.preventDefault(); hi = Math.min(hist.length, hi + 1); inp.value = hist[hi] ?? ''; }
    else if (e.key === 'Escape') setAI(false);
  });
  const mic = $('#btnMic');
  mic.addEventListener('pointerdown', (e) => { e.preventDefault(); mic.setPointerCapture(e.pointerId); voice.start(); });
  for (const ev of ['pointerup', 'pointercancel']) mic.addEventListener(ev, () => voice.stop());

  // the scan image: drag to move the scan, scroll to change its size, click for the cursor (or a path point in lithography);
  // in set-up, drag the laser spot on the lever or the spot on the photodetector
  let drag = null;
  mainCv.addEventListener('pointerdown', (e) => {
    const r = mainCv.getBoundingClientRect();
    drag = { x: e.clientX, y: e.clientY, moved: false, r, lower: e.clientY - r.top > r.height * 0.45, k: [S.laserX, S.laserY, S.pdV, S.pdH] };
    try { mainCv.setPointerCapture(e.pointerId); } catch { /* a synthetic event has no pointer to capture */ }
  });
  mainCv.addEventListener('pointermove', (e) => {
    if (!drag) return;
    const dx = e.clientX - drag.x, dy = e.clientY - drag.y;
    if (!drag.moved && Math.hypot(dx, dy) < 4) return;
    drag.moved = true;
    if (S.mode === 'setup') {
      const sc = mainCv.width / drag.r.width, L = drag.lower ? R2.layout.quad : R2.layout.cam;
      if (!L) return;
      if (drag.lower) { O.setState(S, sim, 'pdH', drag.k[3] + (dx * sc) / (L.R * 0.9) / 1.2, 'laser'); O.setState(S, sim, 'pdV', drag.k[2] - (dy * sc) / (L.R * 0.9) / 1.2, 'laser'); }
      else { O.setState(S, sim, 'laserX', drag.k[0] + (dx * sc) / (L.Lw * 0.42), 'laser'); O.setState(S, sim, 'laserY', drag.k[1] + (dy * sc) / (L.wd * 3.2), 'laser'); }
      refresh();
    } else mainCv.style.transform = `translate(${dx}px, ${dy}px)`; // the scan moves when the drag ends: every move restarts the frame
  });
  const end = (e) => {
    if (!drag) return;
    const d = drag, r = d.r; drag = null;
    mainCv.style.transform = '';
    if (S.mode === 'setup') { if (d.moved) explain('laser'); return; }
    if (d.moved) {
      if (e.type === 'pointercancel') return;
      const sc = S.fov / r.width;
      moveStage(-(e.clientX - d.x) * sc, (e.clientY - d.y) * sc);
      refresh(); explain('stage');
      return;
    }
    const u = clamp((e.clientX - r.left) / r.width, 0, 1), v = clamp((e.clientY - r.top) / r.height, 0, 1);
    if (S.mode === 'litho') { S.path = [...(S.path ?? []), [+(S.cx + (u - 0.5) * S.fov).toFixed(5), +(S.cy + (0.5 - v) * S.fov).toFixed(5)]].slice(-200); sim.version++; return; }
    S.curU = u; S.curV = v; sim.version++;
  };
  mainCv.addEventListener('pointerup', end); mainCv.addEventListener('pointercancel', end);
  let wheelT = 0;
  mainCv.addEventListener('wheel', (e) => {
    if (S.mode === 'setup') return;
    e.preventDefault();
    const d = bound.find((b) => b.c.slider === 'fov'), lim = sliderDef(d.c);
    if (O.setState(S, sim, 'fov', clamp(S.fov * Math.pow(1.0015, e.deltaY), lim.min, lim.max), 'fov') === null) return;
    clearTimeout(wheelT); wheelT = setTimeout(() => { refresh(); explain('fov'); }, 120);
  }, { passive: false });
  secCv.addEventListener('pointerdown', (e) => {
    const L = R2.layout.tune;
    if (S.mode !== 'setup' || !L) return;
    const r = secCv.getBoundingClientRect(), sc = secCv.width / r.width, x = (e.clientX - r.left) * sc, y = (e.clientY - r.top) * sc;
    if (y > L.y1 || x < L.x0 || x > L.x0 + L.w) return;
    set('drive', L.f0 + ((x - L.x0) / L.w) * (L.f1 - L.f0));
  });
  window.addEventListener('keydown', (e) => {
    if (['INPUT', 'TEXTAREA', 'SELECT'].includes(e.target.tagName) || e.target.isContentEditable || e.metaKey || e.ctrlKey || e.altKey) return;
    const i = MODE_KEYS.indexOf(e.key), k = e.key.toLowerCase();
    if (e.key.length === 1 && i >= 0 && e.key !== '/') setMode(O.MODES[i]);
    else if (e.key === ' ') { e.preventDefault(); action('pause'); }
    else if (k === 'l') toggle('showLabels');
    else if (k === 'h') toggle('showHood');
    else if (k === 'n') setAutoNarrate(!autoNarrate);
    else if (e.key === '[') fold('L');
    else if (e.key === ']') fold('R');
    else if (k === 'r') scene.resetView();
    else if (k === 'c') { S.clarity = S.clarity === 'edu' ? 'real' : 'edu'; sim.invalidate('clarity'); refresh(); explain('clarity'); }
    else if (k === 'i') acquireNow();
    else if (k === 't') openTraining();
    else if (k === 'p') { e.preventDefault(); ide.toggle(); } // no stray "p" in the editor it focuses
    else if (k === 'x') setExpanded(!document.body.classList.contains('detBig'));
    else if (k === 'm' && !e.repeat) voice.start();
    else if (e.key === '/') { e.preventDefault(); setAI(true); }
    else if (e.key === 'Enter' && S.mode === 'litho' && S.path?.length > 1) writePath();
    else if (e.key === 'Escape') {
      $('#help').hidden = true; $('#newsModal').hidden = true; $('#gallery').hidden = true; closeComponent(); setExpanded(false); setAI(false); if (scene.tour) scene.stopTour();
      if (S.path) { S.path = null; sim.version++; }
      if (agent.connected || agent.status === 'connecting') { agent.disconnect(); voice.flash('<b>Agent disconnected</b><p>Press Connect agent (Controls → Voice and agent) to reconnect.</p>', 3500); }
    }
  });
  window.addEventListener('keyup', (e) => { if ((e.key === 'm' || e.key === 'M') && !['INPUT', 'TEXTAREA', 'SELECT'].includes(e.target.tagName)) voice.stop(); });
  window.addEventListener('resize', resize);
}
// collapse the explanation (L) or the controls (R) to a tab at the screen edge, giving the instrument more room
function fold(side, on = !document.body.classList.contains(`fold${side}`)) {
  document.body.classList.toggle(`fold${side}`, on);
  store(`afm-fold${side}`, on ? '1' : '0');
  resize();
}
// news: the mailing list shared by the exhibits
function openNews() {
  $('#newsBody').innerHTML = `<p>New modes, training tasks and specimens for AFM-view and its siblings (TEM-view, SEM-view, FIB-view): get an email when they ship.</p>
    ${SUPPORT.subscribe ? `<form id="newsForm" class="newsform" novalidate>
      <label>Name<input name="name" autocomplete="name" required maxlength="100"></label>
      <label>Email<input type="email" name="email" placeholder="you@example.org" autocomplete="email" required></label>
      <label><span>Institution <small>(optional)</small></span><input name="institution" autocomplete="organization" maxlength="160"></label>
      <fieldset><legend>I am a</legend>${['student', 'staff', 'faculty', 'hobbyist'].map((r) => `<label class="role"><input type="radio" name="role" value="${r}" required>${r[0].toUpperCase() + r.slice(1)}</label>`).join('')}</fieldset>
      <input type="text" name="website" tabindex="-1" autocomplete="off" class="hp" aria-hidden="true">
      <button class="btn primary" type="submit">Subscribe</button>
    </form><p class="muted" id="newsMsg">Only used for news about these exhibits, a few emails a year. Reply to any of them to unsubscribe.</p>` : ''}
    <p class="muted">Or follow the release notes on <a href="${LINKS.repo}/releases" target="_blank" rel="noopener">GitHub</a>.</p>`;
  $('#newsModal').hidden = false;
  const f = $('#newsForm');
  if (!f) return;
  f.name.focus();
  f.addEventListener('submit', async (e) => {
    e.preventDefault();
    const msg = $('#newsMsg'), btn = f.querySelector('button[type=submit]'), email = f.email.value.trim(), name = f.name.value.trim(), role = f.role.value;
    const bad = (text, el) => { msg.textContent = text; msg.className = 'err'; el?.focus(); };
    if (!name) return bad('Please enter your name.', f.name);
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) return bad('Please enter a valid email address.', f.email);
    if (!role) return bad('Please choose student, staff, faculty or hobbyist.', f.querySelector('[name=role]'));
    btn.disabled = true; btn.textContent = 'Subscribing…';
    try {
      const r = await fetch(SUPPORT.subscribe, { method: 'POST', headers: { 'content-type': 'text/plain' }, body: JSON.stringify({ email, name, institution: f.institution.value.trim(), role, website: f.website.value, source: 'afm-view' }) });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(j.detail || `error ${r.status}`);
      $('#newsBody').innerHTML = `<p class="thanks"><b>Thanks for subscribing${j.already ? '' : `, ${esc(name.split(' ')[0])}`}!</b></p><p>${j.already ? 'This address is already on the list' : 'News will go to'} <b>${esc(email)}</b>.</p>`;
    } catch (err) {
      msg.textContent = `Could not subscribe: ${err.message}. Please try again later.`; msg.className = 'err';
      btn.disabled = false; btn.textContent = 'Subscribe';
    }
  });
}
let lastBottom = 0;
function resize() {
  const w = innerWidth, h = innerHeight, wide = w >= 1100;
  if (document.body.classList.contains('stacked') === wide) { document.body.classList.toggle('stacked', !wide); if (bound.length) refresh(); }
  if (wide) {
    const L = $('.explain').getBoundingClientRect(), Rr = $('.controls').getBoundingClientRect(), D = $('.detector').getBoundingClientRect(), bc = document.body.classList;
    const off = { left: bc.contains('foldL') ? 0 : L.right, right: bc.contains('foldR') ? 0 : w - Rr.left, bottom: bc.contains('detBig') ? lastBottom : h - D.top + 10, top: 70 };
    lastBottom = off.bottom;
    scene.resize(w, h, off);
  } else { const g = $('#gl').getBoundingClientRect(); scene.resize(g.width, g.height, { left: 0, right: 0, bottom: 0, top: 0 }); }
  redraw = true;
}

// ------------------------------------------------------------------ loop
let last = performance.now(), lastDraw = 0, lastVer = -1, lastSlow = 0, frames = 0, fpsT = 0, fps = 0;
function frame(now) {
  const dt = Math.min(0.05, (now - last) / 1000);
  last = now;
  try {
    scn.tick();
    if (!ide.running) sim.update(dt);
    // set-up mode is live (noise on the meters); the scan modes redraw when a line has been added
    if ((sim.version !== lastVer && now - lastDraw > (S.mode === 'setup' ? 90 : 30)) || redraw) {
      redraw = false;
      drawPopout(); // first, so the page's own canvases leave R2.layout set for their clicks
      R2.draw(sim, S, mainCv, secCv);
      lastVer = sim.version; lastDraw = now;
      if (S.mode !== 'setup' && sim.ch) { scene.specTex.image = mainCv; scene.specTex.needsUpdate = true; }
    }
    scene.update(dt, S, sim);
  } catch (err) { console.error(err); }
  frames++;
  if (now - fpsT > 1000) { fps = Math.round((frames * 1000) / (now - fpsT)); frames = 0; fpsT = now; }
  if (now - lastSlow > 300) {
    lastSlow = now; updateTable(); renderInfo();
    $('#status').textContent = `· ${fps} fps`;
  }
  requestAnimationFrame(frame);
}

build(); wire(); resize(); refresh(); explain('spec');
requestAnimationFrame(() => { resize(); requestAnimationFrame(frame); });
window.__afm = { S, sim, scene, scn, voice, agent, runOp, scriptCore, acq, draw: () => R2.draw(sim, S, mainCv, secCv) };
// deep links: ?train=<task id> opens that training task; ?script=<example> opens the Python IDE with that example
{
  const q = new URLSearchParams(location.search), id = q.get('train');
  if (id && SCENARIOS[id]) setTimeout(() => scn.start(id), 600);
  if (q.has('script')) { const ex = q.get('script'); setTimeout(() => { ide.toggle(true); if (ex && /^[a-z0-9_]+$/.test(ex)) ide.loadExample(`${ex}.py`); }, 800); }
}
