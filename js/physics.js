// AFM physics: materials, probes, contact mechanics, cantilever dynamics, electrical and magnetic signals, specimens.
// Units: lengths in nm (stage and field of view in µm), forces in nN, stiffness in N/m (= nN/nm), moduli in GPa
// (= nN/nm²), energies in aJ (= nN·nm; 1 aJ = 6.24 eV), frequencies in kHz, potentials in V.
// Pure functions: runs in browsers and in Node.

export const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
export const lerp = (a, b, t) => a + (b - a) * t;
export const smooth = (a, b, x) => { const t = clamp((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };
export const DEG = Math.PI / 180;
export const KT = 4.07e-3;      // k_B T at 295 K, aJ
export const AJ_EV = 6.242;     // eV per aJ
export const HAMAKER = 0.1;     // aJ (1e-19 J), tip–sample in air
export const A0_NM = 0.165;     // interatomic cut-off of the van der Waals force, nm

export function mulberry32(a) { return () => { a |= 0; a = (a + 0x6d2b79f5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
export const hashStr = (s) => { let h = 2166136261; for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); } return h >>> 0; };
export const gauss = (rng = Math.random) => Math.sqrt(-2 * Math.log(rng() + 1e-12)) * Math.cos(2 * Math.PI * rng());
// lattice noise
export function hash2(i, j, s = 0) { let h = Math.imul(i | 0, 374761393) ^ Math.imul(j | 0, 668265263) ^ Math.imul(s | 0, 2246822519); h = Math.imul(h ^ (h >>> 13), 1274126177); return ((h ^ (h >>> 16)) >>> 0) / 4294967296; }
export function vnoise(x, y, s = 0) {
  const i = Math.floor(x), j = Math.floor(y), fx = x - i, fy = y - j, u = fx * fx * (3 - 2 * fx), v = fy * fy * (3 - 2 * fy);
  return lerp(lerp(hash2(i, j, s), hash2(i + 1, j, s), u), lerp(hash2(i, j + 1, s), hash2(i + 1, j + 1, s), u), v);
}
export function fbm(x, y, oct = 4, s = 0) { let a = 0.5, f = 1, t = 0, n = 0; for (let o = 0; o < oct; o++) { t += a * vnoise(x * f, y * f, s + o * 17); n += a; a *= 0.5; f *= 2.03; } return t / n; }
const mod = (a, n) => ((a % n) + n) % n;

// ------------------------------------------------------------------ materials
// E Young's modulus (GPa), nu Poisson ratio, W work of adhesion to the tip in air (J/m², includes the water meniscus),
// mu friction coefficient, loss viscoelastic loss fraction per indentation cycle, phi work function (eV),
// rho resistivity (Ω·cm; Infinity = insulator), eps relative permittivity, Hd hardness (GPa)
export const MAT = {
  Si: { name: 'Silicon', E: 130, nu: 0.28, W: 0.1, mu: 0.3, loss: 0.02, phi: 4.6, rho: 1, eps: 11.7, Hd: 12, col: [120, 150, 190] },
  SiO2: { name: 'Silicon oxide', E: 72, nu: 0.17, W: 0.11, mu: 0.35, loss: 0.02, phi: 5.0, rho: Infinity, eps: 3.9, Hd: 9, col: [150, 190, 220] },
  Au: { name: 'Gold', E: 78, nu: 0.44, W: 0.06, mu: 0.25, loss: 0.03, phi: 5.1, rho: 2.4e-6, eps: 1, Hd: 1, col: [255, 196, 90] },
  Al: { name: 'Aluminium', E: 70, nu: 0.35, W: 0.08, mu: 0.4, loss: 0.03, phi: 4.1, rho: 2.8e-6, eps: 1, Hd: 0.6, oxide: 2.2, col: [190, 200, 210] },
  PS: { name: 'Polystyrene', E: 2.0, nu: 0.34, W: 0.045, mu: 0.4, loss: 0.05, phi: 4.6, rho: Infinity, eps: 2.6, Hd: 0.15, col: [111, 214, 255] },
  LDPE: { name: 'Low-density polyethylene', E: 0.1, nu: 0.45, W: 0.06, mu: 0.6, loss: 0.25, phi: 4.6, rho: Infinity, eps: 2.3, Hd: 0.02, col: [255, 180, 94] },
  HOPG: { name: 'Graphite (HOPG)', E: 18, nu: 0.25, W: 0.07, mu: 0.012, loss: 0.02, phi: 4.6, rho: 4e-5, eps: 1, Hd: 2, col: [150, 160, 175] },
  mica: { name: 'Mica', E: 60, nu: 0.25, W: 0.12, mu: 0.1, loss: 0.02, phi: 4.8, rho: Infinity, eps: 7, Hd: 3, col: [170, 180, 170] },
  CoCr: { name: 'Magnetic recording layer', E: 180, nu: 0.3, W: 0.05, mu: 0.15, loss: 0.02, phi: 4.8, rho: 1e-4, eps: 1, Hd: 8, col: [160, 150, 190] },
  PZT: { name: 'PZT ferroelectric film', E: 80, nu: 0.3, W: 0.09, mu: 0.3, loss: 0.03, phi: 4.9, rho: 1e9, eps: 400, Hd: 6, d33: 60, Vc: 3.2, col: [200, 150, 220] },
};
export const MKEYS = Object.keys(MAT);
export const MIDX = Object.fromEntries(MKEYS.map((k, i) => [k, i]));

// ------------------------------------------------------------------ probes
// Generic probe types (examples of the commercial families in the notes). k spring constant (N/m), f0 first flexural
// resonance (kHz), Q quality factor in air, R tip radius (nm), half cone half-angle (°), L lever length (µm),
// coat: tip coating; ft first torsional resonance (kHz); Et tip modulus (GPa)
export const PROBES = {
  contact: { name: 'Soft nitride lever, contact', short: 'Contact SiN', k: 0.24, f0: 50, Q: 60, R: 20, half: 20, L: 205, coat: 'none', ft: 520, Et: 250, note: 'A V-shaped silicon nitride lever (DNP/SNL type): soft enough to trace a surface in contact at a nanonewton.' },
  scanasyst: { name: 'Nitride lever, sharp Si tip', short: 'PeakForce 0.4 N/m', k: 0.4, f0: 70, Q: 80, R: 2, half: 18, L: 115, coat: 'none', ft: 700, Et: 160, note: 'A soft nitride lever with a 2 nm silicon tip (ScanAsyst-Air type): the standard for PeakForce Tapping in air.' },
  tap150: { name: 'Silicon lever, 5 N/m', short: 'Tapping 5 N/m', k: 5, f0: 150, Q: 250, R: 8, half: 20, L: 125, coat: 'none', ft: 1400, Et: 160, note: 'A medium silicon lever (RTESPA-150 type): soft tapping and nanomechanics of polymers (5 MPa – 500 MPa… a few GPa).' },
  tap300: { name: 'Silicon lever, 40 N/m', short: 'Tapping 40 N/m', k: 40, f0: 300, Q: 450, R: 8, half: 20, L: 125, coat: 'none', ft: 2400, Et: 160, note: 'A stiff silicon lever (RTESP/TESPA type): the workhorse of TappingMode in air, stiff enough to break free of the water meniscus.' },
  hmx: { name: 'Torsional harmonic lever (offset tip)', short: 'HarmoniX', k: 4, f0: 60, Q: 150, R: 10, half: 20, L: 300, coat: 'none', ft: 1050, Et: 160, offset: 1, note: 'A T-shaped lever with the tip off its long axis (HMX type): every tap twists it, and the torsion carries the force waveform.' },
  ptir: { name: 'PtIr-coated silicon lever', short: 'Conductive PtIr', k: 2.8, f0: 75, Q: 200, R: 25, half: 22, L: 225, coat: 'PtIr', ft: 900, Et: 160, note: 'A platinum–iridium coated lever (SCM-PIT type): EFM, surface potential, SCM, PFM, TUNA and conductive AFM.' },
  mag: { name: 'CoCr-coated magnetic lever', short: 'Magnetic CoCr', k: 2.8, f0: 75, Q: 200, R: 35, half: 22, L: 225, coat: 'CoCr', ft: 900, Et: 160, note: 'A cobalt–chromium coated lever (MESP type), magnetised along the tip axis: MFM. The coating conducts, so EFM works too.' },
  diamond: { name: 'Doped-diamond coated lever', short: 'Diamond 80 N/m', k: 80, f0: 450, Q: 500, R: 35, half: 25, L: 125, coat: 'diamond', ft: 3000, Et: 1000, note: 'A boron-doped diamond coating on a very stiff lever (DDESP type): SSRM at micronewton forces, and lithography.' },
};
export const CONDUCTIVE = (p) => p.coat !== 'none';
// one particular probe out of the box: the true values differ from the box label, as they do in practice
export function probeTrue(key, seed = 1) {
  const p = PROBES[key], r = mulberry32(hashStr(key) ^ (seed * 2654435761));
  const u = (a, b) => a + (b - a) * r();
  const sNom = 0.45 * p.L; // nominal deflection sensitivity, nm/V: longer levers tilt less per nm
  return { ...p, key, k: p.k * u(0.78, 1.28), f0: p.f0 * u(0.93, 1.07), Q: p.Q * u(0.85, 1.2), R: p.R * u(1, 1.45), invols: sNom * u(0.82, 1.22), kNom: p.k, RNom: p.R, sNom, f0Nom: p.f0 };
}
// tip shape: a sphere of radius R on a cone of half-angle `half`; height of the tip surface above its apex at radius r (nm)
export function tipProfile(r, R, half) {
  const th = half * DEG, rc = R * Math.cos(th);
  return r < rc ? R - Math.sqrt(R * R - r * r) : (r - rc) / Math.tan(th) + R * (1 - Math.sin(th));
}

// ------------------------------------------------------------------ contact mechanics (DMT: Hertz + adhesion outside the contact)
export const Ered = (m, Et = 160, nut = 0.27) => 1 / ((1 - m.nu * m.nu) / m.E + (1 - nut * nut) / Et);
export const Fadh = (m, R) => 2 * Math.PI * R * m.W; // pull-off force, nN
export const indent = (F, Er, R, Fa = 0) => Math.pow(Math.max(0, 3 * (F + Fa)) / (4 * Er * Math.sqrt(R)), 2 / 3); // nm
export const hertzF = (d, Er, R) => (4 / 3) * Er * Math.sqrt(R) * Math.pow(Math.max(0, d), 1.5);
export const hertzU = (d, Er, R) => (8 / 15) * Er * Math.sqrt(R) * Math.pow(Math.max(0, d), 2.5); // stored elastic energy, aJ
// energy lost per indentation cycle: viscoelastic loss plus adhesion hysteresis over the contact area
export const dissipation = (d, m, Er, R) => 2 * m.loss * hertzU(d, Er, R) + 0.2 * m.W * Math.PI * R * d;
// peak repulsive force of a tap (the scaling law of Hu & Raman 2007), nN
export const tapPeakForce = (Er, R, k, Q, A0, ratio) => 1.955 * Math.pow(Er * Math.sqrt(R), 0.25) * Math.pow(k / Q, 0.75) * Math.pow(A0, 1.125) * Math.pow(ratio, 1.125);
// the smallest free amplitude that reaches the repulsive regime: below it the tip stays in the attractive (non-contact) branch
export const critAmp = (m, R) => 4.5 * Math.sqrt(R / 8) * (m.W / 0.08);

// quasi-static force–distance curve. p: piezo travel past the point of contact (nm, + = pushing in).
// Returns the cantilever force (nN) on approach or retract.
export function curveForce(p, k, Er, R, Fa, retract, loss = 0) {
  const snap = Math.pow((HAMAKER * R) / (3 * k), 1 / 3); // jump-to-contact distance, where the vdW gradient exceeds k
  if (!retract && p < -snap) return -HAMAKER * R / (6 * Math.max(A0_NM, -p) ** 2);
  const pOff = -Fa / k; // in contact down to the pull-off point on the way out
  if (retract && p < pOff) return 0;
  if (!retract && p < 0) return -Fa * smooth(-snap, 0, p) * 0.6;
  // solve (4/3) Er √R δ^1.5 − Fa = k (p − δ) for the indentation δ
  let lo = 0, hi = Math.max(1e-6, p - pOff);
  for (let i = 0; i < 40; i++) { const d = (lo + hi) / 2; if (hertzF(d, Er, R) - Fa > k * (p - d)) hi = d; else lo = d; }
  const d = (lo + hi) / 2, F = k * (p - d);
  return retract ? F - loss * 0.5 * Math.max(0, F + Fa) : F;
}

// ------------------------------------------------------------------ cantilever dynamics
// driven harmonic oscillator: amplitude (relative to the peak) and phase lag (°) at drive frequency f
export function resonance(f, f0, Q) {
  const x = f / f0, re = 1 - x * x, im = x / Q;
  return { amp: 1 / (Q * Math.hypot(re, im)), phase: Math.atan2(im, re) / DEG };
}
// the drive frequency a tune picks: on the low side of the peak where the amplitude is `drop` below it
export function tuneFreq(f0, Q, drop = 0.05) {
  let lo = f0 * (1 - 3 / Q), hi = f0;
  for (let i = 0; i < 40; i++) { const f = (lo + hi) / 2; if (resonance(f, f0, Q).amp < 1 - drop) lo = f; else hi = f; }
  return (lo + hi) / 2;
}
export const thermalRms = (k) => Math.sqrt(KT / k); // nm
// thermal noise power spectral density of the deflection, nm²/kHz, plus the detector's white noise floor
export function thermalPSD(f, f0, Q, k, floor = 2e-8) {
  const x = f / f0;
  return (2 * KT) / (Math.PI * k * Q * f0) / ((1 - x * x) ** 2 + (x / Q) ** 2) + floor;
}
// detector time constant of an amplitude measurement: the lever needs ~Q/π cycles to change its amplitude (s)
export const ampTau = (f0, Q) => Q / (Math.PI * f0 * 1e3);

// ------------------------------------------------------------------ electrical
// resistivity of doped silicon (Ω·cm) from the carrier concentration (cm⁻³), with concentration-dependent mobility
export function resistivity(N, ptype) {
  const mu = ptype ? 48 + 447 / (1 + Math.pow(N / 6.3e16, 0.76)) : 65 + 1265 / (1 + Math.pow(N / 8.5e16, 0.72));
  return 1 / (1.602e-19 * N * mu);
}
// Fowler–Nordheim tunnelling current density through an oxide (A/nm²): field V/t in V/nm, barrier 3.2 eV
export function fowlerNordheim(V, t) {
  const E = Math.abs(V) / t;
  if (E < 0.05) return 0;
  return Math.sign(V) * 4.8e-7 * (E * 1e7) ** 2 * Math.exp(-24 / E) * 1e-14;
}
// direct tunnelling through a very thin barrier (native oxides), A/nm² : exp(−2κt) with κ ≈ 9 nm⁻¹
export const directTunnel = (V, t) => V * 3e-6 * Math.exp(-2 * 9 * Math.max(0, t - 0.4)) / Math.max(0.3, t);
// SCM signal dC/dV (arbitrary units, signed by carrier type): large for light doping, small for heavy doping
export const scmSignal = (N) => 1 / (1 + Math.pow(N / 3e16, 0.55));
// current amplifier sensitivities (pA per volt of output, ±10 V): TUNA for fA–pA, C-AFM for pA–µA
export const AMPS = { 1: { name: 'TUNA 1 pA/V', noise: 0.04 }, 10: { name: 'TUNA 10 pA/V', noise: 0.12 }, 1000: { name: 'C-AFM 1 nA/V', noise: 2.5 }, 100000: { name: 'C-AFM 100 nA/V', noise: 80 } };

// ------------------------------------------------------------------ specimens
// sample(x, y, o, W): x, y in µm; fills o.h (nm), o.m (material key) and what the mode-specific signals need:
// o.lat lattice phase (HOPG), o.edge (step edge), o.M (out-of-plane magnetisation, ±1), o.dop (signed dopant, + n, − p),
// o.pg (signed polarisation, soft), o.tox (oxide thickness, nm). W is the simulator's world state (movable particles).
const cells = (x, y, size, seed, fn) => { const ci = Math.floor(x / size), cj = Math.floor(y / size); for (let a = -1; a <= 1; a++) for (let b = -1; b <= 1; b++) fn(ci + a, cj + b, hash2(ci + a, cj + b, seed), hash2(ci + a, cj + b, seed + 1), hash2(ci + a, cj + b, seed + 2)); };
const HOPG_LEVEL = (() => { const L = new Float32Array(512); let h = 0; for (let n = 0; n < 512; n++) { const u = hash2(n, 3, 91); h += 0.335 * (u > 0.93 ? 5 : u > 0.8 ? 2 : 1); L[n] = h; } return L; })();
export function nanoParticles(seed = 7) {
  const r = mulberry32(seed), out = [];
  for (let i = 0; i < 150; i++) out.push({ x: (r() - 0.5) * 2.4, y: (r() - 0.5) * 2.4, r: 10 + gauss(r) * 1.4 });
  return out;
}
const STAIR = [1e15, 1e16, 1e17, 1e18, 1e19, 1e20];

export const SPECIMENS = {
  grating: {
    name: 'Calibration grating, 10 µm pitch, 180 nm pits', short: 'Grating', fov: 30, center: [2.5, 2.5], fovMin: 1, fovMax: 90, tilt: [0.22, -0.1],
    truth: { pitch_um: 10, depth_nm: 180 },
    note: 'A <b>pitch and step-height standard</b>: square pits 180 nm deep on a 10 µm pitch, etched into silicon oxide on silicon. It calibrates the scanner in X, Y and Z, and its vertical walls show what the tip shape and the feedback loop do to an edge.',
    sample(x, y, o) {
      const u = mod(x, 10), v = mod(y, 10), e = 0.04;
      const pit = smooth(0, e, u) * smooth(0, e, 5 - u) * smooth(0, e, v) * smooth(0, e, 5 - v);
      o.h = -180 * pit + 0.5 * (fbm(x * 9, y * 9, 3, 5) - 0.5); o.m = pit > 0.5 ? 'Si' : 'SiO2';
    },
  },
  blend: {
    name: 'PS–LDPE polymer blend', short: 'PS–LDPE', fov: 10, fovMin: 0.3, fovMax: 60, tilt: [0.1, 0.06],
    truth: { E_PS_GPa: 2.0, E_LDPE_GPa: 0.1 },
    note: 'A film of <b>polystyrene</b> (glassy, ~2 GPa) with round domains of <b>low-density polyethylene</b> (rubbery, ~0.1 GPa): the standard sample for phase imaging and nanomechanical mapping. The two polymers differ 20-fold in stiffness, and in adhesion and dissipation.',
    sample(x, y, o) {
      let best = -1, hd = 0;
      cells(x, y, 2.3, 21, (ci, cj, a, b, c) => { const cx = (ci + 0.2 + 0.6 * a) * 2.3, cy = (cj + 0.2 + 0.6 * b) * 2.3, rd = 0.22 + 0.75 * c * c, r = Math.hypot(x - cx, y - cy); if (r < rd && rd > best) { best = rd; hd = 62 * rd * Math.sqrt(1 - (r / rd) ** 2); } });
      if (best > 0) { o.m = 'LDPE'; o.h = hd + 3 * (fbm(x * 40, y * 40, 3, 8) - 0.5); } else { o.m = 'PS'; o.h = 1.6 * (fbm(x * 14, y * 14, 4, 9) - 0.5) * 2; }
    },
  },
  hopg: {
    name: 'Graphite (HOPG), cleaved', short: 'HOPG', fov: 3, fovMin: 0.003, fovMax: 60, tilt: [0.05, 0.03],
    truth: { step_nm: 0.335, lattice_nm: 0.246 },
    note: 'Freshly cleaved <b>graphite</b>: atomically flat terraces separated by steps of one or a few graphene layers (0.335 nm each). It tests the height noise floor, and in contact mode at a few nanometres its 0.246 nm lattice appears as stick–slip.',
    sample(x, y, o) {
      const g = (x * 0.94 + y * 0.34) / 0.42 + 2.4 * fbm(x * 0.5, y * 0.5, 3, 31) + 200, n = Math.floor(g), fr = g - n;
      o.h = HOPG_LEVEL[clamp(n, 0, 511)] - HOPG_LEVEL[200]; o.m = 'HOPG'; o.edge = fr < 0.03 ? 1 : 0;
      const kx = (2 * Math.PI) / 0.000213, X = x * kx, Yy = y * kx; // lattice rows 0.213 nm apart
      o.lat = (Math.cos(X) + Math.cos(-0.5 * X + 0.866 * Yy) + Math.cos(-0.5 * X - 0.866 * Yy)) / 3;
    },
  },
  nano: {
    name: 'Gold nanoparticles (20 nm) on silicon', short: 'Au nanoparticles', fov: 1, fovMin: 0.08, fovMax: 20, tilt: [0.08, -0.05],
    truth: { diameter_nm: 20 },
    note: '<b>20 nm gold spheres</b> scattered on a silicon wafer. The height of each particle is its true diameter; its width is the particle <i>dilated by the tip</i>, so it measures the tip. The particles sit loosely: a tip in contact pushes them, which is how nanomanipulation works.',
    sample(x, y, o, W) {
      o.h = 0.12 * (fbm(x * 60, y * 60, 3, 4) - 0.5); o.m = 'Si'; o.dop = 1e19; o.tox = 1.4;
      for (const p of W?.parts ?? []) { const dx = (x - p.x) * 1000, dy = (y - p.y) * 1000, d2 = dx * dx + dy * dy; if (d2 < p.r * p.r) { const h = p.r + Math.sqrt(p.r * p.r - d2); if (h > o.h) { o.h = h; o.m = 'Au'; } } }
    },
  },
  disk: {
    name: 'Magnetic recording medium', short: 'Magnetic disk', fov: 10, fovMin: 1, fovMax: 60, tilt: [0.06, 0.04],
    truth: { track_pitch_um: 1.0, bit_um: 0.25 },
    note: 'A <b>hard-disk medium</b>: a cobalt-alloy film magnetised up or down in bits along circular tracks, under a carbon overcoat. Topography shows only polishing texture; the bits appear in the lift pass of a magnetic tip.',
    sample(x, y, o) {
      o.h = 1.4 * (fbm(x * 1.2, y * 26, 4, 12) - 0.5) + 0.6 * (fbm(x * 30, y * 30, 2, 13) - 0.5); o.m = 'CoCr';
      const tr = Math.floor(y), v = y - tr;
      o.M = v > 0.14 && v < 0.86 ? (hash2(Math.floor(x / 0.25 + hash2(tr, 0, 5) * 8), tr, 44) > 0.5 ? 1 : -1) : 0;
    },
  },
  kpfm: {
    name: 'Aluminium and gold stripes on silicon', short: 'Al / Si / Au', fov: 30, fovMin: 1, fovMax: 80, tilt: [0.12, 0.05],
    truth: { dphi_Al_Au_eV: 1.0 },
    note: 'A <b>work-function standard</b>: 45 nm stripes of aluminium (4.1 eV) and gold (5.1 eV) on silicon. Their contact potential differs by about a volt (less in air, where oxide and adsorbed water screen it): the test sample for surface potential (KPFM) and EFM.',
    sample(x, y, o) {
      const u = mod(x, 12), e = 0.06, al = smooth(0, e, u) * smooth(0, e, 4 - u), au = smooth(6, 6 + e, u) * smooth(0, e, 10 - u);
      o.m = al > 0.5 ? 'Al' : au > 0.5 ? 'Au' : 'Si'; o.dop = 1e16;
      o.h = 45 * Math.max(al, au) + (o.m === 'Al' ? 4.5 * (fbm(x * 22, y * 22, 3, 3) - 0.5) : o.m === 'Au' ? 2.2 * (fbm(x * 35, y * 35, 3, 6) - 0.5) : 0.3 * (fbm(x * 20, y * 20, 2, 7) - 0.5));
    },
  },
  device: {
    name: 'Silicon device cross-section and dopant staircase', short: 'Si device', fov: 12, center: [-4, -0.6], fovMin: 0.5, fovMax: 40, tilt: [0.04, 0.02],
    truth: { staircase_cm3: STAIR },
    note: 'A polished <b>cross-section of a silicon chip</b>. Left: a staircase of n- and p-type layers from 10¹⁵ to 10²⁰ cm⁻³, the calibration for SCM and SSRM. Right: transistors, with heavily doped sources and drains in a p-well, polysilicon gates and oxide isolation. Flat within a nanometre: the contrast is all electrical.',
    sample(x, y, o) {
      o.h = 0.25 * (fbm(x * 30, y * 30, 3, 15) - 0.5); o.m = 'Si';
      if (x < 0) { const i = Math.floor((x + 18) / 1.5); if (i < 0) o.dop = -1e15; else o.dop = i < 6 ? STAIR[i] : -STAIR[i - 6]; return; }
      const u = mod(x, 2) - 1; // transistor centred on u = 0; y > 0 is above the wafer surface
      if (y > 0) { if (Math.abs(u) < 0.18 && y > 0.004 && y < 0.3) o.dop = 1e20; else { o.m = 'SiO2'; o.dop = 0; o.h += 1.6; } return; }
      if (Math.abs(u) > 0.85 && y > -0.4) { o.m = 'SiO2'; o.dop = 0; o.h += 1.6; return; }
      const sd = smooth(0.16, 0.2, Math.abs(u)) * Math.exp(-((y / 0.13) ** 4)) * 1e20, well = 2e17 * Math.exp(-(((y + 0.5) / 0.9) ** 2)) + 1e15;
      o.dop = sd > well ? sd : -well;
    },
  },
  ferro: {
    name: 'PZT ferroelectric thin film', short: 'PZT film', fov: 4, fovMin: 0.3, fovMax: 30, tilt: [0.07, 0.03],
    truth: { d33_pm_V: 60, Vc_V: 3.2 },
    note: 'A 100 nm <b>lead zirconate titanate</b> film on a platinum electrode. Its grains are polarised up or down in a maze of domains that topography does not show. A biased tip makes the film expand or contract (the converse piezoelectric effect), and above the coercive voltage it rewrites the domains.',
    sample(x, y, o) {
      let d1 = 9, d2 = 9;
      cells(x, y, 0.09, 61, (ci, cj, a, b) => { const d = Math.hypot(x - (ci + a) * 0.09, y - (cj + b) * 0.09); if (d < d1) { d2 = d1; d1 = d; } else if (d < d2) d2 = d; });
      o.h = 5 * Math.min(1, (d2 - d1) / 0.03) - 2.5 + 0.8 * (fbm(x * 50, y * 50, 2, 62) - 0.5); o.m = 'PZT';
      o.pg = (fbm(x * 2.6, y * 2.6, 3, 63) - 0.5) * 34;
    },
  },
  oxide: {
    name: 'Thin gate oxide on silicon', short: 'Gate oxide', fov: 2, fovMin: 0.2, fovMax: 30, tilt: [0.04, -0.03],
    truth: { tox_nm: 3.0, tox_field_nm: 6.0 },
    note: 'A <b>3 nm thermal oxide</b> on n-type silicon, with stripes of 6 nm oxide. Smooth to an ångström, but electrically uneven: local thinning and trap-rich weak spots leak first. The tunnelling current is exponential in the thickness, so TUNA maps ångström variations.',
    sample(x, y, o) {
      const u = mod(x, 8), fld = smooth(5, 5.05, u) * smooth(0, 0.05, 8 - u);
      let t = 3 + 3 * fld + 0.14 * (fbm(x * 12, y * 12, 3, 71) - 0.5) * 2;
      cells(x, y, 0.42, 72, (ci, cj, a, b, c) => { if (c > 0.55) return; const d = Math.hypot(x - (ci + a) * 0.42, y - (cj + b) * 0.42) * 1000; t -= (0.35 + 0.9 * c) * Math.exp(-((d / 14) ** 2)); });
      o.tox = Math.max(1, t); o.m = 'SiO2'; o.dop = 1e17; o.h = 3 * fld + 0.16 * (fbm(x * 45, y * 45, 3, 73) - 0.5) * 2;
    },
  },
};

// surface potential a Kelvin probe sees (V): the tip–sample work-function difference, screened in air
export const TIP_PHI = 5.3, AIR_SCREEN = 0.7;
export const surfacePotential = (mat) => AIR_SCREEN * (TIP_PHI - MAT[mat].phi);
