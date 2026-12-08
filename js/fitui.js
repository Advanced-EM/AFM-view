// Measured scans (browser only): load scans from the instrument, fit the twin's feedback loop to them, scan the
// measured surface in the twin, and look for faster settings. The work is in measured.js and calibrate.js.
// Copyright © 2026 Roberto dos Reis. All rights reserved.
import { readMeasured, describeScan, twinState, useAsSpecimen, surfaceOf } from './measured.js';
import { calibrate, optimise } from './calibrate.js';

let ctx = null, items = [], cal = null; // items: { scan, fit, opt, error }
const $ = (s) => document.querySelector(s);
const esc = (t) => String(t).replace(/[<>&"]/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;' })[c]);
const fx = (v, d = 3) => (Number.isFinite(v) ? String(+v.toPrecision(d)) : '–');
const later = (f) => new Promise((res) => setTimeout(() => res(f()), 30)); // let the page show "working" first
const COL = { mt: '#e8edf3', mr: '#8b95a1', tt: '#5ad1ff', tr: '#ffaa5a' };

export function openMeasured(c) {
  ctx = c;
  const m = $('#measured');
  m.hidden = false;
  if (!m.dataset.wired) {
    m.dataset.wired = '1';
    m.addEventListener('click', (e) => { if (e.target === m || e.target.closest('.close')) m.hidden = true; });
    window.addEventListener('keydown', (e) => { if (e.key === 'Escape') m.hidden = true; });
    $('#fileMeasured').addEventListener('change', async (e) => { const fs = [...e.target.files]; e.target.value = ''; await load(fs); });
  }
  render();
}
// a frame taken through Connections can be handed straight in
export async function addMeasured(buf, name) { try { items.push({ scan: readMeasured(buf, name) }); } catch (e) { items.push({ error: e.message, name }); } await refit(); }

async function load(files) {
  for (const f of files) { try { items.push({ scan: readMeasured(await f.arrayBuffer(), f.name) }); } catch (e) { items.push({ error: e.message, name: f.name }); } }
  await refit();
}
async function refit() {
  const good = items.filter((i) => i.scan);
  status(good.length ? `Fitting ${good.length} scan${good.length > 1 ? 's' : ''}…` : '');
  render();
  if (!good.length) { cal = null; return; }
  try { cal = await later(() => calibrate(good.map((i) => i.scan), ctx.S.profile)); good.forEach((i, k) => { i.fit = cal.fits[k]; i.opt = null; }); status(''); }
  catch (e) { cal = null; status(`The fit failed: ${e.message}`); }
  render();
}
let note = '';
function status(t) { note = t; const el = $('#measured .msStatus'); if (el) el.textContent = t; }

function render() {
  const body = $('#measured .cnBody');
  if (!body) return;
  body.innerHTML = `<p class="eyebrow">Digital twin</p><h2>Measured <em>scans</em></h2>
    <p>Load scans taken on the instrument: NanoScope images (<code>.spm</code>, <code>.000</code>…) or AFM-view data (<code>.npz</code>). The twin scans the surface under each one at the settings it was taken with,
    and its feedback <b>gain scale</b> is fitted until its trace − retrace difference matches the measured one. The calibrated twin can then look for <b>faster settings</b> on that surface.</p>
    <div class="crow"><button class="btn" id="msPick">Choose files…</button> <button class="btn" id="msClear"${items.length ? '' : ' hidden'}>Clear</button> <span class="muted msStatus">${esc(note)}</span></div>
    <div class="msList">${items.map(card).join('')}</div>${calCard()}
    <p class="muted">Best: the height in both trace and retrace, with the error channel, on an area with some relief, scanned fast enough that trace and retrace visibly differ. Files stay in this browser.</p>`;
  $('#msPick').onclick = () => $('#fileMeasured').click();
  $('#msClear').onclick = () => { items = []; cal = null; status(''); render(); };
  items.forEach((it, i) => { if (it.scan) wire(it, i); });
  const ap = $('#msApply'); if (ap) ap.onclick = () => { ctx.setProfile(structuredClone(cal.profile)); status('The instrument profile now holds the fitted gain scale and height noise.'); render(); };
  const ex = $('#msExport'); if (ex) ex.onclick = () => ctx.download(new Blob([JSON.stringify(cal.profile, null, 1)], { type: 'application/json' }), 'afm-view-profile-calibrated.json');
}

function calCard() {
  if (!cal) return '';
  const g = cal.gain, open = cal.range?.[1] === Infinity, same = ctx.S.profile.gain === cal.profile.gain && ctx.S.profile.zNoise === cal.profile.zNoise;
  return `<section class="cnCard"><header><b>Calibration</b> <span class="muted">${cal.fits.length} scan${cal.fits.length > 1 ? 's' : ''}</span></header>
    <p>Gain scale: <b>${g ? `${fx(cal.profile.gain, 4)}${open ? ' or more' : ''}</b> <span class="muted">(fits about as well from ${fx(cal.range[0])}${open ? ' upward' : ` to ${fx(cal.range[1])}`}; now ${fx(ctx.S.profile.gain ?? 1, 4)})</span>` : 'not fitted</b>'}.
    One unit of the instrument's integral or proportional gain is worth this many of the twin's.</p>
    <p>Height noise: <b>${cal.zNoise ? `${fx(cal.profile.zNoise * 1000)} pm RMS` : 'not fitted'}</b> <span class="muted">(now ${fx((ctx.S.profile.zNoise ?? 0) * 1000)} pm)</span></p>
    ${cal.notes.map((n) => `<p class="warn">${esc(n[0].toUpperCase() + n.slice(1))}.</p>`).join('')}
    <div class="crow"><button class="btn" id="msApply"${g || cal.zNoise ? '' : ' disabled'}>${same ? 'Applied ✓' : 'Apply to the instrument profile'}</button> <button class="btn" id="msExport">Export this profile</button></div></section>`;
}

function card(it, i) {
  if (it.error) return `<section class="cnCard"><header><b>${esc(it.name)}</b></header><p class="warn">Not read: ${esc(it.error)}.</p></section>`;
  const s = it.scan, f = it.fit;
  const dirs = (c) => [c.trace && 'trace', c.retrace && 'retrace'].filter(Boolean).join(' + ');
  let fit = '<p class="muted">Fitting…</p>';
  if (f) {
    fit = (f.gain ? `<p>Gain scale <b>${fx(f.gain)}${f.bounded === 'below' ? ' or more' : ''}</b> <span class="muted">(${f.method === 'loop' ? 'from the height and the error signal' : 'from trace − retrace'}; ${fx(f.range[0])}${f.bounded === 'below' ? ' upward' : `–${fx(f.range[1])}`})</span>` : '<p><b>No gain scale</b> from this scan')
      + (f.explained ? ` · the twin reproduces <b>${Math.round(Math.max(0, f.explained.after) * 100)} %</b> of the measured trace − retrace difference <span class="muted">(${Math.round(Math.max(0, f.explained.before) * 100)} % before)</span>` : '')
      + ` · noise ${fx(f.noise * 1000)} pm${f.noiseIsUpperBound ? ' at most' : ''}` + (f.loop && !f.loop.weak && f.method !== 'loop' ? ` · <span class="muted">the loop's own estimate: ${fx(f.loop.gain)}</span>` : '') + '</p>'
      + [...f.assumed.map((a) => `Assumed: ${a}`), ...f.notes].map((n) => `<p class="warn">${esc(n[0].toUpperCase() + n.slice(1))}.</p>`).join('')
      + (f.line ? `<figure class="cnFig"><canvas class="cnPlot" id="msPlot${i}" width="720" height="230"></canvas><figcaption>Line ${f.line.line + 1}: measured <span style="color:${COL.mt}">trace</span> and <span style="color:${COL.mr}">retrace</span>; twin at the fitted gain scale, <span style="color:${COL.tt}">trace</span> and <span style="color:${COL.tr}">retrace</span>. Trace − retrace over the fitted lines: measured ${fx(f.gap.measured)} nm, twin ${fx(f.gap.after)} nm (${fx(f.gap.before)} nm before).</figcaption></figure>` : '');
  }
  const o = it.opt;
  const table = !o ? '' : o.working ? '<p class="muted">Searching the scan rates…</p>' : `<table class="cnTable"><tr><th>rate (Hz)</th><th>integral</th><th>proportional</th><th>error (nm RMS)</th><th>frame (s)</th><th></th></tr>
      <tr><td>${fx(o.baseline.rate)}</td><td>${fx(o.baseline.igain)}</td><td>${fx(o.baseline.pgain)}</td><td>${fx(o.baseline.error)}</td><td>${Math.round(o.baseline.frame_s)}</td><td>as taken</td></tr>
      ${o.table.map((r) => `<tr class="${r === o.best ? 'diff' : ''}"><td>${fx(r.rate)}</td><td>${fx(r.igain)}</td><td>${fx(r.pgain)}</td><td>${fx(r.error)}</td><td>${Math.round(r.frame_s)}</td><td>${r === o.best ? 'recommended' : !r.stable ? 'the loop oscillates' : r.lost ? 'the tip loses the surface' : r.ok ? '' : 'outside the tolerance'}</td></tr>`).join('')}</table>
      <p>${o.best ? `Recommended: <b>${fx(o.best.rate)} Hz</b> with gains <b>${fx(o.best.igain)} / ${fx(o.best.pgain)}</b>: ${o.speedup >= 1.05 ? `${fx(o.speedup, 2)}× faster` : 'no faster than the scan as taken'}, with the height within ${fx(o.tolerance)} nm RMS of the surface.` : `No setting keeps the height within ${fx(o.tolerance)} nm RMS.`}
      <span class="muted">A prediction of the twin: on the instrument, approach these gains from below and compare trace with retrace.</span></p>
      ${o.best ? `<div class="crow"><button class="btn msUse">Use these settings in the twin</button></div>` : ''}`;
  return `<section class="cnCard" id="ms${i}"><header><b>${esc(s.name)}</b> <span class="muted">${esc(s.source)} · ${esc(describeScan(s))}</span></header>
    <p class="muted">Height: ${esc(s.height.name ?? '')} (${dirs(s.height)})${s.error.name ? ` · error: ${esc(s.error.name)} (${dirs(s.error)}, ${esc(s.error.unit ?? '?')})` : ' · no error channel'}</p>
    <details class="cnAdd"><summary>What was read from the file</summary><table class="cnTable"><tr><th>setting</th><th>value</th><th>header line</th></tr>${s.read.map((r) => `<tr><td>${esc(r.what)}</td><td>${esc(typeof r.value === 'number' ? fx(r.value, 5) : r.value)} ${esc(r.unit)}</td><td>${esc(r.key)}</td></tr>`).join('')}</table>
    <div class="crow"><label>Integral gain <input class="msI" type="number" step="any" value="${s.igain ?? ''}" style="width:5.5em"></label> <label>Proportional gain <input class="msP" type="number" step="any" value="${s.pgain ?? ''}" style="width:5.5em"></label> <button class="btn msRefit">Fit again</button></div>
    <p class="muted">If a gain is missing or wrong here, the file holds it under a name this reader does not know: enter it as the instrument showed it.</p></details>
    ${fit}
    <div class="crow"><button class="btn msScan"${f ? '' : ' disabled'}>Scan this surface in the twin</button> <button class="btn msOpt"${f && cal?.gain ? '' : ' disabled'}>Find faster settings</button>
    <label title="How far the height may be from the surface. Empty: no worse than this scan as taken.">Tolerance <input class="msTol" type="number" step="any" min="0" placeholder="as taken" style="width:6em"> nm RMS</label></div>
    ${table}</section>`;
}

function wire(it, i) {
  const el = $(`#ms${i}`), f = it.fit;
  if (!el) return;
  if (f?.line) plot($(`#msPlot${i}`), [f.line.measured.t, f.line.measured.r, f.line.after.t, f.line.after.r], [COL.mt, COL.mr, COL.tt, COL.tr]);
  el.querySelector('.msRefit').onclick = () => { const a = +el.querySelector('.msI').value, b = +el.querySelector('.msP').value; if (a > 0) it.scan.igain = a; if (b >= 0 && el.querySelector('.msP').value !== '') it.scan.pgain = b; refit(); };
  el.querySelector('.msScan').onclick = () => { toTwin(it); status(`The twin is scanning the surface under ${it.scan.name}, at the settings it was taken with.`); $('#measured').hidden = true; };
  el.querySelector('.msOpt').onclick = async () => {
    const tol = +el.querySelector('.msTol').value || null, prof = cal.profile;
    it.opt = { working: true }; render();
    try { it.opt = await later(() => optimise(it.scan, prof, { surf: f.surf, tolerance: tol })); } catch (e) { it.opt = null; status(`The search failed: ${e.message}`); }
    render();
  };
  const use = el.querySelector('.msUse');
  if (use) use.onclick = () => { toTwin(it, it.opt.best); status(`The twin now scans at ${fx(it.opt.best.rate)} Hz with gains ${fx(it.opt.best.igain)} / ${fx(it.opt.best.pgain)}.`); $('#measured').hidden = true; };
}

// put the exhibit's twin on the measured surface, at the scan's settings (or at the recommended ones)
function toTwin(it, set = null) {
  const { state } = twinState(it.scan), run = ctx.runOp;
  if (ctx.locked()) { ctx.notify('A training task is running: finish or leave it first.'); return; }
  useAsSpecimen(it.scan, it.fit?.surf ?? surfaceOf(it.scan));
  run({ op: 'mode', v: state.mode }); run({ op: 'probe', v: state.probe });
  run({ op: 'spec', v: 'measured' });
  for (const k of ['px', 'rate', 'igain', 'pgain', 'a0', 'rsp', 'setF', 'pfFreq']) if (state[k] !== undefined) run({ op: 'set', k, v: state[k] });
  if (set) for (const k of ['rate', 'igain', 'pgain']) run({ op: 'set', k, v: set[k] });
  run({ op: 'set', k: 'clarity', v: 'real' });
  ctx.notify(`The surface under ${it.scan.name} is on the stage${set ? ', at the recommended settings' : ''}.`);
}

function plot(cv, ys, colors) {
  const g = cv.getContext('2d'), w = cv.width, h = cv.height, n = ys[0].length;
  let y0 = Infinity, y1 = -Infinity;
  // each curve about its own median, so a constant offset between instrument and twin does not hide the shape
  const zs = ys.map((y) => { const s = Float32Array.from(y).sort(), m = s[s.length >> 1]; return Array.from(y, (v) => v - m); });
  for (const z of zs) for (const v of z) { if (v < y0) y0 = v; if (v > y1) y1 = v; }
  g.fillStyle = '#06080b'; g.fillRect(0, 0, w, h);
  zs.forEach((z, k) => {
    g.strokeStyle = colors[k]; g.lineWidth = k < 2 ? 2.4 : 1.4; g.beginPath();
    for (let i = 0; i < n; i++) { const px = 8 + (i / (n - 1)) * (w - 16), py = h - 8 - ((z[i] - y0) / (y1 - y0 || 1)) * (h - 16); if (i) g.lineTo(px, py); else g.moveTo(px, py); }
    g.stroke();
  });
  g.fillStyle = '#8b95a1'; g.font = '12px ui-monospace, monospace'; g.fillText(`${fx(y1 - y0)} nm`, 10, 16);
}
