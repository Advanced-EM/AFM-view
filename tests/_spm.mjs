// Shared by the tests (not a test itself): write a NanoScope image file the way the instrument does (text header,
// 16-bit images, bottom line first), so the reader is checked against the documented layout without hardware.
const pad = (s, n) => { const u = new Uint8Array(n).fill(0x1a); for (let i = 0; i < s.length; i++) u[i] = s.charCodeAt(i) & 255; return u; };

// images: [{ name, direction: 'Trace'|'Retrace', data (Float32Array, physical units), soft: ['Sens. Zsens', value, 'nm/V'] }]
export function writeSpm({ samps, lines, fovNm, rate, scanList = [], scanner = [], images, sizeUnit = 'nm' }) {
  const HDR = 8192, softs = new Map(images.map((im) => [im.soft[0], im.soft]));
  for (const s of scanner) softs.set(s[0], s);
  let h = `\\*File list\r\n\\Version: 0x09400202\r\n\\Date: 10:31:21 AM Fri Dec 04 2026\r\n\\Start context: OL\r\n\\Data length: ${HDR}\r\n\\Text: \r\n`;
  h += `\\*Equipment list\r\n\\Description: Dimension Icon\r\n\\Controller: V\r\n\\*Scanner list\r\n\\Scanner type: Dimension Icon\r\n`;
  for (const [nm, v, u] of softs.values()) h += `\\@${nm}: V ${v} ${u}\r\n`;
  h += `\\*Ciao scan list\r\n\\Parameter select: Main\r\n\\Operating mode: Image\r\n\\Scan Size: ${fovNm} nm\r\n\\X Offset: 0 nm\r\n\\Y Offset: 0 nm\r\n\\Rotate Ang.: 0\r\n\\Samps/line: ${samps}\r\n\\Lines: ${lines}\r\n\\Scan rate: ${rate}\r\n`;
  for (const [k, v] of scanList) h += `\\${k}: ${v}\r\n`;
  const blobs = [];
  let off = HDR;
  for (const im of images) {
    let mx = 1e-9; for (const v of im.data) mx = Math.max(mx, Math.abs(v));
    const hard = (2.2 * mx) / im.soft[1], lsb = (hard / 65536) * im.soft[1], raw = new Int16Array(samps * lines);
    for (let r = 0; r < lines; r++) for (let c = 0; c < samps; c++) raw[(lines - 1 - r) * samps + c] = Math.round(im.data[r * samps + c] / lsb); // bottom line first
    const size = sizeUnit === 'nm' ? `${fovNm} ${(fovNm * lines) / samps} nm` : `${fovNm / 1000} ${(fovNm * lines) / samps / 1000} ~m`;
    h += `\\*Ciao image list\r\n\\Data offset: ${off}\r\n\\Data length: ${raw.byteLength}\r\n\\Bytes/pixel: 2\r\n\\Start context: OL\r\n\\Data type: AFM\r\n\\Samps/line: ${samps}\r\n\\Number of lines: ${lines}\r\n\\Aspect Ratio: ${samps / lines}:1\r\n\\Scan Size: ${size}\r\n\\Scan Line: Main\r\n\\Line Direction: ${im.direction}\r\n\\Frame direction: Down\r\n\\Realtime Planefit: ${im.planefit ?? 'None'}\r\n\\@2:Image Data: S [${im.name.replace(/\s/g, '')}] "${im.name}"\r\n\\@Z magnify: C [2:Z scale] 1\r\n\\@2:Z scale: V [${im.soft[0]}] (${(hard / 65536).toPrecision(7)} V/LSB) ${hard.toPrecision(9)} V\r\n\\@2:Z offset: V [${im.soft[0]}] (${(hard / 65536).toPrecision(7)} V/LSB) 0 V\r\n`;
    blobs.push(new Uint8Array(raw.buffer)); off += raw.byteLength;
  }
  h += '\\*File list end\r\n';
  if (h.length > HDR - 2) throw new Error('header too long');
  const out = new Uint8Array(off); out.set(pad(h, HDR), 0);
  let p = HDR; for (const b of blobs) { out.set(b, p); p += b.length; }
  return out.buffer;
}
