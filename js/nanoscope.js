// Read a NanoScope image file (.spm, .000, …): the text header and every image in it, in physical units.
// Copyright © 2026 Roberto dos Reis. All rights reserved.
//
// The file is a text header (lines starting with "\", sections starting with "\*") followed by the images as
// little-endian integers. A value in physical units is
//     raw × (hard value ÷ 2^bits) × soft scale
// where the image's "Z scale" line gives the hard value (the full range, usually in volts) and names the soft
// scale (for example "Sens. Zsens", in nm/V), which is listed with the scanner. Rows are stored bottom line first.
// No DOM: runs in browsers and in Node.

const latin1 = (u8, a, b) => { let s = ''; for (let i = a; i < b; i += 8192) s += String.fromCharCode.apply(null, u8.subarray(i, Math.min(b, i + 8192))); return s; };
const MICRO = /^(~m|µm|µm|um|μm)/i;

// "V [Sens. Zsens] (0.006713867 V/LSB) 14.03256 V" → { soft: 'Sens. Zsens', hard: 0.0067, value: 14.03, unit: 'V' }
// "S [Height] \"Height\"" → { soft: 'Height', text: 'Height' };  "5000 nm" → { value: 5000, unit: 'nm' }
export function parseValue(str) {
  const o = { raw: str };
  let s = str.trim();
  const t = /^([VCS])\s+/.exec(s);
  if (t) { o.type = t[1]; s = s.slice(t[0].length); }
  const soft = /^\[([^\]]*)\]\s*/.exec(s);
  if (soft) { o.soft = soft[1].trim(); s = s.slice(soft[0].length); }
  const hard = /^\(([-+\d.eE]+)\s*([^)]*?)\/LSB\)\s*/.exec(s);
  if (hard) { o.hard = +hard[1]; o.hardUnit = hard[2].trim(); s = s.slice(hard[0].length); }
  const q = /^"([^"]*)"/.exec(s);
  if (q) { o.text = q[1]; return o; }
  const nums = [];
  let m;
  const re = /^\s*([-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?)/;
  while ((m = re.exec(s))) { nums.push(+m[1]); s = s.slice(m[0].length); }
  if (nums.length) { o.value = nums[0]; o.values = nums; o.unit = s.trim(); } else o.text = s.trim();
  return o;
}

// a length with its unit, in nm
export const toNm = (v, unit = 'nm') => (MICRO.test(unit) ? v * 1000 : /^pm/i.test(unit) ? v / 1000 : /^mm/i.test(unit) ? v * 1e6 : /^(Å|A\b)/.test(unit) ? v / 10 : v);

export function readHeader(buf) {
  const u8 = new Uint8Array(buf);
  if (latin1(u8, 0, 2) !== '\\*') throw new Error('not a NanoScope file (it does not start with "\\*")');
  let end = u8.length;
  for (let i = 0; i < u8.length; i++) if (u8[i] === 0x1a) { end = i; break; } // Ctrl-Z ends the header
  const text = latin1(u8, 0, Math.min(end, 1 << 20)), sections = [];
  let cur = null;
  for (const line of text.split(/\r?\n/)) {
    if (!line.startsWith('\\')) continue;
    if (line.startsWith('\\*')) { const name = line.slice(2).trim(); if (/^File list end/i.test(name)) break; cur = { name, list: [] }; sections.push(cur); continue; }
    const i = line.indexOf(': '), j = i < 0 ? line.lastIndexOf(':') : i;
    if (!cur || j < 0) continue;
    cur.list.push([line.slice(1, j).trim(), line.slice(j + 1).trim()]);
  }
  if (!sections.length) throw new Error('the NanoScope header has no sections');
  return sections;
}

// the first line whose section and key match, parsed; key patterns are tried in order, so put the best name first
export function find(sections, sec, ...keys) {
  for (const key of keys) for (const s of sections) {
    if (!sec.test(s.name)) continue;
    for (const [k, v] of s.list) if (key.test(k)) return { key: k, section: s.name, ...parseValue(v) };
  }
  return null;
}
// a soft scale ("Sens. Zsens") wherever it is listed: { value, unit } with the unit as "nm/V"
export function softScale(sections, name) {
  for (const s of sections) for (const [k, v] of s.list) if (k.replace(/^@/, '').trim().toLowerCase() === name.toLowerCase()) { const p = parseValue(v); if (Number.isFinite(p.value)) return p; }
  return null;
}

export function readNanoScope(buf) {
  const sections = readHeader(buf), dv = new DataView(buf), images = [];
  if (sections.some((s) => /^Force file list/i.test(s.name))) throw new Error('this is a NanoScope force-curve file, not an image');
  for (const s of sections) {
    if (!/image list/i.test(s.name)) continue;
    const g = (re) => { const kv = s.list.find(([k]) => re.test(k)); return kv ? parseValue(kv[1]) : null; };
    const off = g(/^Data offset$/i)?.value, len = g(/^Data length$/i)?.value, samps = g(/^Samps\/line$/i)?.value, lines = g(/^Number of lines$/i)?.value;
    if (![off, len, samps, lines].every(Number.isFinite) || samps < 2 || lines < 1) continue;
    // the bytes per pixel as the data length says (newer versions store 4 where the header still says 2)
    const bpp = Math.round(len / (samps * lines));
    if (![2, 4].includes(bpp) || off + samps * lines * bpp > buf.byteLength) continue;
    const img = g(/Image Data$/i), zs = g(/^@?\d*:?Z scale$/i), zo = g(/^@?\d*:?Z offset$/i);
    const name = img?.text ?? img?.soft ?? 'Image', soft = zs?.soft ? softScale(sections, zs.soft) : null;
    let unit = zs?.unit || 'LSB', scale = Number.isFinite(zs?.value) ? zs.value / 2 ** (8 * bpp) : 1;
    if (soft) { scale *= soft.value; unit = soft.unit.replace(/\/\s*V$/i, '').replace(/\/\s*LSB$/i, '').trim() || unit; }
    if (MICRO.test(unit)) { scale *= 1000; unit = 'nm'; }
    if (/^pm$/i.test(unit)) { scale /= 1000; unit = 'nm'; }
    const data = new Float32Array(samps * lines);
    for (let r = 0; r < lines; r++) { // flip: the file's first row is the bottom of the image
      const row = (lines - 1 - r) * samps;
      for (let c = 0; c < samps; c++) { const p = off + (r * samps + c) * bpp; data[row + c] = (bpp === 2 ? dv.getInt16(p, true) : dv.getInt32(p, true)) * scale; }
    }
    const size = g(/^Scan Size$/i), ar = /(\d+(?:\.\d+)?)\s*:\s*(\d+(?:\.\d+)?)/.exec(s.list.find(([k]) => /^Aspect Ratio$/i.test(k))?.[1] ?? '');
    let fovX = null, fovY = null;
    if (size?.values?.length) { fovX = toNm(size.values[0], size.unit) / 1000; fovY = size.values.length > 1 ? toNm(size.values[1], size.unit) / 1000 : fovX; }
    if (fovX && ar && +ar[1] !== +ar[2]) fovY = (fovX * +ar[2]) / +ar[1];
    images.push({ name, direction: /retrace/i.test(g(/^Line Direction$/i)?.text ?? '') ? 'retrace' : 'trace', frame: /up/i.test(g(/^Frame direction$/i)?.text ?? '') ? 'up' : 'down',
      samps, lines, bpp, unit, data, fovX, fovY, zOffset: zo?.value ?? 0, softScale: zs?.soft ?? null, planefit: g(/^Realtime Planefit$/i)?.text ?? null });
  }
  if (!images.length) throw new Error('no image was found in this NanoScope file');
  return { sections, images };
}
