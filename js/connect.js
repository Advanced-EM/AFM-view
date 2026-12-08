// Connections (afmview-connect/1): the twin talks to real instruments through small local services
// (tools/connect: `afmview-connect serve --adapter …`). A connector describes itself (the modes it runs, the
// controls it reads and writes with its limits). The twin can mirror the instrument (read-only), send it settings
// (refused outside its limits), have it scan, and compare the frame with its own prediction. Driving needs the
// pairing token printed in the connector's terminal; Stop (withdraw the tip, abort) always works.
import { CONNECT } from './config.js';
import { readNpy } from './npy.js';
import { LUT } from './render2d.js';
import { flatten } from './export.js';
import { MODES, MODE_NAME, LIFT, fbOf } from './modes.js';

export const CONNECT_FORMAT = 'afmview-connect/1';
const BIAS = ['cafm', 'scm', 'ssrm', 'efm'], AC = ['scm', 'pfm', 'kpfm'];
const isNum = (v) => typeof v === 'number' && isFinite(v);

// the twin's state in protocol units. The cantilever tune (drive frequency, free amplitude) and the probe
// calibration are not sent: they belong to the lever that is on the instrument.
export function toConnect(S) {
  const fb = fbOf(S), o = { mode: S.mode, engaged: !S.paused, scan_size_um: S.fov, scan_rate_Hz: S.rate, samples_per_line: S.px,
    offset_x_um: S.cx, offset_y_um: S.cy, integral_gain: S.igain, proportional_gain: S.pgain };
  if (fb === 'contact' || fb === 'pft') o.force_setpoint_nN = S.setF;
  if (fb === 'tap') o.amplitude_setpoint_nm = S.a0 * S.rsp;
  if (LIFT.includes(S.mode)) o.lift_height_nm = S.lift;
  if (BIAS.includes(S.mode)) o.sample_bias_V = S.bias;
  if (AC.includes(S.mode)) o.ac_bias_V = S.vac;
  return o;
}

// the operations that bring the twin to the instrument's state: the mode first, then the settings, engage last
export function toTwin(st, S) {
  const ops = [], mode = MODES.includes(st.mode) && st.mode !== 'setup' && st.mode !== 'litho' ? st.mode : S.mode;
  const fb = fbOf({ mode, cafmFb: S.cafmFb }), set = (k, v) => { if (isNum(v)) ops.push({ op: 'set', k, v }); };
  if (mode !== S.mode) ops.push({ op: 'mode', v: mode });
  set('fov', st.scan_size_um); set('rate', st.scan_rate_Hz); set('px', st.samples_per_line);
  if (isNum(st.offset_x_um) && isNum(st.offset_y_um)) ops.push({ op: 'stageTo', x: st.offset_x_um, y: st.offset_y_um });
  set('igain', st.integral_gain); set('pgain', st.proportional_gain);
  if (fb === 'contact' || fb === 'pft') set('setF', st.force_setpoint_nN);
  if (fb === 'tap') {
    set('a0', st.free_amplitude_nm);
    const a0 = isNum(st.free_amplitude_nm) ? st.free_amplitude_nm : S.a0;
    if (isNum(st.amplitude_setpoint_nm) && a0 > 0) set('rsp', st.amplitude_setpoint_nm / a0);
  }
  if (LIFT.includes(mode)) set('lift', st.lift_height_nm);
  if (BIAS.includes(mode)) set('bias', st.sample_bias_V);
  if (AC.includes(mode)) set('vac', st.ac_bias_V);
  if (typeof st.engaged === 'boolean') ops.push({ op: 'engage', v: st.engaged });
  return ops;
}

const same = (c, a, b) => (c.kind === 'number' ? Math.abs(a - b) <= 1e-6 * Math.max(1, Math.abs(a), Math.abs(b)) : String(a) === String(b));

// the settings worth sending to an instrument: those it can write, that differ, that it has in its present mode,
// and that are within its limits
export function plan(desc, inst, exh) {
  const send = {}, skip = [];
  for (const [k, c] of Object.entries(desc.controls)) {
    if (!c.writable || exh[k] === undefined) continue;
    const v = exh[k], cur = inst[k];
    if (cur === undefined && k !== 'mode' && k !== 'engaged') continue; // not a setting of the instrument's present mode
    if (cur !== undefined && same(c, v, cur)) continue;
    if (c.kind === 'choice' && c.choices && !c.choices.includes(String(v))) { skip.push([k, `${v} is not available (${c.choices.join(', ')})`]); continue; }
    if (c.kind === 'number' && ((c.min !== undefined && v < c.min) || (c.max !== undefined && v > c.max))) { skip.push([k, `${fmt(v)} is outside ${c.min ?? '−∞'}…${c.max ?? '∞'} ${c.unit}`]); continue; }
    if (c.kind === 'number' && c.max_step !== undefined && cur !== undefined && Math.abs(v - cur) > c.max_step) { skip.push([k, `a ${fmt(Math.abs(v - cur))} ${c.unit} step; the instrument allows ${c.max_step} ${c.unit} at a time`]); continue; }
    send[k] = c.kind === 'choice' ? String(v) : v;
  }
  if (inst.engaged && send.engaged !== false) {
    for (const k of Object.keys(send)) if (desc.controls[k].withdrawn_only) { skip.push([k, 'only while the tip is withdrawn']); delete send[k]; }
  }
  return { send, skip };
}

export function unzip(buf) {
  const u8 = new Uint8Array(buf), dv = new DataView(buf), out = {};
  let p = 0;
  while (p + 30 <= u8.length && dv.getUint32(p, true) === 0x04034b50) {
    const method = dv.getUint16(p + 8, true), size = dv.getUint32(p + 18, true), nlen = dv.getUint16(p + 26, true), xlen = dv.getUint16(p + 28, true);
    const name = new TextDecoder().decode(u8.slice(p + 30, p + 30 + nlen)), start = p + 30 + nlen + xlen;
    if (method !== 0) throw new Error('compressed .npz entries are not supported');
    out[name] = buf.slice(start, start + size);
    p = start + size;
  }
  return out;
}

// RMS of trace − retrace over the lines that exist: how well the loop followed the surface
export function traceGap(tr, re, n, have = null) {
  let s = 0, m = 0;
  for (let j = 0; j < n; j++) { if (have && !have[j]) continue; for (let i = 0; i < n; i++) { const d = tr[j * n + i] - re[j * n + i]; s += d * d; m++; } }
  return m ? Math.sqrt(s / m) : NaN;
}

// ------------------------------------------------------------------ the dialog (browser only)
let ctx = null, found = [], link = null; // link: the twin mirroring an instrument, or an instrument following the twin
const $ = (s) => document.querySelector(s);
const esc = (t) => String(t).replace(/[<>&"]/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;' })[c]);
const fmt = (v) => (typeof v === 'number' ? (Math.abs(v) >= 100 ? v.toFixed(0) : +v.toFixed(3)) + '' : v === undefined || v === null ? '' : String(v));
const store = { get: (k) => { try { return sessionStorage.getItem(k); } catch { return null; } }, set: (k, v) => { try { sessionStorage.setItem(k, v); } catch { /* private mode */ } } };
const extra = () => { try { return JSON.parse(localStorage.getItem('afm-connectUrls') || '[]'); } catch { return []; } };
const WHAT = { frame: 'Scan a frame', force_curve: 'Force curve', tune: 'Cantilever tune' };

async function call(url, path, body) {
  const r = await fetch(url + path, body === undefined ? { signal: AbortSignal.timeout(8000) } : { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const j = r.headers.get('content-type')?.includes('json') ? await r.json() : await r.arrayBuffer();
  if (!r.ok) throw new Error(j.error || `HTTP ${r.status}`);
  return j;
}

async function discover() {
  const urls = [...new Set([...CONNECT.urls, ...extra()])];
  const res = await Promise.all(urls.map(async (url) => { try { const d = await call(url, '/describe'); return d.format === CONNECT_FORMAT ? { url, d } : null; } catch { return null; } }));
  return res.filter(Boolean);
}

export function openConnect(c) {
  ctx = c;
  const m = $('#connect');
  m.hidden = false;
  if (!m.dataset.wired) {
    m.dataset.wired = 1;
    m.addEventListener('click', (e) => { if (e.target === m || e.target.closest('.close')) m.hidden = true; });
    window.addEventListener('keydown', (e) => { if (e.key === 'Escape') m.hidden = true; });
    $('#linkPill')?.addEventListener('click', () => stopLink('Stopped.'));
  }
  render();
}

async function render() {
  const body = $('#connect .cnBody');
  body.innerHTML = `<p class="eyebrow">Digital twin</p><h2>Connect <em>an instrument</em></h2>
    <p>A real AFM joins the twin through a small local service at the instrument (<code>afmview-connect serve</code>).
    The twin can <b>mirror</b> it (read-only), <b>send</b> it these settings within the limits its owner set, have it <b>scan</b>, and compare the frame with its own prediction.</p>
    <p class="cnStatus muted">Looking for connectors on this computer…</p><div class="cnList"></div>
    <details class="cnAdd"><summary>Add an address</summary><div class="crow"><input id="cnUrl" placeholder="http://127.0.0.1:8802"><button class="btn" id="cnAddBtn">Add</button></div></details>`;
  $('#cnAddBtn').onclick = () => { const u = $('#cnUrl').value.trim().replace(/\/$/, ''); if (/^https?:\/\/(127\.0\.0\.1|localhost|\[::1\])(:\d+)?$/.test(u)) { localStorage.setItem('afm-connectUrls', JSON.stringify([...new Set([...extra(), u])])); render(); } else $('#cnUrl').value = 'only this computer (127.0.0.1 or localhost)'; };
  found = await discover();
  if (!$('#connect .cnStatus')) return;
  $('#connect .cnStatus').innerHTML = found.length ? `${found.length} connector${found.length > 1 ? 's' : ''} found.` : 'None found. Start one at the instrument, for example <code>afmview-connect serve --adapter mock</code> (a test AFM with no hardware), then reopen this window.';
  $('#connect .cnList').innerHTML = found.map((f, i) => card(f, i)).join('');
  found.forEach((f, i) => wire(f, $(`#cn${i}`)));
}

function card({ url, d }, i) {
  const mode = ctx.S.mode, ok = d.modes.includes(mode), can = Object.values(d.controls).some((c) => c.writable), acq = d.acquisitions.includes('acquire');
  const on = link?.url === url ? link.kind : null;
  return `<section class="cnCard inst" id="cn${i}">
    <header><b>${esc(d.name)}</b> <span class="muted">${esc(d.kind)}${d.version ? ` · ${esc(d.version)}` : ''} · ${esc(url)}</span>
    <button class="btn cnStop" title="Withdraw the tip and abort the scan: always allowed">■ Stop</button></header>
    <p class="muted">Modes: ${d.modes.map((m) => MODE_NAME[m] ?? m).join(', ')}${can ? '' : ' · <b>read-only</b>: nothing on it can be changed from here'}${d.notes && d.notes !== 'read-only' ? ` · ${esc(d.notes)}` : ''}</p>
    <div class="crow"><button class="btn cnRead">Read instrument</button><label class="cnMirror"><input type="checkbox" ${on === 'mirror' ? 'checked' : ''}> Twin follows the instrument</label></div>
    ${can || acq ? `<div class="crow"><label>Pairing token <input class="cnTok" size="10" value="${esc(store.get('tok:' + url) ?? '')}" placeholder="from its terminal"></label>
      ${can ? `<button class="btn cnSend">Send settings…</button><label class="cnFollow"><input type="checkbox" ${on === 'follow' ? 'checked' : ''}> Instrument follows the twin</label>` : ''}</div>` : ''}
    ${acq ? `<div class="crow">${d.what.map((w) => `<button class="btn cnAcq" data-what="${esc(w)}" ${ok ? '' : 'disabled'}>${WHAT[w] ?? esc(w)}</button>`).join('')}${ok ? '' : `<span class="muted">not available in ${esc(MODE_NAME[mode] ?? mode)}</span>`}</div>` : ''}
    <div class="cnOut"></div></section>`;
}

function wire(f, el) {
  const { url, d } = f, out = el.querySelector('.cnOut'), say = (h) => (out.innerHTML = h);
  const tok = () => { const t = el.querySelector('.cnTok')?.value.trim() ?? ''; store.set('tok:' + url, t); return t; };
  const fail = (e) => say(`<p class="warn">${esc(e.message || e)}</p>`);
  el.querySelector('.cnStop').addEventListener('click', async () => { stopLink(); try { await call(url, '/stop', {}); say('<p class="warn">Stopped: tip withdrawn, running scan aborted.</p>'); } catch (e) { fail(e); } });
  el.querySelector('.cnRead').addEventListener('click', async () => {
    try {
      const { state } = await call(url, '/state');
      say(`${table(d, state, toConnect(ctx.S))}<div class="crow"><button class="btn cnCopy">Copy to the twin</button><span class="muted">sets the twin to what the instrument reports; nothing is sent</span></div>`);
      out.querySelector('.cnCopy').onclick = () => { const why = copy(state); say(why ? `<p class="warn">${esc(why)}</p>` : `<p class="ok">The twin now has the instrument's settings.</p>${table(d, state, toConnect(ctx.S))}`); };
    } catch (e) { fail(e); }
  });
  el.querySelector('.cnMirror input').addEventListener('change', (e) => {
    stopLink();
    if (!e.target.checked) return;
    if (ctx.locked?.()) { e.target.checked = false; return say('<p class="warn">A training task is running: finish or stop it first.</p>'); }
    link = { kind: 'mirror', url, name: d.name, last: '', busy: false };
    say('<p class="muted">Mirroring: the twin takes the instrument\'s settings as they change. Nothing is sent to the instrument.</p>');
    link.timer = setInterval(async () => {
      if (!link || link.busy) return;
      link.busy = true;
      try {
        const { state } = await call(url, '/state'), key = JSON.stringify(toTwin(state, { ...ctx.S, mode: '' }));
        if (link && key !== link.last) { const why = copy(state); if (why) return stopLink(why); link.last = key; }
      } catch (err) { stopLink(`Lost the instrument: ${err.message || err}`); } finally { if (link) link.busy = false; }
    }, 1000);
    pill();
  });
  el.querySelector('.cnSend')?.addEventListener('click', async () => {
    try {
      const { state } = await call(url, '/state'), p = plan(d, state, toConnect(ctx.S));
      if (!Object.keys(p.send).length) return say(`<p>Nothing to send: the instrument already matches.</p>${skipped(p)}`);
      say(`<p>Will set:</p><ul>${Object.entries(p.send).map(([k, v]) => `<li><b>${esc(k)}</b> ${esc(fmt(state[k]))} → ${esc(fmt(v))} ${esc(d.controls[k].unit)}</li>`).join('')}</ul>${skipped(p)}
        <div class="crow"><button class="btn primary cnGo">Send to the instrument</button><button class="btn cnNo">Cancel</button></div>`);
      out.querySelector('.cnNo').onclick = () => say('');
      out.querySelector('.cnGo').onclick = async () => { try { const r = await call(url, '/state', { token: tok(), set: p.send }); say(`<p class="ok">Sent.</p>${table(d, r.state, toConnect(ctx.S))}`); } catch (e) { fail(e); } };
    } catch (e) { fail(e); }
  });
  el.querySelector('.cnFollow input')?.addEventListener('change', (e) => {
    stopLink();
    if (!e.target.checked) return;
    link = { kind: 'follow', url, name: d.name, last: '', busy: false };
    say('<p class="muted">Following: each change you make in the twin is sent to the instrument (within its limits). It stops at the first value the instrument would refuse.</p>');
    link.timer = setInterval(async () => {
      if (!link || link.busy) return;
      const exh = JSON.stringify(toConnect(ctx.S));
      if (exh === link.last) return;
      link.busy = true;
      try {
        const { state } = await call(url, '/state'), p = plan(d, state, JSON.parse(exh));
        if (p.skip.length) return stopLink(`Stopped following: ${p.skip.map(([k, w]) => `${k}: ${w}`).join('; ')}.`);
        if (Object.keys(p.send).length) await call(url, '/state', { token: tok(), set: p.send });
        if (link) link.last = exh;
      } catch (err) { stopLink(`Stopped following: ${err.message || err}`); } finally { if (link) link.busy = false; }
    }, 400);
    pill();
  });
  el.querySelectorAll('.cnAcq').forEach((b) => b.addEventListener('click', () => job(f, out, { kind: 'acquire', what: b.dataset.what, mode: ctx.S.mode, token: tok() })));
}

// set the twin to the instrument's state; returns why not, if it could not
function copy(state) {
  if (ctx.locked?.()) return 'A training task is running: finish or stop it first.';
  for (const op of toTwin(state, ctx.S)) ctx.runOp(op);
  return '';
}

function stopLink(why) {
  if (!link) return;
  clearInterval(link.timer);
  const url = link.url;
  link = null;
  pill();
  const i = found.findIndex((f) => f.url === url), el = i >= 0 ? $(`#cn${i}`) : null;
  if (el) { el.querySelectorAll('.cnMirror input, .cnFollow input').forEach((b) => (b.checked = false)); if (why) el.querySelector('.cnOut').innerHTML = `<p class="warn">${esc(why)}</p>`; }
  if (why) ctx.notify?.(why);
}

// the reminder in the exhibit while a link is running (the dialog may be closed)
function pill() {
  const p = $('#linkPill');
  if (!p) return;
  p.hidden = !link;
  if (link) { p.className = `linkpill ${link.kind}`; p.textContent = `${link.kind === 'mirror' ? 'Mirroring' : 'Driving'} ${link.name} · stop`; }
}

const skipped = (p) => (p.skip.length ? `<p class="warn">Not sent: ${esc(p.skip.map(([k, w]) => `${k} (${w})`).join('; '))}.</p>` : '');

function table(d, inst, exh) {
  const rows = Object.entries(d.controls).map(([k, c]) => {
    const a = inst[k], b = exh[k], diff = b !== undefined && a !== undefined && !same(c, a, b);
    return `<tr class="${diff ? 'diff' : ''}"><td title="${esc(c.text ?? '')}">${esc(k)}</td><td>${esc(fmt(a))}</td><td>${esc(fmt(b))}</td><td>${esc(c.unit)}</td><td>${c.writable ? (c.withdrawn_only ? 'withdrawn only' : '') : 'read-only'}</td></tr>`;
  }).join('');
  return `<table class="cnTable"><tr><th>control</th><th>instrument</th><th>twin</th><th></th><th></th></tr>${rows}</table>`;
}

function paintHeight(cv, src, n, have = null) {
  const v = flatten(src, n, 'plane', have), s = Array.from(v).filter((x, i) => !have || have[Math.floor(i / n)]).sort((a, b) => a - b);
  const lo = s[Math.floor(s.length * 0.01)] ?? 0, hi = s[Math.floor(s.length * 0.99)] ?? 1, g = cv.getContext('2d'), id = g.createImageData(n, n), L = LUT.afm;
  for (let i = 0; i < n * n; i++) {
    const t = Math.max(0, Math.min(255, Math.round(((v[i] - lo) / (hi - lo || 1)) * 255))), dark = have && !have[Math.floor(i / n)];
    id.data[i * 4] = dark ? 8 : L[t * 3]; id.data[i * 4 + 1] = dark ? 10 : L[t * 3 + 1]; id.data[i * 4 + 2] = dark ? 13 : L[t * 3 + 2]; id.data[i * 4 + 3] = 255;
  }
  g.putImageData(id, 0, 0);
  return hi - lo;
}

function plot(cv, x, ys, colors) {
  const g = cv.getContext('2d'), w = cv.width, h = cv.height, all = ys.flatMap((y) => Array.from(y));
  const x0 = Math.min(...x), x1 = Math.max(...x), y0 = Math.min(...all), y1 = Math.max(...all);
  g.fillStyle = '#06080b'; g.fillRect(0, 0, w, h);
  ys.forEach((y, k) => {
    g.strokeStyle = colors[k]; g.lineWidth = 2; g.beginPath();
    for (let i = 0; i < x.length; i++) { const px = 8 + ((x[i] - x0) / (x1 - x0 || 1)) * (w - 16), py = h - 8 - ((y[i] - y0) / (y1 - y0 || 1)) * (h - 16); if (i) g.lineTo(px, py); else g.moveTo(px, py); }
    g.stroke();
  });
  return [x0, x1, y0, y1];
}

function b64f32(b) { const s = atob(b), u = new Uint8Array(s.length); for (let i = 0; i < s.length; i++) u[i] = s.charCodeAt(i); return new Float32Array(u.buffer); }

async function job({ url, d }, out, j) {
  out.innerHTML = '<p class="muted cnProg">Submitting…</p><canvas class="cnLive" hidden></canvas>';
  const prog = out.querySelector('.cnProg'), live = out.querySelector('.cnLive');
  try {
    const { id } = await call(url, '/jobs', { format: CONNECT_FORMAT, ...j });
    for (;;) {
      await new Promise((r) => setTimeout(r, 400));
      const s = await call(url, `/jobs/${id}`);
      if (s.status === 'error') throw new Error(s.error);
      prog.textContent = `${s.status}: ${s.progress ?? ''}${s.fraction ? ` (${Math.round(s.fraction * 100)} %)` : ''}`;
      if (s.status === 'running' && s.preview) {
        try { const { preview } = await call(url, `/jobs/${id}/preview`), n = preview.shape[1]; live.hidden = false; live.width = live.height = n; paintHeight(live, b64f32(preview.b64), n); } catch { /* the next one will do */ }
      }
      if (s.status !== 'done') continue;
      const buf = await call(url, `/jobs/${id}/result`), files = unzip(buf), arr = (k) => (files[`${k}.npy`] ? readNpy(files[`${k}.npy`]) : null);
      const npzBtn = '<div class="crow"><button class="btn cnNpz">Download (.npz)</button></div>';
      if (j.what === 'frame') showFrame(out, d, arr('height_sensor_trace'), arr('height_sensor_retrace'), s, npzBtn);
      else {
        const [x, ys, lab] = j.what === 'tune' ? [arr('tune_frequency_kHz'), [arr('tune_amplitude')], 'amplitude against drive frequency (kHz)'] : [arr('curve_z_nm'), [arr('curve_approach_nN'), arr('curve_retract_nN')], 'force (nN) against Z (nm): approach blue, retract orange'];
        out.innerHTML = `<figure class="cnFig"><canvas width="520" height="220" class="cnPlot"></canvas><figcaption></figcaption></figure>${npzBtn}`;
        const [x0, x1, y0, y1] = plot(out.querySelector('canvas'), x.data, ys.map((y) => y.data), ['#6fd6ff', '#ffb45e']);
        out.querySelector('figcaption').textContent = `${d.name} · ${lab} · x ${fmt(x0)}…${fmt(x1)}, y ${fmt(y0)}…${fmt(y1)} · ${s.seconds ?? '?'} s`;
      }
      out.querySelector('.cnNpz').onclick = () => ctx.download(new Blob([buf], { type: 'application/octet-stream' }), `${d.name.replace(/\W+/g, '-').toLowerCase()}-${j.mode}-${j.what}.npz`);
      return;
    }
  } catch (e) { out.innerHTML = `<p class="warn">${esc(e.message || e)}</p>`; }
}

// the instrument's frame beside the twin's own, each with its height range and how far trace and retrace are apart
function showFrame(out, d, tr, re, s, npzBtn) {
  const n = tr.shape[0], sim = ctx.sim, tw = sim.ch?.height, tn = sim.aux?.n, lines = tw ? sim.have.reduce((a, b) => a + b, 0) : 0;
  out.innerHTML = `<div class="cnPair"><figure class="cnFig"><canvas width="${n}" height="${n}" class="cnInst"></canvas><figcaption></figcaption></figure>
    ${lines > 1 ? `<figure class="cnFig"><canvas width="${tn}" height="${tn}" class="cnTwin"></canvas><figcaption></figcaption></figure>` : '<p class="muted">The twin has no frame to compare yet: engage it and let it scan.</p>'}</div>${npzBtn}`;
  const r1 = paintHeight(out.querySelector('.cnInst'), tr.data, n), g1 = re ? traceGap(tr.data, re.data, n) : NaN;
  out.querySelector('.cnInst + figcaption').textContent = `${d.name} · Height Sensor ${n} × ${n} · range ${fmt(r1)} nm · trace − retrace ${fmt(g1)} nm RMS · ${s.seconds ?? '?'} s`;
  if (lines > 1) {
    const r2 = paintHeight(out.querySelector('.cnTwin'), tw[0], tn, sim.have), g2 = traceGap(tw[0], tw[1], tn, sim.have);
    out.querySelector('.cnTwin + figcaption').textContent = `Twin (prediction) · ${tn} × ${tn}${lines < tn ? `, ${lines} lines so far` : ''} · range ${fmt(r2)} nm · trace − retrace ${fmt(g2)} nm RMS`;
  }
}
