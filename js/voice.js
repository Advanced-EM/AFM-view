// Commands for the AFM, typed in AI mode or spoken (push to talk: hold M, the on-screen panel's Talk button or the
// Console's talk key). The browser's speech recognition turns speech into text; parseCommand() turns text into
// exhibit operations with a small grammar ("tapping mode", "load the polymer blend", "scan size 5 microns",
// "integral gain 3", "setpoint 70 percent", "show phase", "auto tune", "acquire"). Near misses are spell-corrected
// and confirmed first; anything else goes to a connected agent.
//
// parseCommand() is pure and runs in Node too, so the grammar is tested without a browser.
import { CHANNELS, fbOf } from './modes.js';

// the most specific names first: "peak force tapping" is PeakForce, "contact tuna" is TUNA
const MODES = [
  ['setup', /\b(set\s*-?\s*up|alignment|align (and|&) tune|align mode|tune mode)\b|^(align|tune)$/],
  ['pft', /\b(peak\s*-?\s*force( tapping| qnm)?|pft|pf\s*-?\s*qnm|qnm|scan\s*-?\s*asyst mode)\b/],
  ['harmonix', /\b(harmoni\s*x|torsional harmonics?|harmonics?)\b/],
  ['fv', /\b(force\s*-?\s*volume|force (curves?|spectroscopy|mapping)|fv)\b/],
  ['cafm', /\b(tuna|c\s*-?\s*afm|cafm|conductive( afm| atomic force)?|tunnell?ing (afm|current))\b/],
  ['tr', /\b(torsional resonance|torsion mode|tr)\b/],
  ['lfm', /\b(lfm|lateral\s*-?\s*force( microscopy)?|friction( force)?( microscopy)?)\b/],
  ['scm', /\b(scm|scanning capacitance|capacitance)\b/],
  ['ssrm', /\b(ssrm|spreading\s*-?\s*resistance|resistance)\b/],
  ['pfm', /\b(pfm|piezo\s*-?\s*response|piezo\s*-?\s*force)\b/],
  ['mfm', /\b(mfm|magnetic\s*-?\s*force|magnetic (mode|imaging))\b/],
  ['efm', /\b(efm|electric\s*-?\s*force|electrostatic\s*-?\s*force)\b/],
  ['kpfm', /\b(kpfm|k\s*p\s*f\s*m|kelvin( probe)?|surface\s*-?\s*potential|potential)\b/],
  ['litho', /\b(nano\s*-?\s*)?lithograph\w*\b|\b(litho|nano\s*-?\s*manipulation|manipulation)\b/],
  ['tapping', /\b(tapping|tap mode|ac mode|intermittent contact)\b/],
  ['contact', /\bcontact\b/],
];
const SPECS = [
  ['grating', /\b(grating|calibration (standard|grating|sample)|pitch standard|step\s*-?\s*height standard|pits)\b/],
  ['blend', /\b(blend|polymers?|ps\s*-?\s*ldpe|polystyrene|polyethylene)\b/],
  ['hopg', /\b(hopg|graphite|graphene)\b/],
  ['nano', /\b(nano\s*-?\s*particles?|gold (particles?|spheres?|colloids?)|particles)\b/],
  ['disk', /\b(magnetic (disk|disc|medium|media|recording\w*)|hard\s*-?\s*(disk|disc|drive)|disk|disc)\b/],
  ['kpfm', /\b(alumin(i)?um|al\s*-?\s*au|gold stripes?|stripes|work\s*-?\s*function( sample| standard)?|potential (sample|standard))\b/],
  ['device', /\b(device|dopants?( staircase| profile)?|staircase|transistors?|chip|cross\s*-?\s*section)\b/],
  ['ferro', /\b(pzt|ferro\s*-?\s*electric|piezo\s*-?\s*electric film)\b/],
  ['oxide', /\b(gate oxide|thin oxide|oxide)\b/],
];
const PROBES = [
  ['scanasyst', /\b(scan\s*-?\s*asyst|sharp|peak\s*-?\s*force (probe|tip|lever))\b/],
  ['hmx', /\b(hmx|harmoni\s*x|torsional harmonic|offset)\b/],
  ['ptir', /\b(pt\s*-?\s*ir|platinum(\s*-?\s*iridium)?|conductive|metal\s*-?\s*coated)\b/],
  ['mag', /\b(magnetic|co\s*-?\s*cr|cobalt|mesp)\b/],
  ['diamond', /\b(diamond|ddesp)\b/],
  ['tap150', /\b(tap\s*150|150 khz|5 n\/?m|soft tapping|medium)\b/],
  ['tap300', /\b(tap\s*300|300 khz|40 n\/?m|stiff|tapping|silicon)\b/],
  ['contact', /\b(contact|soft|nitride)\b/],
];
// what a visitor calls a channel; "phase" and "amplitude" mean the mode's own (PFM, SCM, MFM, EFM)
const CHANS = [
  ['height', /\b(height( sensor)?|topograph\w*)\b/],
  ['error', /\b((deflection|amplitude|peak force|feedback) error|error( signal| channel)?)\b/],
  ['dcdv', /\b(d\s*c\s*\/?\s*d\s*v|capacitance)\b/],
  ['phase', /\bphase\b/],
  ['friction', /\bfriction\b/], ['lateral', /\blateral( force)?\b/],
  ['modulus', /\b(modulus|stiffness)\b/], ['adhesion', /\badhesion\b/], ['deformation', /\b(deformation|indentation)\b/], ['dissipation', /\bdissipation\b/], ['peak', /\bpeak force\b/],
  ['current', /\bcurrent\b/], ['resistance', /\bresistance\b/], ['mfm', /\b(magnetic|mfm)\b/], ['efm', /\b(electric|efm)\b/], ['potential', /\b(potential|kpfm)\b/], ['amplitude', /\bamplitude\b/],
];
const CHAN_ALIAS = { pfm: { phase: 'pfmphase', amplitude: 'pfmamp' }, scm: { phase: 'dcdvphase', amplitude: 'dcdv' }, mfm: { phase: 'mfm' }, efm: { phase: 'efm' } };
function channelFor(t, mode) {
  let id = CHANS.find(([, re]) => re.test(t))?.[0];
  if (id === 'dcdv' && /\bphase\b/.test(t)) id = 'dcdvphase';
  id = CHAN_ALIAS[mode]?.[id] ?? id;
  return !id || id === 'amplitude' ? null : id;
}
const MODE_NAMES = { setup: 'align and tune', contact: 'contact', tapping: 'tapping', pft: 'PeakForce tapping', lfm: 'lateral force (friction)', harmonix: 'HarmoniX', fv: 'force volume', tr: 'torsional resonance',
  cafm: 'TUNA and conductive AFM', scm: 'scanning capacitance', ssrm: 'spreading resistance', pfm: 'piezoresponse', mfm: 'magnetic force', efm: 'electric force', kpfm: 'surface potential (Kelvin probe)', litho: 'lithography' };
const SPEC_NAMES = { grating: 'the calibration grating', blend: 'the PS–LDPE polymer blend', hopg: 'graphite (HOPG)', nano: 'gold nanoparticles on silicon', disk: 'the magnetic disk', kpfm: 'aluminium and gold stripes on silicon',
  device: 'the silicon device and dopant staircase', ferro: 'the PZT ferroelectric film', oxide: 'the gate oxide' };
const PROBE_NAMES = { contact: 'soft nitride contact lever', scanasyst: 'sharp-tip nitride lever (0.4 N/m)', tap150: 'silicon lever, 5 N/m', tap300: 'silicon lever, 40 N/m', hmx: 'HarmoniX offset-tip lever', ptir: 'conductive PtIr lever', mag: 'magnetic CoCr lever', diamond: 'doped-diamond lever' };
const CHAN_NAMES = { height: 'height', error: 'feedback error', phase: 'phase', lateral: 'lateral force', friction: 'friction', modulus: 'modulus', adhesion: 'adhesion', deformation: 'deformation', dissipation: 'dissipation', peak: 'peak force',
  current: 'current', dcdv: 'dC/dV amplitude', dcdvphase: 'dC/dV phase', resistance: 'spreading resistance', pfmamp: 'PFM amplitude', pfmphase: 'PFM phase', mfm: 'MFM phase', efm: 'EFM phase', potential: 'surface potential' };
const LITHO_NAMES = { scratch: 'plough with force', oxidize: 'local oxidation', pole: 'write ferroelectric domains', push: 'push particles' };

// "minus fifty two point five" → "-52.5"; digits pass through
const SMALL = { zero: 0, oh: 0, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12, thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16, seventeen: 17, eighteen: 18, nineteen: 19 };
const TENS = { twenty: 20, thirty: 30, forty: 40, fifty: 50, sixty: 60, seventy: 70, eighty: 80, ninety: 90 };
function wordsToNumbers(text) {
  const tok = text.split(/\s+/), out = [];
  for (let i = 0; i < tok.length; i++) {
    let j = i, total = 0, cur = 0, any = false, frac = '';
    while (j < tok.length) {
      const w = tok[j];
      if (w in SMALL) cur += SMALL[w];
      else if (w in TENS) cur += TENS[w];
      else if (w === 'hundred' && any) cur *= 100;
      else if (w === 'thousand' && any) { total += cur * 1000; cur = 0; }
      else if ((w === 'point' || w === 'dot') && any && tok[j + 1] in SMALL) { while (tok[j + 1] in SMALL) { frac += SMALL[tok[j + 1]]; j++; } j++; break; }
      else if (w === 'and' && any && (tok[j + 1] in SMALL || tok[j + 1] in TENS)) { j++; continue; }
      else break;
      any = true; j++;
    }
    if (any) { out.push(String(total + cur) + (frac ? `.${frac}` : '')); i = j - 1; } else out.push(tok[i]);
  }
  return out.join(' ').replace(/\b(minus|negative)\s+(?=\d)/g, '-').replace(/\b(plus|positive)\s+(?=\d)/g, '+');
}

export function normalize(text) {
  return wordsToNumbers(String(text).toLowerCase().replace(/[−–—]/g, '-').replace(/(\d)\s*,\s*(\d{3})\b/g, '$1$2').replace(/[,!?()]/g, ' ').replace(/\s+/g, ' ').trim());
}

const NUM = String.raw`([-+]?\d+(?:\.\d+)?)`;
const TO = String.raw`(?:\s+(?:to|of|at|is|=))?\s+`;
const LEN = String.raw`(nm|nanomet\w*|microns?|micromet\w*|µm|um|mm|millimet\w*)`;
const FORCE = String.raw`(nn|nano\s*-?\s*newtons?|un|µn|micro\s*-?\s*newtons?|pn|pico\s*-?\s*newtons?)`;
const num = (s) => +s;
const UM = (v, u = '') => num(v) * (/^(nm|nanomet)/.test(u) ? 1e-3 : /^(mm|millimet)/.test(u) ? 1e3 : 1); // → µm
const NM = (v, u = '') => num(v) * (/^(um|µm|micro)/.test(u) ? 1e3 : /^(mm|millimet)/.test(u) ? 1e6 : 1); // → nm
const NN = (v, u = '') => num(v) * (/^(un|µn|micro)/.test(u) ? 1e3 : /^(pn|pico)/.test(u) ? 1e-3 : 1); // → nN
const R = (s, f) => new RegExp(s, f);

// which measurement a sentence names (js/analyze.js)
function analysisFor(t, ctx) {
  if (/\b(rough\w*|rq|rms)\b/.test(t)) return 'measure_roughness';
  if (/\b(thermal( tune| noise| spectrum)?|spring constant|calibrate the (probe|lever|cantilever))\b/.test(t)) return 'calibrate_probe';
  if (/\b((deflection )?sensitivity|invols|optical lever)\b/.test(t)) return 'calibrate_sensitivity';
  if (/\b(oxide thickness|thickness of the oxide|fowler|nordheim)\b/.test(t)) return 'measure_oxide';
  if (/\b(potential (contrast|difference|step)|work\s*-?\s*function( difference)?|contact potential)\b/.test(t)) return 'measure_potential';
  if (/\b(particles?( size| height| diameter)?s?|tip (radius|size|shape)|diameters?)\b/.test(t)) return 'measure_particles';
  if (/\bfriction\b/.test(t)) return 'measure_friction';
  if (/\b(modulus|moduli|stiffness|elastic\w*|young'?s?)\b/.test(t)) return 'measure_modulus';
  if (/\b(period|bit (length|size|spacing)|track (pitch|spacing)|domain (size|period))\b/.test(t)) return 'measure_period';
  if (/\bpitch\b/.test(t)) return ['mfm', 'kpfm', 'efm'].includes(ctx.mode) ? 'measure_period' : 'calibrate_scanner';
  if (/\b(step( height)?|pit depth|depth|scanner|[xz] calibration)\b/.test(t)) return 'calibrate_scanner';
  return null;
}
const BARE_ANALYSIS = /^(the |a )?(surface )?(roughness|step height|pit depth|thermal tune|spring constant|deflection sensitivity|tip radius|particle (size|height|diameter)s?|oxide thickness|potential contrast|pitch|period|modulus|scanner calibration)$/;
// the mode a calibration is made in (the specimen and the probe stay)
const ANALYSIS_MODE = { calibrate_probe: 'setup', calibrate_sensitivity: 'fv' };

// text → { ops: [...] }, { help: text } or { ask: text }. ctx: { mode, paused, probe, fov, cafmFb } (all optional)
export function parseCommand(raw, ctx = {}) {
  const t = normalize(raw);
  if (!t) return { ops: [] };
  const ops = [];
  const has = (re) => re.test(t);
  const set = (k, v) => ops.push({ op: 'set', k, v });
  const fam = ctx.mode ? fbOf({ mode: ctx.mode, cafmFb: ctx.cafmFb }) : null; // which feedback holds the tip: decides what "setpoint" means
  const question = /^(what|which|how)\b/.test(t);
  let m;

  // help and stop come first: they are short and easy to confuse with other commands
  if (has(/^(help|what can i say|commands|voice commands)\b/)) return { help: HELP };
  if (has(/^(stop|quiet|be quiet|stop talking|shut up|silence)$/)) return { ops: [{ op: 'stopSpeech' }] };
  if (has(/\b(what am i (looking at|seeing)|what is (this|that)|explain( this| that| it)?|describe( this| it)?|tell me about (this|it))\b/)) return { ops: [{ op: 'narrate' }] };

  // measurements (js/analyze.js); a calibration that belongs to another mode goes there first
  const measureVerb = /\b(fit|count|measure|estimate|analy[sz]e|check|find|calibrate|calculate|determine|compute)\b|^(what|which|how (big|large|rough|stiff|thick|deep|wide|high|sharp))\b/;
  const an = analysisFor(t, ctx);
  if (an && (measureVerb.test(t) || BARE_ANALYSIS.test(t) || (t === 'friction' && ctx.mode === 'lfm'))) {
    const need = ANALYSIS_MODE[an];
    return { ops: need && ctx.mode && ctx.mode !== need && !question ? [{ op: 'mode', v: need }, { op: 'analyze', v: an }] : [{ op: 'analyze', v: an }] };
  }
  if (/^(analy[sz]e|analysis|run (an |the )?analysis|measure|calibrate|(measure|analy[sz]e|fit) (this|it|the image))$/.test(t) || (!an && /^(measure|analy[sz]e)\b/.test(t))) return { ops: [{ op: 'analyze' }] };

  // questions go to the agent, even when they mention a setting ("why does a high gain make the image ring?")
  if (has(/^(why|how|when|where|who|which|what|what's|whats|is|are|does|do|did|should|would|will|explain why|tell me (why|how|what))\b/) || /\?\s*$/.test(String(raw))) return { ask: String(raw).trim() };

  // specimen: "load graphite", "put in the grating"
  const specHit = SPECS.find(([, re]) => re.test(t));
  const onSpec = specHit && R(String.raw`\bon (?:the |an? )?(?:${specHit[1].source})`).test(t) && !has(/\b(zoom|cursor|move|cent(er|re))\b/); // "tapping on the grating"
  if (specHit && (onSpec || has(/\b(load|insert|put in|switch to|change to|use|specimen|sample|show me|go to|image the)\b/)) && !has(/\b(work\s*-?\s*function|potential) (difference|contrast)\b/)) ops.push({ op: 'spec', v: specHit[0] });
  const specSet = ops.length > 0;

  // probe: "mount the conductive probe", "use the diamond tip"; "new probe" takes another one of the same type out of the box
  const probeIntent = has(/\b(probes?|tips?|levers?|cantilevers?)\b/) && !has(/\b(tune|tip radius|tip (bias|voltage|force)|lift the tip|land the tip|retract|kelvin probe)\b/);
  if (probeIntent) {
    const hit = PROBES.find(([, re]) => re.test(t)), fresh = has(/\b(new|fresh|another|replace|change the|swap the|worn|blunt|broken)\b/);
    if (hit && has(/\b(mount|load|use|change|switch|install|put|select|take|new|fresh|another|replace|swap)\b/)) ops.push(fresh ? { op: 'probe', v: hit[0], fresh: true } : { op: 'probe', v: hit[0] });
    else if (fresh) ops.push({ op: 'probe', v: ctx.probe, fresh: true });
  }

  // channel on the screen: "show phase", "show the error", "height channel"; the direction and the flattening
  const chan = !specSet && !probeIntent && has(/\b(show|display|view|see|look at|channel)\b/) ? channelFor(t, ctx.mode) : null;
  const chanSet = !!chan && (!ctx.mode || (CHANNELS[ctx.mode] ?? []).some((c) => c[0] === chan));
  // mode: "tapping mode", "switch to peak force", or just the mode name (a phrase that sets a force or a bias is not one)
  const tm = t.replace(/\b(peak\s*-?\s*force|contact force)\b(?=\s+(set\s*-?\s*point|amplitude|frequency|rate|error|of|to|at|is|[-+]?\d))|\bcontact feedback\b/g, ' ');
  const modeHit = MODES.find(([, re]) => re.test(tm));
  // without a verb, the sentence must be the mode's name and nothing else ("erase the lithography" is not a mode change)
  const justName = modeHit && ops.length === (specSet ? 1 : 0) && !(specSet ? tm.replace(R(specHit[1].source, 'g'), ' ') : tm).replace(modeHit[1], ' ').replace(/\b(mode|the|an?|please|afm|microscopy|imaging|on|in|and|with|load|acquire)\b/g, ' ').trim();
  if (modeHit && !chanSet && (!probeIntent || has(/\bmode\b/)) && (has(/\b(switch|go|change|open|mode|take me|let's do|use|start|enter|select|show|image)\b/) || justName)) ops.push({ op: 'mode', v: modeHit[0] });
  if (chanSet) set('chan', chan);
  if (has(/\bretrace\b/)) set('dir', 'retrace');
  else if (has(/\btrace\b/) && (has(/\b(show|display|view|direction)\b/) || t.split(' ').length <= 2)) set('dir', 'trace');
  if (has(/\b(raw( height| data| image)?|no flatten\w*|un\s*-?\s*flatten\w*|flatten\w* off|without flatten\w*)\b/)) set('flatten', 'raw');
  else if (has(/\b(plane\s*-?\s*fit|fit a plane|subtract a plane|plane flatten\w*|flatten (with |by )?(a )?plane)\b/)) set('flatten', 'plane');
  else if (has(/\b(line\s*-?\s*by\s*-?\s*line|flatten|line (flatten\w*|level\w*))\b/)) set('flatten', 'line');

  // scan: size, rate, lines
  if ((m = t.match(R(String.raw`\b(?:scan (?:size|range|area|width)|field of view|field|fov|image size)${TO}${NUM}\s*${LEN}?`))) || (m = t.match(R(String.raw`\bscan\s+${NUM}\s*${LEN}`))) || (m = t.match(R(String.raw`(?:^|\s)${NUM}\s*${LEN}\s+(?:scan|field|image|square|area|fov)\b`)))) set('fov', Math.abs(UM(m[1], m[2] ?? 'um')));
  else if (has(/\bzoom in\b|\b(smaller|reduce the|decrease the) scan( size)?\b|\bmagnify\b/)) ops.push({ op: 'zoom', f: 0.5 });
  else if (has(/\bzoom out\b|\b(larger|bigger|increase the) scan( size)?\b/)) ops.push({ op: 'zoom', f: 2 });
  if ((m = t.match(R(String.raw`\b(?:(?:scan |line )?rate|scan speed)${TO}${NUM}`))) && !has(/\bpeak\s*-?\s*force (frequency|rate)\b/) || (m = t.match(/(?:^|\s)(\d+(?:\.\d+)?)\s*(?:hz|hertz|lines? per second)\b/))) set('rate', Math.abs(num(m[1])));
  else if (has(/\b(scan faster|faster scan|speed up the scan)\b/)) ops.push({ op: 'scale', k: 'rate', f: 2 });
  else if (has(/\b(scan slower|slower scan|slow down( the scan)?|slow scan)\b/)) ops.push({ op: 'scale', k: 'rate', f: 0.5 });
  if ((m = t.match(/\b(\d{3})\s*(?:lines|pixels|samples|px)\b/)) || (m = t.match(R(String.raw`\b(?:lines|pixels|samples(?: per line)?|resolution)${TO}(\d{2,4})\b`)))) set('px', num(m[1]));

  // feedback: gains, setpoint, amplitudes
  if ((m = t.match(R(String.raw`\b(?:integral|i)\s*-?\s*gain${TO}${NUM}`)))) set('igain', Math.abs(num(m[1])));
  if ((m = t.match(R(String.raw`\b(?:proportional|p)\s*-?\s*gain${TO}${NUM}`)))) set('pgain', Math.abs(num(m[1])));
  if ((m = t.match(R(String.raw`\b(?:amplitude set\s*-?\s*point|set\s*-?\s*point (?:ratio|amplitude))${TO}${NUM}\s*(%|percent)?`)))) set('rsp', Math.abs(num(m[1])) / (m[2] || Math.abs(num(m[1])) > 1 ? 100 : 1));
  else if ((m = t.match(R(String.raw`\b(set\s*-?\s*point force|(?:deflection |force |peak\s*-?\s*force |contact force )?set\s*-?\s*point|peak\s*-?\s*force|imaging force|contact force)${TO}${NUM}\s*(%|percent|${FORCE.slice(1, -1)})?`)))) {
    const v = Math.abs(num(m[2])), u = m[3] ?? '';
    if (/^(%|percent)/.test(u)) set('rsp', v / 100);
    else if (u || /force|deflection/.test(m[1]) || !(fam ? ['tap', 'tr'].includes(fam) : v <= 1)) { if (ctx.mode === 'ssrm') set('ssrmF', NN(v, u) / 1000); else set('setF', NN(v, u)); }
    else set('rsp', v > 1 ? v / 100 : v);
  }
  if ((m = t.match(R(String.raw`\bpeak\s*-?\s*force amplitude${TO}${NUM}\s*${LEN}?`)))) set('pfAmp', Math.abs(NM(m[1], m[2])));
  else if ((m = t.match(R(String.raw`\b(?:(?:drive|free|target|tapping|oscillation) amplitude|^amplitude)${TO}${NUM}\s*${LEN}?`)))) set('a0', Math.abs(NM(m[1], m[2])));
  if ((m = t.match(R(String.raw`\bpeak\s*-?\s*force (?:frequency|rate)${TO}${NUM}\s*(khz|kilohertz|hz|hertz)?`)))) set('pfFreq', Math.abs(num(m[1])) / (/^h/.test(m[2] ?? 'k') ? 1000 : 1));
  if ((m = t.match(R(String.raw`\bdrive frequency${TO}${NUM}`))) || (m = t.match(R(String.raw`\bdrive${TO}${NUM}\s*(?:khz|kilohertz)`)))) set('drive', Math.abs(num(m[1])));

  // lift and electrical modes
  if ((m = t.match(R(String.raw`\blift(?: scan)?(?: height)?${TO}${NUM}\s*${LEN}?`)))) set('lift', Math.abs(NM(m[1], m[2])));
  const volts = (v, u) => num(v) / (/^(mv|milli)/.test(u ?? '') ? 1000 : 1);
  if ((m = t.match(R(String.raw`\b(?:ac (?:bias|voltage|drive|amplitude)|drive voltage|modulation(?: voltage| amplitude)?)${TO}${NUM}\s*(mv|millivolts?)?`)))) set('vac', Math.abs(volts(m[1], m[2])));
  else if ((m = t.match(R(String.raw`\b(?:litho\w*|writing|write|oxidation|poling|tip) (?:bias|voltage)${TO}${NUM}`)))) set('lithoV', num(m[1]));
  else if ((m = t.match(R(String.raw`\b(?:bias|voltage)${TO}${NUM}\s*(mv|millivolts?)?`))) || (m = t.match(/(?:^|\s)([-+]?\d+(?:\.\d+)?)\s*(mv|millivolts?|v|volts?)\b/))) set(ctx.mode === 'litho' ? 'lithoV' : 'bias', volts(m[1], m[2]));
  if ((m = t.match(R(String.raw`\b(?:amplifier|current amplifier|pre\s*-?\s*amp(?:lifier)?|tuna|current)\s*(?:gain|sensitivity|range)${TO}${NUM}\s*(pa|na|µa|ua)?`)))) set('amp', Math.abs(num(m[1])) * (/^n/.test(m[2] ?? '') ? 1e3 : /^(µ|u)/.test(m[2] ?? '') ? 1e6 : 1));
  if (has(/\b(fm\s*-?\s*kpfm|kpfm fm|frequency\s*-?\s*modulat\w*|fm mode)\b/)) set('kpfmMode', 'fm');
  else if (has(/\b(am\s*-?\s*kpfm|kpfm am|amplitude\s*-?\s*modulat\w*|am mode)\b/)) set('kpfmMode', 'am');
  if (has(/\b(tr\s*-?\s*tuna|torsional (tuna|feedback))\b/)) { if (ctx.mode && ctx.mode !== 'cafm' && !ops.some((o) => o.op === 'mode')) ops.push({ op: 'mode', v: 'cafm' }); set('cafmFb', 'tr'); }
  else if (has(/\bcontact (tuna|feedback)\b/)) set('cafmFb', 'contact');
  if (has(/\bdark lift\b/)) set('darkLift', !has(/\bdark lift off\b|\b(no|without|turn off|disable)( the)? dark lift\b/));
  if (has(/\blaser off\b|\b(turn|switch) off the laser\b|\b(turn|switch) the laser off\b/)) set('laserOn', false);
  else if (has(/\blaser on\b|\b(turn|switch) on the laser\b|\b(turn|switch) the laser on\b/)) set('laserOn', true);

  // force spectroscopy and forces in micronewtons (SSRM, lithography)
  if ((m = t.match(R(String.raw`\b(?:litho\w*|writing|write|scratch\w*|plough\w*|plow\w*) force${TO}${NUM}\s*${FORCE}?`)))) set('lithoF', Math.abs(NN(m[1], m[2] ?? 'un')) / 1000);
  else if ((m = t.match(R(String.raw`\b(?:ssrm|tip|normal) force${TO}${NUM}\s*${FORCE}?`))) || (m = t.match(R(String.raw`\bforce${TO}${NUM}\s*(un|µn|micro\s*-?\s*newtons?)`)))) set(ctx.mode === 'litho' ? 'lithoF' : 'ssrmF', Math.abs(NN(m[1], m[2] ?? 'un')) / 1000);
  if ((m = t.match(R(String.raw`\btrigger(?: force| threshold)?${TO}${NUM}\s*${FORCE}?`)))) set('trig', Math.abs(NN(m[1], m[2])));
  if ((m = t.match(R(String.raw`\bramp(?: size| range| distance| height)?${TO}${NUM}\s*${LEN}?`)))) set('ramp', Math.abs(NM(m[1], m[2])));
  if ((m = t.match(/\b(16|32|64)\s*(?:x|by|times)\s*(?:16|32|64)\b/)) || (m = t.match(/\b(16|32|64)\s*(?:force )?(?:curves|points)\b/)) || (m = t.match(R(String.raw`\b(?:force\s*-?\s*volume|fv) (?:grid|size|points)${TO}(\d+)`)))) set('fvN', num(m[1]));

  // set-up: laser and photodetector knobs, the cantilever tune
  for (const ax of ['x', 'y']) if ((m = t.match(R(String.raw`\blaser\s*${ax}${TO}${NUM}`)))) set(ax === 'x' ? 'laserX' : 'laserY', num(m[1]));
  if ((m = t.match(R(String.raw`\b(?:photo\s*-?\s*)?(?:detector|diode|pd)\s*(vertical|horizontal|v|h)${TO}${NUM}`)))) set(/^v/.test(m[1]) ? 'pdV' : 'pdH', num(m[2]));
  if (has(/\b(auto\s*-?\s*tune|tune (the |my )?(cantilever|lever|probe|drive)|re\s*-?\s*tune|cantilever tune)\b/)) ops.push({ op: 'action', v: 'autotune', said: 'Cantilever tuned' });
  if (has(/\b(auto\s*-?\s*align|align (the |my )?(laser|photo\s*-?\s*detector|detector|optics|beam)|cent(er|re) the (laser|spot|photo\s*-?\s*detector|detector))\b/)) ops.push({ op: 'action', v: 'autoalign', said: 'Laser and photodetector aligned' });

  // raise, lower, double, halve: a step on whatever the sentence names
  if (!/\d/.test(t) && !has(/\b(move|stage|cursor|scan (faster|slower))\b/) && !ops.some((o) => o.op === 'zoom' || o.op === 'scale')) {
    const f = has(/\b(double|twice)\b/) ? 2 : has(/\b(halve|half)\b/) ? 0.5 : has(/\b(raise|increase|more|higher|turn up|bigger|larger|stronger)\b/) ? 1.5 : has(/\b(lower|decrease|reduce|less|turn down|smaller|weaker)\b/) ? 1 / 1.5 : 0;
    const sp = fam && !['tap', 'tr'].includes(fam) ? 'setF' : 'rsp';
    const k = !f ? null : has(/\bproportional\b|\bp\s*-?\s*gain\b/) ? 'pgain' : has(/\b(gains?|feedback)\b/) ? 'igain' : has(/\b(scan )?(rate|speed)\b/) ? 'rate' : has(/\bset\s*-?\s*point\b/) ? sp
      : has(/\bamplitude\b/) ? 'a0' : has(/\blift\b/) ? 'lift' : has(/\b(bias|voltage)\b/) ? 'bias' : has(/\bforce\b/) ? 'setF' : has(/\b(scan size|field( of view)?)\b/) ? 'fov' : null;
    // the amplitude setpoint is a ratio below 1: step it gently
    if (k) ops.push({ op: 'scale', k, f: k === 'rsp' && f !== 2 && f !== 0.5 ? (f > 1 ? 1.1 : 0.9) : f });
  }

  // stage and cursor
  if (has(/\b(cursor|cross\s*-?\s*hair|marker)\b/)) {
    if ((m = t.match(R(String.raw`${NUM}\s+(?:and\s+|by\s+)?${NUM}`)))) { const s = Math.max(Math.abs(num(m[1])), Math.abs(num(m[2]))) > 1 ? 100 : 1; ops.push({ op: 'cursor', u: Math.abs(num(m[1])) / s, v: Math.abs(num(m[2])) / s }); }
    else if (has(/\b(cent(er|re)|middle|left|right|top|bottom|up|down)\b/)) ops.push({ op: 'cursor', u: has(/\bleft\b/) ? 0.25 : has(/\bright\b/) ? 0.75 : 0.5, v: has(/\b(top|up)\b/) ? 0.25 : has(/\b(bottom|down)\b/) ? 0.75 : 0.5 });
  } else if ((m = t.match(R(String.raw`\b(?:stage|move|go)(?: the stage)?\s+to\s+(?:x\s*=?\s*)?${NUM}\s*(?:µm|um|microns?)?\s+(?:and\s+)?(?:y\s*=?\s*)?${NUM}`)))) ops.push({ op: 'stageTo', x: num(m[1]), y: num(m[2]) });
  else if ((m = t.match(R(String.raw`\b(?:move|go|pan|shift|stage|step)(?: the (?:stage|sample|scan|tip|image))?\s+(left|right|up|down)(?:\s+(?:by\s+)?${NUM}\s*${LEN}?)?`)))) {
    const d = m[2] !== undefined ? Math.abs(UM(m[2], m[3] ?? 'um')) : ctx.fov ? +(ctx.fov / 4).toPrecision(3) : 1;
    ops.push({ op: 'stage', dx: m[1] === 'left' ? -d : m[1] === 'right' ? d : 0, dy: m[1] === 'up' ? d : m[1] === 'down' ? -d : 0 });
  }

  // scanning: engage, withdraw, pause, restart
  if (has(/\b(engage|approach the surface|start (the )?scan(ning)?|begin scan(ning)?|land the tip|resume|unpause|continue scanning)\b/)) ops.push({ op: 'engage', v: true });
  else if (has(/\b(withdraw|retract( the tip)?|disengage|stop (the )?scan(ning)?|lift the tip)\b/)) ops.push({ op: 'engage', v: false });
  else if (has(/^pause$|\b(pause|freeze)( the)? (scan(ning)?|frame|image)\b/)) ops.push(ctx.paused ? { op: 'engage', v: false } : { op: 'action', v: 'pause', said: 'Scan paused' });
  if (has(/\b(restart|redo|new)( the| a)? (scan|frame|image)\b|\b(rescan|scan again|start over)\b/)) ops.push({ op: 'action', v: 'restart', said: 'Frame restarted' });

  // lithography: choose what the tip does, write along the path, erase
  if (has(/\b(erase|clear|undo)( all)?( the)? (lithograph\w*|litho|patterns?|writing|strokes?|lines?|marks?|scratch(es)?|path)\b|^erase$/)) ops.push({ op: 'action', v: 'erase', said: 'Lithography erased' });
  else {
    const kind = has(/\b(scratch\w*|plough\w*|plow\w*)\b/) ? 'scratch' : has(/\b(oxidi[sz]\w*|oxidation|anodic)\b/) ? 'oxidize' : has(/\b(pole|poling|domains?)\b/) ? 'pole' : has(/\b(push\w*|nudge)\b/) ? 'push' : null;
    const go = has(/\bwrite\b|\balong the (path|line)\b/) || (kind && /^\S+( it| now| the (path|line|surface|particles?|domains?))?$/.test(t));
    if (kind && !has(/\bforce\b|\b(bias|voltage)\b/) && (go || has(/\b(use|select|choose|kind|set|switch to|tool)\b/))) set('lithoKind', kind);
    if (go && !has(/\bforce\b|\b(bias|voltage)\b/)) ops.push({ op: 'write' });
  }

  // view
  if (has(/\b(realistic|real mode|physically realistic|real noise)\b/)) set('clarity', 'real');
  else if (has(/\b(educational|textbook|clean view|clarity mode|ideal view)\b/)) set('clarity', 'edu');
  if ((m = t.match(R(String.raw`\b(?:simulation |animation |playback |display )?speed${TO}${NUM}`))) && !ops.some((o) => o.k === 'rate')) set('speed', Math.abs(num(m[1])));
  if (has(/\b(show|turn on) (the )?labels\b/)) set('showLabels', true);
  else if (has(/\b(hide|turn off) (the )?labels\b/)) set('showLabels', false);
  if (has(/\bshow (the )?(laser|beam)( beam| path| light)?\b/)) set('showLaser', true);
  else if (has(/\bhide (the )?(laser|beam)( beam| path| light)?\b/)) set('showLaser', false);
  if (has(/\b(show|close|put on) (the )?(hood|enclosure|cover)\b/)) set('showHood', true);
  else if (has(/\b(hide|open|remove|take off) (the )?(hood|enclosure|cover)\b/)) set('showHood', false);
  if (has(/\b(stop|no) (auto\s*-?\s*)?rotat\w*\b|\bauto\s*-?\s*rotat\w* off\b/)) set('autoRotate', false);
  else if (has(/\bauto\s*-?\s*rotat\w*\b|\brotate the (view|model|camera|microscope)\b|\bstart rotating\b/)) set('autoRotate', true);
  if (has(/\b(training|training mode|start a task)\b/)) ops.push({ op: 'training' });
  if (has(/\bnext mode\b/)) ops.push({ op: 'cycle', d: 1 });
  else if (has(/\bprevious mode\b|\blast mode\b/)) ops.push({ op: 'cycle', d: -1 });
  if (has(/\b(export|download)( the)? (data|numpy|npz|channels)\b|^export$/)) ops.push({ op: 'export' });

  // acquisition (last, so "switch to tapping and acquire" sets the mode first)
  if (has(/\b(acquire|capture|snap|photo)\b|\b(take|record|grab|save)\s+(an?\s+|the\s+|this\s+)?(image|picture|photo|frame|scan|map|shot|acquisition)\b/)) ops.push({ op: 'acquire' });

  return ops.length ? { ops } : { ask: String(raw).trim() };
}

export const HELP = 'Try: "tapping mode", "load the polymer blend", "mount the conductive probe", "scan size 5 microns", "scan rate 2 hertz", "512 lines", "integral gain 3", "setpoint 70 percent", "show phase", "lift height 30 nm", "auto tune", "engage", "acquire". Measure: "measure roughness", "step height", "thermal tune", "deflection sensitivity", "measure the modulus", "tip radius". Or ask a question.';
const ANALYSIS_NAMES = { measure_roughness: 'Measure the roughness', calibrate_scanner: 'Measure step height and pitch (scanner calibration)', measure_particles: 'Measure the particles and the tip radius', calibrate_probe: 'Thermal tune: the spring constant',
  calibrate_sensitivity: 'Deflection sensitivity from a force curve', measure_modulus: 'Measure the modulus of each phase', measure_friction: 'Measure the friction', measure_period: 'Measure the period of the pattern', measure_potential: 'Measure the potential contrast', measure_oxide: 'Oxide thickness from the I–V curve' };
// the datalist of the command bar
export const EXAMPLES = ['tapping mode', 'peak force tapping', 'load the polymer blend', 'mount the conductive probe', 'scan size 5 microns', 'scan rate 2 hertz', '512 lines', 'integral gain 3', 'setpoint 70 percent',
  'show phase', 'lift height 30 nm', 'sample bias 2 volts', 'auto tune', 'engage', 'measure roughness', 'acquire'];
// more of the grammar, for suggesting the closest command to a near miss
const PHRASES = [...EXAMPLES, 'contact mode', 'lateral force', 'force volume', 'torsional resonance', 'tuna', 'scanning capacitance', 'spreading resistance', 'piezoresponse', 'magnetic force', 'electric force', 'surface potential', 'lithography', 'align and tune',
  'load the grating', 'load graphite', 'load gold nanoparticles', 'load the magnetic disk', 'load the aluminium gold stripes', 'load the silicon device', 'load the ferroelectric', 'load the gate oxide', 'mount the diamond probe', 'mount the magnetic probe', 'new probe',
  '500 nm scan', 'zoom in', 'zoom out', 'proportional gain 10', 'raise the integral gain', 'lower the setpoint', 'scan slower', 'setpoint 5 nanonewtons', 'peak force 10 nanonewtons', 'drive amplitude 80 nm', 'peak force amplitude 100 nm',
  'ac bias 3 volts', 'amplifier gain 1000', 'frequency modulation', 'tr tuna', 'dark lift on', 'trigger force 20 nanonewtons', 'ramp size 200 nm', '32 by 32 curves', 'show height', 'show the error', 'show modulus', 'show adhesion', 'show current', 'show potential',
  'show retrace', 'plane fit', 'flatten', 'raw height', 'move left', 'move up by 2 microns', 'cursor to the centre', 'align the laser', 'withdraw', 'pause', 'restart the scan', 'write along the path', 'erase the lithography', 'realistic', 'textbook',
  'step height', 'calibrate the scanner', 'thermal tune', 'spring constant', 'deflection sensitivity', 'measure the modulus', 'measure friction', 'tip radius', 'measure the pitch', 'potential contrast', 'oxide thickness', 'analyze',
  'next mode', 'export the data', 'training', 'what am I looking at?', 'help'];

// ------------------------------------------------------------------ near misses: correct, suggest, then confirm
const STOP = new Set(['the', 'a', 'an', 'to', 'of', 'in', 'on', 'at', 'is', 'are', 'me', 'please', 'can', 'you', 'it', 'this', 'and', 'my', 'for', 'with', 'now']);
const EXTRA = ['tapping', 'contact', 'peak', 'force', 'peakforce', 'lateral', 'friction', 'harmonix', 'volume', 'curves', 'torsional', 'resonance', 'tuna', 'conductive', 'capacitance', 'spreading', 'resistance', 'piezoresponse', 'pfm', 'mfm', 'efm', 'kpfm', 'kelvin',
  'magnetic', 'electric', 'potential', 'lithography', 'manipulation', 'align', 'setup', 'tune', 'autotune', 'grating', 'blend', 'polymer', 'graphite', 'hopg', 'nanoparticles', 'particles', 'disk', 'aluminium', 'aluminum', 'stripes', 'device', 'dopant', 'staircase',
  'ferroelectric', 'pzt', 'oxide', 'probe', 'tip', 'lever', 'cantilever', 'diamond', 'platinum', 'nitride', 'scan', 'size', 'rate', 'lines', 'pixels', 'integral', 'proportional', 'gain', 'gains', 'setpoint', 'amplitude', 'drive', 'frequency', 'lift', 'height',
  'bias', 'voltage', 'amplifier', 'trigger', 'ramp', 'laser', 'detector', 'photodetector', 'phase', 'error', 'modulus', 'adhesion', 'deformation', 'dissipation', 'current', 'trace', 'retrace', 'flatten', 'plane', 'raw', 'cursor', 'centre', 'center', 'stage', 'move',
  'left', 'right', 'engage', 'withdraw', 'pause', 'resume', 'restart', 'frame', 'write', 'scratch', 'oxidize', 'push', 'erase', 'path', 'roughness', 'step', 'pitch', 'period', 'thermal', 'spring', 'constant', 'deflection', 'sensitivity', 'radius', 'thickness', 'contrast',
  'calibrate', 'scanner', 'acquire', 'capture', 'labels', 'hood', 'export', 'analyze', 'measure', 'load', 'mount', 'switch', 'show', 'hide', 'realistic', 'textbook', 'educational', 'training', 'explain', 'zoom', 'raise', 'lower', 'double', 'halve', 'faster', 'slower',
  'nm', 'hz', 'hertz', 'khz', 'volts', 'microns', 'nanometers', 'nanonewtons', 'micronewtons', 'percent', 'minus', 'plus', 'more', 'less', 'out', 'next', 'previous', 'mode', 'help', 'stop', 'which', 'what', 'turn', 'off', 'dark', 'new'];
let VOCAB = null;
const vocab = () => VOCAB ?? (VOCAB = new Set([...PHRASES.flatMap((e) => normalize(e).split(' ')), ...EXTRA].filter((w) => !/\d/.test(w))));
function lev(a, b) {
  const m = a.length, n = b.length, d = Array.from({ length: m + 1 }, (_, i) => [i, ...Array(n).fill(0)]);
  for (let j = 1; j <= n; j++) d[0][j] = j;
  for (let i = 1; i <= m; i++) for (let j = 1; j <= n; j++) d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
  return d[m][n];
}
const wsim = (a, b) => 1 - lev(a, b) / Math.max(a.length, b.length);

// replace misspelled words by the closest vocabulary word ("swich to taping" → "switch to tapping")
export function correct(raw) {
  const words = normalize(raw).split(' '), V = vocab();
  let changed = false;
  const out = words.map((w) => {
    if (w.length < 3 || /\d/.test(w) || STOP.has(w) || V.has(w)) return w;
    let best = w, bs = 0;
    for (const v of V) { const sc = wsim(w, v); if (sc > bs) { bs = sc; best = v; } }
    if (bs >= 0.6 && best !== w) { changed = true; return best; }
    return w;
  });
  return { text: out.join(' '), changed };
}

// the closest known commands, with the visitor's own numbers carried over
function closestExamples(raw, ctx, k = 3) {
  const inW = normalize(raw).split(' ').filter((w) => !STOP.has(w));
  const nums = inW.filter((w) => /^[-+]?\d/.test(w));
  const scored = PHRASES.map((ex) => {
    const exW = normalize(ex).split(' ').filter((w) => !STOP.has(w) && !/\d/.test(w));
    if (!exW.length) return [ex, 0];
    const sc = exW.reduce((a, w) => a + Math.max(0, ...inW.map((x) => wsim(w, x))), 0) / exW.length;
    let n = 0, text = ex;
    if (nums.length) text = ex.replace(/[-+]?\d+(\.\d+)?/g, (m) => (n < nums.length ? nums[n++] : m));
    return [text, sc];
  }).filter(([, sc]) => sc >= 0.55).sort((a, b) => b[1] - a[1]);
  const seen = new Set(), out = [];
  for (const [text] of scored) {
    if (seen.has(text)) continue; seen.add(text);
    const r = parseCommand(text, ctx);
    if (r.ops?.length) out.push({ text, ops: r.ops });
    if (out.length >= k) break;
  }
  return out;
}

const QUESTION = /^(why|how|when|where|who|which|what|is|are|does|do|did|should|would|will|explain|tell me)\b/;
// exact command → run; near miss → options to confirm; otherwise a question for the agent
export function interpret(raw, ctx = {}) {
  const r = parseCommand(raw, ctx);
  if (r.ops) return { exact: true, ops: r.ops };
  if (r.help) return { help: r.help };
  const c = correct(raw);
  if (c.changed) { const r2 = parseCommand(c.text, ctx); if (r2.ops) return { exact: false, options: [{ text: c.text, ops: r2.ops }] }; }
  const isQuestion = QUESTION.test(normalize(raw)) || /\?\s*$/.test(raw);
  const options = isQuestion && ctx.agent ? [] : closestExamples(c.text, ctx);
  return options.length ? { exact: false, options, question: isQuestion } : { ask: String(raw).trim() };
}

// describe what an op did, for the caption
export function describe(op) {
  const f = (v, d = 2) => +(+v).toFixed(d);
  const onOff = (name) => () => `${name} ${op.v ? 'on' : 'off'}`;
  switch (op.op) {
    case 'mode': return `Mode: ${MODE_NAMES[op.v] ?? op.v}`;
    case 'spec': return `Specimen: ${SPEC_NAMES[op.v] ?? op.v}`;
    case 'probe': return `${op.fresh ? 'New probe' : 'Probe'}: ${PROBE_NAMES[op.v] ?? op.v ?? 'the same type'}`;
    case 'set': return ({ fov: () => `Scan size ${op.v >= 1 ? `${f(op.v, 2)} µm` : `${f(op.v * 1000, 0)} nm`}`, rate: () => `Scan rate ${f(op.v)} Hz`, px: () => `${op.v} lines`, igain: () => `Integral gain ${f(op.v, 3)}`, pgain: () => `Proportional gain ${f(op.v)}`,
      rsp: () => `Amplitude setpoint ${f(op.v * 100, 1)} % of free`, a0: () => `Drive amplitude ${f(op.v, 1)} nm`, setF: () => `Force setpoint ${f(op.v, 3)} nN`, pfAmp: () => `PeakForce amplitude ${f(op.v, 0)} nm`, pfFreq: () => `PeakForce frequency ${op.v} kHz`,
      lift: () => `Lift height ${f(op.v, 0)} nm`, bias: () => `Sample bias ${f(op.v)} V`, vac: () => `AC bias ${f(op.v)} V`, amp: () => `Current amplifier ${op.v >= 1000 ? `${op.v / 1000} nA/V` : `${op.v} pA/V`}`, ssrmF: () => `SSRM force ${f(op.v)} µN`,
      ramp: () => `Ramp size ${f(op.v, 0)} nm`, trig: () => `Trigger force ${f(op.v)} nN`, fvN: () => `Force volume ${op.v} × ${op.v} curves`, lithoF: () => `Lithography force ${f(op.v)} µN`, lithoV: () => `Lithography bias ${f(op.v, 1)} V`,
      drive: () => (op.v == null ? 'Drive frequency from the auto tune' : `Drive frequency ${f(op.v, 3)} kHz`), laserX: () => `Laser X ${f(op.v, 3)}`, laserY: () => `Laser Y ${f(op.v, 3)}`, pdV: () => `Photodetector vertical ${f(op.v, 3)}`, pdH: () => `Photodetector horizontal ${f(op.v, 3)}`,
      speed: () => `Display speed ×${f(op.v)}`, clarity: () => (op.v === 'real' ? 'Physically realistic view' : 'Educational view'), chan: () => `Channel: ${CHAN_NAMES[op.v] ?? op.v}`, dir: () => (op.v === 'retrace' ? 'Showing retrace' : 'Showing trace'),
      flatten: () => ({ raw: 'Height as recorded (no flattening)', plane: 'Plane fit', line: 'Flattened line by line' })[op.v] ?? `Flatten ${op.v}`, kpfmMode: () => (op.v === 'fm' ? 'Frequency-modulated KPFM' : 'Amplitude-modulated KPFM'),
      cafmFb: () => (op.v === 'tr' ? 'TR-TUNA (torsional feedback)' : 'Contact feedback'), darkLift: onOff('Dark lift'), laserOn: onOff('Laser'), lithoKind: () => `Lithography: ${LITHO_NAMES[op.v] ?? op.v}`,
      showLabels: onOff('Labels'), showLaser: () => (op.v ? 'Laser beam shown' : 'Laser beam hidden'), showHood: () => (op.v ? 'Hood closed' : 'Hood open'), autoRotate: onOff('Auto-rotate'),
      calK: () => (op.v == null ? 'Spring constant: the value on the box' : `Spring constant ${f(op.v, 4)} N/m`), calS: () => (op.v == null ? 'Deflection sensitivity: nominal' : `Deflection sensitivity ${f(op.v, 2)} nm/V`),
      calR: () => (op.v == null ? 'Tip radius: nominal' : `Tip radius ${f(op.v, 1)} nm`) }[op.k] ?? (() => `${op.k} ${op.v}`))();
    case 'zoom': return op.f < 1 ? 'Zoom in' : 'Zoom out';
    case 'scale': return `${op.f > 1 ? (op.f === 2 ? 'Doubled' : 'Raised') : op.f === 0.5 ? 'Halved' : 'Lowered'} the ${{ igain: 'integral gain', pgain: 'proportional gain', rate: 'scan rate', rsp: 'amplitude setpoint', setF: 'force setpoint', a0: 'drive amplitude', lift: 'lift height', bias: 'bias', fov: 'scan size' }[op.k] ?? op.k}`;
    case 'stage': return `Stage moved ${[op.dx ? `${f(Math.abs(op.dx), 3)} µm ${op.dx > 0 ? 'right' : 'left'}` : '', op.dy ? `${f(Math.abs(op.dy), 3)} µm ${op.dy > 0 ? 'up' : 'down'}` : ''].filter(Boolean).join(', ')}`;
    case 'stageTo': return `Stage at (${f(op.x, 3)}, ${f(op.y, 3)}) µm`;
    case 'cursor': return `Cursor at (${f(op.u)}, ${f(op.v)}) of the image`;
    case 'action': return op.said ?? { pause: 'Scan paused or resumed', autotune: 'Cantilever tuned', autoalign: 'Laser and photodetector aligned', restart: 'Frame restarted', erase: 'Lithography erased' }[op.v] ?? op.v;
    case 'engage': return op.v ? 'Engaged: scanning' : 'Withdrawn: scan stopped';
    case 'write': return op.error ?? (op.result?.done ? `Wrote: ${op.result.done}` : 'Writing along the path');
    case 'acquire': return 'Acquired';
    case 'narrate': return 'Explaining this mode';
    case 'training': return 'Training';
    case 'help': return HELP;
    // the measured values only: the true ones are in op.result for whoever may show them
    case 'analyze': return op.result?.rows ? `${op.result.title}: ${op.result.rows.map((r) => `${r.label} ${r.text}`).join('; ')}` : op.error ?? ANALYSIS_NAMES[op.v] ?? 'Measure what is on screen';
    case 'cycle': return op.d > 0 ? 'Next mode' : 'Previous mode';
    case 'export': return 'Exporting the data';
    case 'stopSpeech': return 'Stopped';
    default: return '';
  }
}

// ------------------------------------------------------------------------------------------------ browser side
const store = (k, v) => { try { if (v === undefined) return localStorage.getItem(k); localStorage.setItem(k, v); } catch { /* private mode */ } return null; };

export class Voice {
  // api: { ctx(), run(op), agent: { connected, utterance(text) }, onEvent(kind, data) }
  constructor(api) {
    this.api = api; this.rec = null; this.listening = false; this.text = ''; this.final = '';
    const R = typeof window !== 'undefined' && (window.SpeechRecognition || window.webkitSpeechRecognition);
    this.Recognition = R || null;
  }
  get supported() { return !!this.Recognition; }

  // the first time: say what happens to the audio, and ask
  consent() {
    if (store('afm-voice-ok') === '1') return Promise.resolve(true);
    return new Promise((resolve) => {
      const m = this.bubble(`<b>Voice commands</b><p>Hold <kbd>M</kbd> (or the Talk key) and speak; release to send. Your browser's speech recognition turns it into text. In Chrome and Edge the audio is sent to Google's or Microsoft's speech service; Safari may process it on the device. Nothing is recorded by this exhibit, and the microphone is only on while you hold the key.</p>
        <div class="vrow"><button class="btn primary" id="vOk">Turn on voice</button><button class="btn" id="vNo">Not now</button></div>`, true);
      m.querySelector('#vOk').onclick = () => { store('afm-voice-ok', '1'); this.hide(); resolve(true); };
      m.querySelector('#vNo').onclick = () => { this.hide(); resolve(false); };
    });
  }

  async start() {
    if (this.listening) return;
    if (!this.supported) { this.bubble('<b>Voice commands</b><p>This browser has no speech recognition. Use Chrome, Edge or Safari, or type a command below.</p>' + this.typeBox()); this.wireType(); return; }
    if (!(await this.consent())) return;
    const rec = new this.Recognition();
    rec.lang = 'en-US'; rec.interimResults = true; rec.continuous = true; rec.maxAlternatives = 1;
    this.text = ''; this.final = ''; this.rec = rec; this.listening = true;
    rec.onresult = (e) => {
      let interim = '';
      for (let i = e.resultIndex; i < e.results.length; i++) { const r = e.results[i]; if (r.isFinal) this.final += r[0].transcript + ' '; else interim += r[0].transcript; }
      this.text = (this.final + interim).trim();
      this.bubble(`<span class="mic on"></span><i>${esc(this.text) || 'Listening…'}</i>`);
    };
    rec.onerror = (e) => { if (e.error !== 'aborted' && e.error !== 'no-speech') this.bubble(`<b>Voice</b><p>${e.error === 'not-allowed' ? 'Microphone access was blocked. Allow it in the browser\'s site settings to use voice.' : `Speech recognition stopped (${esc(e.error)}).`}</p>`); this.listening = false; };
    rec.onend = () => { const said = (this.final || this.text).trim(); this.listening = false; this.rec = null; if (this.releasing) { this.releasing = false; this.handle(said); } };
    this.bubble('<span class="mic on"></span><i>Listening…</i>');
    this.api.onEvent?.('listening', true);
    try { rec.start(); } catch { this.listening = false; }
  }
  stop() {
    if (!this.rec) return;
    this.releasing = true;
    try { this.rec.stop(); } catch { /* already stopped */ }
    this.api.onEvent?.('listening', false);
  }

  // run a sentence: exact commands run; near misses are confirmed first; everything else goes to the agent
  handle(text, typed = false) {
    text = String(text ?? '').trim();
    if (!text) { if (!typed) this.flash('<i>Didn\'t hear anything.</i>'); return; }
    const t = normalize(text);
    if (this.pending && Date.now() < this.pending.until) {
      // ("the second one" arrives here as "the second 1": number words are already digits)
      const p = this.pending, pick = /^(yes|yeah|yep|yup|correct|right|ok|okay|sure|do it|go( ahead)?|confirm|y|1|(the )?first( one| 1)?)$/.test(t) ? 0
        : /^(2|(the )?second( one| 1)?)$/.test(t) ? 1 : /^(3|(the )?third( one| 1)?)$/.test(t) ? 2 : -1;
      if (pick >= 0 && p.options[pick]) { this.pending = null; this.runOps(p.options[pick].ops, p.options[pick].text, typed); return; }
      if (/^(no|nope|n|cancel|never mind|nevermind|wrong|neither|none)$/.test(t)) { this.pending = null; this.flash('<i>Cancelled.</i>', 2000); return; }
      this.pending = null; // a new sentence replaces the question
    }
    const r = interpret(text, { ...this.api.ctx(), agent: !!this.api.agent?.connected });
    if (r.exact) { this.runOps(r.ops, text, typed); return; }
    if (r.help) { this.api.onEvent?.('voice', { intent: 'help', ok: true }); this.flash(`<span class="mic${typed ? ' typed' : ''}"></span><i>“${esc(text)}”</i><b>${esc(r.help)}</b>`, 12000); return; }
    if (r.options) { this.confirm(text, r.options, typed); return; }
    this.api.onEvent?.('voice', { intent: 'ask', ok: !!this.api.agent?.connected });
    if (this.api.agent?.connected) { this.api.agent.utterance(text); this.flash(`<span class="mic${typed ? ' typed' : ''}"></span><i>“${esc(text)}”</i><b>Asked the agent…</b>`, 4000); }
    else this.flash(`<span class="mic${typed ? ' typed' : ''}"></span><i>“${esc(text)}”</i><p>That isn't a command I know. ${esc(HELP)}</p>`, 9000);
  }

  runOps(ops, text, typed) {
    const lines = ops.map((op) => { this.api.run(op); return describe(op); }).filter(Boolean);
    this.api.onEvent?.('voice', { intent: ops.map((o) => o.op + (o.v !== undefined && o.v !== null ? `:${o.v}` : o.k ? `:${o.k}` : '')).join(','), ok: true });
    const long = ops.some((o) => o.op === 'help' || o.op === 'analyze' || o.op === 'write');
    this.flash(`<span class="mic${typed ? ' typed' : ''}"></span><i>“${esc(text)}”</i><b>${esc(lines.join(' · '))}</b>`, long ? 12000 : 3500);
  }

  // "Did you mean …?" with buttons; answer by clicking, or by saying/typing yes, no, or "the second one"
  confirm(text, options, typed) {
    this.pending = { options, until: Date.now() + 30000 };
    const agentBtn = this.api.agent?.connected ? '<button class="btn" data-c="agent">Ask the agent instead</button>' : '';
    const el = this.bubble(`<span class="mic${typed ? ' typed' : ''}"></span><i>“${esc(text)}”</i><b>Did you mean${options.length > 1 ? ' one of these' : ''}?</b>
      <div class="vrow">${options.map((o, i) => `<button class="btn${i ? '' : ' primary'}" data-c="${i}">${esc(o.text)} <small>${esc(o.ops.map(describe).join(' · '))}</small></button>`).join('')}
      <button class="btn" data-c="no">No</button>${agentBtn}</div><p>Click, or say or type “yes”${options.length > 1 ? ', “the second one”' : ''} or “no”.</p>`, true);
    el.querySelectorAll('[data-c]').forEach((b) => { b.onclick = () => {
      const c = b.dataset.c, p = this.pending; this.pending = null;
      if (c === 'no') this.flash('<i>Cancelled.</i>', 2000);
      else if (c === 'agent') { this.api.agent.utterance(text); this.flash(`<i>“${esc(text)}”</i><b>Asked the agent…</b>`, 4000); }
      else if (p?.options[+c]) this.runOps(p.options[+c].ops, p.options[+c].text, typed);
    }; });
    this.tm = setTimeout(() => { if (this.pending) { this.pending = null; this.hide(); } }, 30000);
  }

  // Esc: cancel a question, stop listening, close the caption
  escape() {
    this.pending = null; clearTimeout(this.tm);
    if (this.rec) { this.releasing = false; try { this.rec.abort(); } catch { /* not running */ } this.rec = null; this.listening = false; this.api.onEvent?.('listening', false); }
    this.hide();
  }

  typeBox() { return '<form class="vtype"><input id="vText" type="text" placeholder="Type a command, e.g. integral gain 3" autocomplete="off"><button class="btn">Send</button></form>'; }
  wireType() { const f = this.el?.querySelector('form.vtype'); if (f) f.onsubmit = (e) => { e.preventDefault(); const v = f.querySelector('input').value; this.handle(v); }; }

  bubble(html, sticky = false) {
    if (!this.el) { this.el = document.createElement('div'); this.el.id = 'voiceBubble'; this.el.className = 'card voicebubble'; this.el.setAttribute('role', 'status'); document.body.appendChild(this.el); }
    clearTimeout(this.tm); this.el.innerHTML = html; this.el.hidden = false; this.sticky = sticky;
    return this.el;
  }
  // hold keeps captions up (tools/shots.mjs takes screenshots of them)
  flash(html, ms = 3500) { this.bubble(html); if (!this.hold) this.tm = setTimeout(() => this.hide(), ms); }
  hide() { if (this.el) this.el.hidden = true; }
}

const esc = (s) => String(s).replace(/[<>&"]/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;' })[c]);
