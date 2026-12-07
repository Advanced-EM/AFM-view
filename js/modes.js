// The operating modes of the AFM, what each one records, and which probe and specimen it needs.
// (The list follows the SPM modes of a large-sample tip-scanning AFM such as the Bruker Dimension Icon.)

// id, button label, subtitle, group
export const MODE_LIST = [
  ['setup', 'Align & tune', 'laser, photodetector and cantilever tune', 'Set-up'],
  ['contact', 'Contact', 'constant deflection', 'Topography'], ['tapping', 'Tapping', 'amplitude feedback, phase imaging', 'Topography'], ['pft', 'PeakForce', 'a force curve at every pixel', 'Topography'],
  ['lfm', 'LFM', 'lateral force, friction', 'Mechanical'], ['harmonix', 'HarmoniX', 'torsional harmonics', 'Mechanical'], ['fv', 'Force volume', 'force spectroscopy', 'Mechanical'], ['tr', 'TR mode', 'torsional resonance', 'Mechanical'],
  ['cafm', 'TUNA · C-AFM', 'tunnelling and conductive AFM', 'Electrical'], ['scm', 'SCM', 'scanning capacitance', 'Electrical'], ['ssrm', 'SSRM', 'spreading resistance', 'Electrical'], ['pfm', 'PFM', 'piezoresponse', 'Electrical'],
  ['mfm', 'MFM', 'magnetic force', 'Lift'], ['efm', 'EFM', 'electric force', 'Lift'], ['kpfm', 'Potential', 'surface potential (Kelvin probe)', 'Lift'],
  ['litho', 'Lithography', 'nanolithography and manipulation', 'Write'],
];
export const MODES = MODE_LIST.map((m) => m[0]);
export const MODE_KEYS = "`1234567890-=\\;'";
export const MODE_NAME = Object.fromEntries(MODE_LIST.map((m) => [m[0], m[1]]));

// which feedback keeps the tip on the surface: contact (deflection), tap (amplitude), pft (peak force), tr (torsional amplitude)
export function fbOf(S) {
  const m = S.mode;
  if (m === 'setup') return null;
  if (m === 'cafm') return S.cafmFb === 'tr' ? 'tr' : 'contact';
  return { contact: 'contact', lfm: 'contact', scm: 'contact', ssrm: 'contact', pfm: 'contact', pft: 'pft', fv: 'fv', tr: 'tr' }[m] ?? 'tap';
}
export const LIFT = ['mfm', 'efm', 'kpfm'];

// channels: id, label, unit, colour table, scaling ('lin', 'log' or 'sym' = symmetric about zero)
const HEIGHT = ['height', 'Height', 'nm', 'afm', 'lin'];
export const CHANNELS = {
  setup: [],
  contact: [HEIGHT, ['error', 'Deflection error', 'mV', 'gray', 'sym'], ['lateral', 'Lateral force', 'nN', 'gray', 'sym']],
  tapping: [HEIGHT, ['error', 'Amplitude error', 'mV', 'gray', 'sym'], ['phase', 'Phase', '°', 'phase', 'lin']],
  pft: [HEIGHT, ['error', 'Peak force error', 'nN', 'gray', 'sym'], ['modulus', 'DMT modulus', 'GPa', 'heat', 'log'], ['adhesion', 'Adhesion', 'nN', 'ice', 'lin'], ['deformation', 'Deformation', 'nm', 'ice', 'lin'], ['dissipation', 'Dissipation', 'eV', 'heat', 'lin']],
  lfm: [HEIGHT, ['lateral', 'Lateral force', 'nN', 'gray', 'sym'], ['friction', 'Friction (trace − retrace)/2', 'nN', 'heat', 'lin']],
  harmonix: [HEIGHT, ['phase', 'Phase', '°', 'phase', 'lin'], ['modulus', 'Stiffness (DMT modulus)', 'GPa', 'heat', 'log'], ['adhesion', 'Adhesion', 'nN', 'ice', 'lin'], ['dissipation', 'Dissipation', 'eV', 'heat', 'lin'], ['peak', 'Peak force', 'nN', 'ice', 'lin']],
  fv: [HEIGHT, ['modulus', 'DMT modulus', 'GPa', 'heat', 'log'], ['adhesion', 'Adhesion', 'nN', 'ice', 'lin']],
  tr: [HEIGHT, ['error', 'TR amplitude error', 'mV', 'gray', 'sym'], ['phase', 'TR phase', '°', 'phase', 'lin']],
  cafm: [HEIGHT, ['current', 'Current', 'pA', 'heat', 'slog']],
  scm: [HEIGHT, ['dcdv', 'dC/dV amplitude', 'a.u.', 'ice', 'lin'], ['dcdvphase', 'dC/dV phase', '°', 'phase', 'lin']],
  ssrm: [HEIGHT, ['resistance', 'Spreading resistance', 'log₁₀ Ω', 'heat', 'lin']],
  pfm: [HEIGHT, ['pfmamp', 'PFM amplitude', 'pm', 'ice', 'lin'], ['pfmphase', 'PFM phase', '°', 'phase', 'lin']],
  mfm: [HEIGHT, ['mfm', 'MFM phase (lift)', '°', 'gray', 'sym']],
  efm: [HEIGHT, ['efm', 'EFM phase (lift)', '°', 'gray', 'lin']],
  kpfm: [HEIGHT, ['potential', 'Surface potential', 'V', 'heat', 'lin']],
  litho: [HEIGHT, ['error', 'Amplitude error', 'mV', 'gray', 'sym'], ['phase', 'Phase', '°', 'phase', 'lin']],
};
// the channel a mode is about
export const MAIN_CHANNEL = { contact: 'height', tapping: 'height', pft: 'modulus', lfm: 'friction', harmonix: 'modulus', fv: 'modulus', tr: 'height', cafm: 'current', scm: 'dcdv', ssrm: 'resistance', pfm: 'pfmphase', mfm: 'mfm', efm: 'efm', kpfm: 'potential', litho: 'height' };
export const channelDef = (mode, id) => (CHANNELS[mode] ?? []).find((c) => c[0] === id) ?? CHANNELS[mode]?.[0] ?? HEIGHT;

// probes a mode works with (the first is mounted when the mode is chosen with an unsuitable one)
export const PROBE_FOR = {
  setup: null, contact: ['contact', 'scanasyst', 'ptir'], lfm: ['contact', 'scanasyst'], tapping: ['tap300', 'tap150', 'hmx', 'ptir', 'mag', 'diamond'],
  pft: ['tap150', 'scanasyst', 'ptir'], harmonix: ['hmx'], fv: ['tap150', 'scanasyst', 'contact', 'tap300', 'ptir', 'diamond'], tr: ['tap150', 'ptir', 'mag'],
  cafm: ['ptir', 'diamond', 'mag'], scm: ['ptir', 'diamond'], ssrm: ['diamond'], pfm: ['ptir', 'diamond'], mfm: ['mag'], efm: ['ptir', 'mag', 'diamond'], kpfm: ['ptir', 'mag'],
  litho: ['diamond', 'ptir', 'tap300'],
};
// specimens a mode needs (the first is loaded when the current one gives it nothing to see)
export const SPEC_FOR = {
  pft: ['blend', 'nano', 'hopg', 'kpfm', 'ferro', 'oxide', 'disk', 'device'], harmonix: ['blend'], tr: ['blend', 'hopg', 'disk', 'ferro', 'oxide', 'device', 'nano'],
  cafm: ['oxide', 'nano', 'device', 'kpfm', 'hopg'], scm: ['device'], ssrm: ['device'], pfm: ['ferro'], mfm: ['disk'],
  efm: ['kpfm', 'nano', 'oxide', 'device', 'hopg'], kpfm: ['kpfm', 'nano', 'oxide', 'device', 'hopg'], lfm: ['hopg', 'blend', 'grating', 'kpfm', 'nano', 'disk'],
};
// what lithography does on each specimen: scratch (plough with force), oxidize (local anodic oxidation), pole (ferroelectric
// domain writing), push (move a nanoparticle)
export const LITHO_KINDS = { blend: ['scratch'], grating: ['scratch'], hopg: ['scratch'], disk: ['scratch'], kpfm: ['scratch', 'oxidize'], device: ['oxidize', 'scratch'], oxide: ['oxidize', 'scratch'], ferro: ['pole', 'scratch'], nano: ['push', 'oxidize'] };
export const LITHO_NAME = { scratch: 'Plough (force)', oxidize: 'Oxidize (bias)', pole: 'Write domains (bias)', push: 'Push particles' };
