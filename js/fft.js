// A small radix-2 FFT (1D and 2D, in place on separate real and imaginary arrays). Used for the lift-mode fields
// (magnetic stray field, electrostatic potential above the surface) and for the analyses (pitch, power spectra).

export function fft1(re, im, inverse = false, off = 0, step = 1, n = re.length) {
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) { const a = off + i * step, b = off + j * step; let t = re[a]; re[a] = re[b]; re[b] = t; t = im[a]; im[a] = im[b]; im[b] = t; }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const ang = ((inverse ? 2 : -2) * Math.PI) / len, wr = Math.cos(ang), wi = Math.sin(ang);
    for (let i = 0; i < n; i += len) {
      let cr = 1, ci = 0;
      for (let k = 0; k < len / 2; k++) {
        const a = off + (i + k) * step, b = off + (i + k + len / 2) * step;
        const xr = re[b] * cr - im[b] * ci, xi = re[b] * ci + im[b] * cr;
        re[b] = re[a] - xr; im[b] = im[a] - xi; re[a] += xr; im[a] += xi;
        const t = cr * wr - ci * wi; ci = cr * wi + ci * wr; cr = t;
      }
    }
  }
  if (inverse) for (let i = 0; i < n; i++) { re[off + i * step] /= n; im[off + i * step] /= n; }
}
export function fft2(re, im, n, inverse = false) {
  for (let r = 0; r < n; r++) fft1(re, im, inverse, r * n, 1, n);
  for (let c = 0; c < n; c++) fft1(re, im, inverse, c, n, n);
}
// filter a real n×n map in Fourier space: T(k) multiplies each component, k in rad per pixel-unit (pass the pixel size)
export function filter2(src, n, px, T) {
  const re = Float32Array.from(src), im = new Float32Array(n * n);
  fft2(re, im, n);
  for (let v = 0; v < n; v++) for (let u = 0; u < n; u++) {
    const fx = u < n / 2 ? u : u - n, fy = v < n / 2 ? v : v - n, k = (2 * Math.PI * Math.hypot(fx, fy)) / (n * px), t = T(k), i = v * n + u;
    re[i] *= t; im[i] *= t;
  }
  fft2(re, im, n, true);
  return re;
}
