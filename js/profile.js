// Instrument profile: the numbers that make the simulator a twin of one particular AFM.
// Everything that is a property of the instrument (not of today's probe or settings) lives here, so it can be
// calibrated from data, saved with a session and exchanged as JSON.
//
//  scanner: xyRange (µm), zRange (µm), closedLoop (position sensors linearise the scan), hyst (open-loop hysteresis,
//    fraction of the scan), bow (nm of scanner bow at the corner of a 100 µm scan)
//  calibration: xCal, yCal, zCal = true / nominal displacement; ortho = X–Y orthogonality error (°)
//  feedback: gain = what one unit of this instrument's integral and proportional gain is worth in the twin's units
//    (1 = the twin's own scale; fitted from measured scans, see calibrate.js)
//  noise and drift: zNoise (nm RMS height noise in the imaging bandwidth), drift (nm/min lateral thermal drift)
export const PROFILE_FORMAT = 'afm-view-profile/1';

const COMMON = { xCal: 1, yCal: 1, zCal: 1, ortho: 0, gain: 1 };
export const PRESETS = {
  // a large-sample, tip-scanning AFM (Bruker Dimension Icon class): height noise below 30 pm in TappingMode,
  // drift below 200 pm per minute, closed-loop scanning
  icon: { ...COMMON, name: 'Large-sample tip-scanning AFM (Dimension Icon class)', scanner: 'closed-loop flexure scanner, tip scanning', xyRange: 90, zRange: 10, closedLoop: true, hyst: 0, bow: 0.4, zNoise: 0.03, drift: 0.2 },
  tube: { ...COMMON, name: 'Open-loop piezo-tube AFM', scanner: 'piezo tube, open loop', xyRange: 125, zRange: 5, closedLoop: false, hyst: 0.05, bow: 14, zNoise: 0.04, drift: 2.5 },
  compact: { ...COMMON, name: 'Compact teaching AFM', scanner: 'closed-loop flexure, sample scanning', xyRange: 30, zRange: 4, closedLoop: true, hyst: 0, bow: 1.5, zNoise: 0.15, drift: 6 },
};

// editable fields: key, label, unit, min, max
export const FIELDS = [
  ['xyRange', 'XY scan range', 'µm', 5, 200], ['zRange', 'Z range', 'µm', 1, 30], ['zNoise', 'Height noise (RMS)', 'nm', 0.005, 2], ['drift', 'Lateral drift', 'nm/min', 0, 100],
  ['hyst', 'Open-loop hysteresis', 'fraction', 0, 0.2], ['bow', 'Scanner bow (100 µm scan)', 'nm', 0, 100],
  ['xCal', 'X calibration (true / nominal)', '×', 0.7, 1.4], ['yCal', 'Y calibration (true / nominal)', '×', 0.7, 1.4], ['zCal', 'Z calibration (true / nominal)', '×', 0.7, 1.4], ['ortho', 'Orthogonality error', '°', -5, 5],
  ['gain', 'Feedback gain scale (twin / instrument)', '×', 0.005, 200],
];

export const newProfile = (key = 'icon') => ({ format: PROFILE_FORMAT, preset: key, calibrated: {}, ...structuredClone(PRESETS[key]) });

// a profile from a file: keep known fields, fill the rest from its preset, refuse values out of range
export function sanitizeProfile(o) {
  if (!o || typeof o !== 'object') throw new Error('not a profile');
  const base = newProfile(PRESETS[o.preset] ? o.preset : 'icon');
  for (const k of Object.keys(base)) if (k in o && typeof o[k] === typeof base[k] && typeof o[k] !== 'object') base[k] = o[k];
  if (typeof o.name === 'string') base.name = o.name.slice(0, 120);
  if (typeof o.scanner === 'string') base.scanner = o.scanner.slice(0, 80);
  if (o.calibrated && typeof o.calibrated === 'object') base.calibrated = JSON.parse(JSON.stringify(o.calibrated));
  for (const [k, label, , lo, hi] of FIELDS) if (!(base[k] >= lo && base[k] <= hi)) throw new Error(`${label} out of range (${base[k]})`);
  return base;
}

// a "mystery" scanner for practising calibration: the same preset with hidden, plausible miscalibrations
export function mysteryProfile(rng, key = 'icon') {
  const p = newProfile(key), u = (a, b) => a + (b - a) * rng();
  Object.assign(p, { xCal: +u(0.93, 1.07).toFixed(4), yCal: +u(0.93, 1.07).toFixed(4), zCal: +u(0.9, 1.1).toFixed(4), ortho: +u(-1.5, 1.5).toFixed(2) });
  p.name = 'Mystery instrument'; p.preset = key; p.mystery = true;
  return p;
}
