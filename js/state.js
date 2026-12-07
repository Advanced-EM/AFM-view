// Instrument and UI state: one plain object, so a session saves as JSON and the simulator runs headless
// (tools/headless.mjs, tools/afmview-py, tools/afmview-mcp) with exactly the defaults the exhibit uses.
import { newProfile } from './profile.js';

export const defaultState = () => ({
  mode: 'tapping', clarity: 'edu', spec: 'grating', fov: 30, cx: 2.5, cy: 2.5, px: 256, rate: 1,
  // the probe on the holder; probeSeed picks one particular probe out of the box (its true k, f0, Q and tip radius)
  probe: 'tap300', probeSeed: 1,
  // what the operator believes about the probe (null = the nominal value on the box) and the cantilever tune
  calK: null, calS: null, calR: null, drive: null,
  // laser and photodetector alignment knobs (0 = aligned unless a training task hides an offset)
  laserX: 0, laserY: 0, pdV: 0, pdH: 0,
  // feedback
  setF: 2, a0: 50, rsp: 0.7, igain: 2, pgain: 5, pfFreq: 2, pfAmp: 150,
  // display
  chan: 'height', dir: 'trace', flatten: 'plane', curU: 0.5, curV: 0.5,
  // electrical and lift modes
  bias: 3, vac: 2, lift: 50, kpfmMode: 'am', amp: 10, cafmFb: 'contact', darkLift: false, laserOn: true, ssrmF: 5,
  // force spectroscopy
  fvN: 32, ramp: 150, trig: 20,
  // lithography: what to do along the path, with which force (µN) and bias (V), and what has been written so far
  lithoKind: 'scratch', lithoF: 2, lithoV: -8, lithoShape: 'line', path: null, strokes: [],
  speed: 1, paused: false, showLabels: true, showLaser: true, showHood: true, autoRotate: false,
  profile: newProfile('icon'),
  // hidden misalignment added to the knob settings (training tasks); never shown in the controls
  mis: null,
});

// keys a saved session may set (UI-only toggles are left alone)
export const SESSION_KEYS = ['mode', 'clarity', 'spec', 'fov', 'cx', 'cy', 'px', 'rate', 'probe', 'probeSeed', 'calK', 'calS', 'calR', 'drive', 'laserX', 'laserY', 'pdV', 'pdH',
  'setF', 'a0', 'rsp', 'igain', 'pgain', 'pfFreq', 'pfAmp', 'chan', 'dir', 'flatten', 'curU', 'curV', 'bias', 'vac', 'lift', 'kpfmMode', 'amp', 'cafmFb', 'darkLift', 'laserOn', 'ssrmF',
  'fvN', 'ramp', 'trig', 'lithoKind', 'lithoF', 'lithoV', 'lithoShape', 'strokes', 'profile', 'mis'];
