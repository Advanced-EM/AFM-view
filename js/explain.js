// What each mode shows, what each control changes, and the instrument readout.
import * as P from './physics.js';
import { fmtLen, num } from './render2d.js';
import { fbOf, MODE_NAME, LITHO_NAME, channelDef } from './modes.js';
import { KI_GAIN } from './sim.js';

const f1 = (v) => v.toFixed(1), f2 = (v) => v.toFixed(2);
const pix = (S) => (S.fov * 1000) / S.px;
const speed = (S) => 2 * S.fov * S.rate; // µm/s
const frameTime = (S) => { const t = S.px / S.rate; return t >= 90 ? `${f1(t / 60)} min` : `${Math.round(t)} s`; };
// the tap at the setpoint, from the cantilever table of the first material in the field
function tapOp(sim, S) {
  const T = sim.mt?.find((t) => t?.apd)?.apd; if (!T) return null;
  const Asp = S.rsp * S.a0 * sim.cal.crS; let i = 0; for (let k = 0; k < T.n; k++) if (T.A[k] >= Asp) i = k;
  return { F: T.F[i], d: T.d[i], ph: T.ph[i], Ed: T.Ed[i] * P.AJ_EV, gap: T.gap[i] };
}
const here = (sim) => { const o = {}; try { sim.sampleAt(sim.S.cx, sim.S.cy, o); } catch { o.m = 'Si'; } return P.MAT[o.m] ?? P.MAT.Si; };
const stiffness = (pr) => `${num(pr.kNom)} N/m`;

export function modeInfo(S, sim) {
  const pr = sim.probe, cal = sim.cal, fl = sim.flags ?? {}, m = here(sim), op = fbOf(S) === 'tap' ? tapOp(sim, S) : null;
  const scan = ['Pixel', `${num(pix(S))} nm`, `${fmtLen(S.fov)} in ${S.px} lines`], rate = ['Tip speed', `${num(speed(S))} µm/s`, `${S.rate} Hz, frame in ${frameTime(S)}`];
  switch (S.mode) {
    case 'setup': { const o = sim.optics; return {
      title: 'Before the scan: <em>laser, detector, tune</em>',
      body: `An AFM measures forces with a <b>cantilever</b>: a silicon beam a tenth of a millimetre long with a sharp tip at its end. A laser reflects off its back onto a <b>four-quadrant photodetector</b>, an optical lever that turns a nanometre of bending into millivolts. First steer the laser onto the end of the lever until the <b>sum</b> signal is at its maximum, then centre the reflected spot so the <b>vertical</b> and <b>horizontal</b> deflections read zero. For the dynamic modes, sweep the drive frequency to find the lever's <b>resonance</b> and set the drive just below the peak. The thermal noise spectrum (right, below) is the lever shaking at k<sub>B</sub>T: its area gives the <b>spring constant</b>.`,
      stats: [['Sum', `${(o.sum * 100).toFixed(0)} %`, o.sum > 0.9 ? 'laser on the lever' : 'steer the laser'], ['Deflection', `${f2(o.vert)} / ${f2(o.horz)} V`, 'vertical / horizontal'], ['Drive', `${f2(sim.drive)} kHz`, `Q ≈ ${Math.round(pr.Q)}, ${stiffness(pr)} nominal`]],
    }; }
    case 'contact': return {
      title: 'Dragging a tip: <em>contact mode</em>',
      body: `The tip touches the surface all the time. The feedback moves the scanner in Z to keep the cantilever's <b>deflection</b>, and so the force F = k·d, at the setpoint; the image is the Z motion that was needed. Soft levers (below 1 N/m) keep the force at nanonewtons, and with a stiff contact and low noise this is the mode that resolves <b>atomic lattices</b>. Its cost is the <b>lateral force</b>: the tip drags, so it wears, it pushes loose particles and it smears soft samples. The force curve on the right shows the adhesion that holds the tip down even at zero setpoint, most of it the capillary neck of adsorbed water.`,
      stats: [['Force', `${num(S.setF)} nN`, `+ ${num(P.Fadh(m, pr.R))} nN adhesion`], ['Contact radius', `${num(Math.sqrt(pr.R * P.indent(S.setF * cal.crF, P.Ered(m, pr.Et), pr.R, P.Fadh(m, pr.R))))} nm`, `Hertz + DMT on ${m.name.toLowerCase()}`], scan],
    };
    case 'tapping': return {
      title: 'Touching <em>once per cycle</em>',
      body: `The cantilever is driven at its resonance and taps the surface at the bottom of every swing. Each tap removes a little energy, so the <b>amplitude</b> drops as the tip comes closer (right, below): the feedback moves Z to keep the amplitude at the setpoint, and Z is the topography. Because the tip is not dragged, lateral forces nearly vanish, which is why TappingMode replaced contact for most samples. The <b>amplitude error</b> shows what the loop missed (edges), and the <b>phase</b> of the oscillation shifts with the energy lost per tap, mapping stiffness, adhesion and viscoelasticity. Gains too low smear the edges; too high and the loop rings, then oscillates.`,
      stats: [['Peak force of a tap', op ? `${num(op.F)} nN` : '—', op ? `indents ${num(op.d)} nm` : ''], ['Amplitude', `${num(S.rsp * S.a0)} nm`, `${Math.round(S.rsp * 100)} % of ${S.a0} nm free`], ['Tracking error', `${num((fl.rmsErr ?? 0) * 1000 / pr.invols)} mV`, fl.ring > 0.3 ? 'the loop is ringing' : `${rate[1]} tip speed`]],
    };
    case 'pft': return {
      title: 'A force curve <em>at every pixel</em>',
      body: `PeakForce Tapping moves the tip in and out of contact at a few kilohertz, far below the lever's resonance, so the cantilever follows quasi-statically and its deflection is the <b>force</b>, at every instant. The feedback holds the <b>peak force</b> of each cycle at the setpoint: piconewtons to nanonewtons, directly controlled, which protects tips and soft samples and lets the tip reach the bottom of narrow trenches. Every cycle is a complete force curve: its slope gives the <b>modulus</b> (DMT fit), its minimum the <b>adhesion</b>, the indentation the <b>deformation</b> and the enclosed area the <b>dissipation</b>. Quantitative values need the lever's spring constant, the deflection sensitivity and the tip radius.`,
      stats: [['Peak force', `${num(S.setF)} nN`, `${S.pfFreq} kHz, ±${S.pfAmp} nm`], ['Deformation', `${num(fl.def ?? 0)} nm`, (fl.def ?? 1) < 0.25 ? 'too small to fit a modulus' : 'mean over the last line'], ['Assumed calibration', `${num(cal.k)} N/m`, `${num(cal.s)} nm/V, R ${num(cal.R)} nm`]],
    };
    case 'lfm': return {
      title: 'Feeling <em>friction</em>',
      body: `In contact mode, scanning <b>across</b> the lever's long axis lets friction twist it, and the photodetector's left–right signal measures that <b>torsion</b>. The lateral signal flips sign with the scan direction, while a slope tilts the tip the same way in both directions, so half the difference of trace and retrace is the <b>friction force</b> and the topography cancels (the friction loop, right). Friction follows the load, including the adhesion: μ(F + F<sub>adh</sub>). It tells materials apart, shows step edges, and at a few nanometres on graphite the tip <b>sticks and slips</b> from one lattice site to the next.`,
      stats: [['Load', `${num(S.setF)} nN`, `+ ${num(P.Fadh(m, pr.R))} nN adhesion`], ['Friction coefficient', f2(m.mu), m.name], scan],
    };
    case 'harmonix': return {
      title: 'Force curves from <em>torsional harmonics</em>',
      body: `A tapping tip strikes the surface for a few percent of each cycle, and that short pulse holds the whole force–distance curve. A normal lever cannot show it, because its flexural response has no bandwidth above the drive frequency. The <b>HarmoniX</b> lever has its tip <b>off the long axis</b>, so every tap also twists it, and the stiff, fast torsional mode passes some fifteen harmonics of the drive. From them the force waveform of each tap is rebuilt in real time and fitted for <b>stiffness, adhesion, dissipation and peak force</b>, while ordinary tapping feedback keeps tracking the surface.`,
      stats: [['Peak force', op ? `${num(op.F / cal.crF)} nN` : '—', 'from the rebuilt waveform'], ['Dissipation', op ? `${num(op.Ed)} eV` : '—', 'per tap'], ['Phase', op ? `${f1(op.ph)}°` : '—', 'the flexural channel']],
    };
    case 'fv': return {
      title: 'Spectroscopy on a grid: <em>force volume</em>',
      body: `At every point of a grid the scanner stops, pushes the tip in until the force reaches the <b>trigger</b>, and pulls it back: a full <b>force–distance curve</b>. On approach the lever snaps into contact, then bends as the piezo pushes on; on retraction <b>adhesion</b> holds it until it snaps off. On a hard surface the tip cannot indent, so the lever bends exactly as far as the piezo moves: the slope calibrates the <b>deflection sensitivity</b> (nm per volt). On softer surfaces the curve is shallower, and the difference is the <b>indentation</b>, fitted with the DMT model for the modulus. Slower than PeakForce, but each curve is clean and complete.`,
      stats: [['Grid', `${S.fvN} × ${S.fvN}`, `${num((S.fov * 1000) / S.fvN)} nm apart`], ['Trigger', `${num(S.trig)} nN`, `ramp ${S.ramp} nm`], ['Assumed calibration', `${num(cal.k)} N/m`, `${num(cal.s)} nm/V, R ${num(cal.R)} nm`]],
    };
    case 'tr': return {
      title: 'Twisting the lever: <em>torsional resonance</em>',
      body: `Instead of tapping up and down, TRmode drives the cantilever's <b>torsional resonance</b>, so the tip dithers <b>sideways</b> by a nanometre or less, parallel to the surface. A few nanometres from the surface the lateral interaction damps that motion, and the feedback holds the torsional amplitude. The tip stays in the near field all the time without pressing in, and the TR <b>phase</b> responds to in-plane properties: friction, shear stiffness, anisotropy. It also keeps a conductive tip at a steady, tiny distance, which is what TR-TUNA uses. Its short interaction range makes it a mode for flat samples and slow scans.`,
      stats: [['Torsional resonance', `${num(pr.ft)} kHz`, `flexural ${num(pr.f0)} kHz`], ['Setpoint', `${Math.round(S.rsp * 100)} %`, 'of the free torsional amplitude'], rate],
    };
    case 'cafm': { const tr = S.cafmFb === 'tr'; return {
      title: tr ? 'Current without contact force: <em>TR-TUNA</em>' : 'Current through the tip: <em>TUNA and conductive AFM</em>',
      body: `A conductive tip scans in ${tr ? '<b>torsional resonance</b> feedback, hovering in the near field' : '<b>contact</b>'} while a DC bias drives current between tip and sample. The same measurement spans a huge range and takes two names: <b>TUNA</b> (tunnelling AFM) uses an amplifier for femtoamps to picoamps, to map leakage through thin dielectrics, where current depends exponentially on the oxide thickness (Fowler–Nordheim); <b>C-AFM</b> covers picoamps to microamps on conductors and semiconductors. Stop on a point for an <b>I–V curve</b> (right). The deflection laser makes photocurrent in silicon: <b>Dark Lift</b> records the current in a second pass with the laser off${tr ? '. TR feedback avoids the wear and the pushing of a dragged tip on soft or loosely bound samples' : ''}.`,
      stats: [['Bias', `${f2(S.bias)} V`, 'on the sample'], ['Amplifier', P.AMPS[S.amp]?.name ?? '', `saturates at ${num(S.amp * 10)} pA`], [tr ? 'Feedback' : 'Force', tr ? 'TR mode' : `${num(S.setF)} nN`, S.darkLift ? 'Dark Lift: laser off' : 'laser on']],
    }; }
    case 'scm': return {
      title: 'Carriers under the tip: <em>scanning capacitance</em>',
      body: `The tip, the native oxide and the silicon form a tiny <b>MOS capacitor</b>. An AC bias alternately accumulates and depletes carriers under the tip, and a gigahertz resonant sensor measures the change of capacitance, <b>dC/dV</b>. Lightly doped silicon depletes easily, so its signal is <b>large</b>; heavily doped silicon hardly responds. The sign (the lock-in phase) tells <b>n-type from p-type</b>. SCM draws two-dimensional dopant profiles of devices from about 10¹⁵ to 10²⁰ cm⁻³, with the junctions where the phase flips. The response is not monotonic everywhere and depends on the oxide, so it is calibrated on a staircase sample.`,
      stats: [['AC bias', `${f1(S.vac)} V`, 'modulates the depletion'], ['DC bias', `${f2(S.bias)} V`, 'set near flat-band'], scan],
    };
    case 'ssrm': return {
      title: 'Resistance under a diamond tip: <em>SSRM</em>',
      body: `A hard, <b>doped-diamond</b> tip is pressed into silicon with micronewtons, enough to transform the silicon under it into a metallic phase and make an intimate contact. With a DC bias, a <b>logarithmic amplifier</b> measures the current over six decades. Almost all the resistance sits in the first tens of nanometres around the contact, the <b>spreading resistance</b> R ≈ ρ/4a, so the map follows the local resistivity and, through it, the <b>carrier concentration</b>. Unlike SCM it is monotonic from 10¹⁵ to 10²⁰ cm⁻³ and resolves a few nanometres, at the price of a scratched cross-section and a worn tip.`,
      stats: [['Force', `${num(S.ssrmF)} µN`, S.ssrmF < 2 ? 'too low: contact resistance' : 'forms the contact'], ['Bias', `${f2(S.bias)} V`, 'DC'], ['Contact radius', `${num(Math.sqrt((S.ssrmF * 1000) / (Math.PI * 12)))} nm`, 'sets the resolution']],
    };
    case 'pfm': return {
      title: 'Domains that move the tip: <em>piezoresponse</em>',
      body: `In a <b>ferroelectric</b>, an electric field makes the lattice expand or contract (the converse piezoelectric effect). A conductive tip in contact applies an AC voltage, and the surface under it rises and falls by picometres; a lock-in picks that motion out of the deflection. The <b>amplitude</b> gives the local d₃₃, and the <b>phase</b> tells whether the polarisation points up or down: domains of opposite polarisation move in antiphase, with dark lines of zero amplitude at the walls. A DC bias above the coercive voltage <b>switches</b> the polarisation under the tip (the hysteresis loop, right), which is how domains are written.`,
      stats: [['AC drive', `${f1(S.vac)} V`, 'on the tip'], ['Response', `${num((here(sim).d33 ?? 0) * S.vac)} pm`, `d₃₃ ≈ ${here(sim).d33 ?? 0} pm/V`], ['Coercive voltage', `${here(sim).Vc ?? '—'} V`, 'switches the domain']],
    };
    case 'mfm': return {
      title: 'Stray fields above the surface: <em>magnetic force</em>',
      body: `Every line is scanned twice (<b>LiftMode</b>). The first pass records the topography in TappingMode; the second retraces that profile at a set <b>lift height</b> with the feedback off, so the tip–surface distance stays constant and short-range forces drop out. What is left acts over tens of nanometres: the <b>magnetic force</b> between the cobalt–chromium coated tip and the sample's stray field. Its gradient shifts the lever's resonance, read as a <b>phase</b> shift. The image shows where the field changes: bit transitions and domain walls, not the domains themselves. Lifting higher is gentler on both magnets but blurs the image.`,
      stats: [['Lift height', `${S.lift} nm`, 'second pass'], ['Resolution', `≈ ${num(S.lift + pr.R + 15)} nm`, 'lift + tip + overcoat'], ['Tip', pr.coat === 'CoCr' ? 'CoCr, magnetised' : 'not magnetic', pr.short]],
    };
    case 'efm': return {
      title: 'Electric fields above the surface: <em>electric force</em>',
      body: `EFM is LiftMode with a <b>biased conductive tip</b>. Tip and sample form a capacitor, and the force gradient F′ = ½ C″(V<sub>tip</sub> − V<sub>surface</sub>)² pulls the lever's resonance down: the lift-pass <b>phase</b> darkens wherever the potential difference is larger. It responds to trapped charge, to voltage applied across a device, and to conductors buried under an insulator. Because the signal goes with the square of the voltage it is always attractive: to read a potential in volts, use surface potential (KPFM), which nulls it instead.`,
      stats: [['Tip bias', `${f2(S.bias)} V`, 'during the lift pass'], ['Lift height', `${S.lift} nm`, 'sets range and resolution'], scan],
    };
    case 'kpfm': return {
      title: 'Work function in volts: <em>surface potential</em>',
      body: `Kelvin probe force microscopy adds an AC voltage to the tip during the lift pass. The electrostatic force then has a component at the AC frequency proportional to (V<sub>DC</sub> − V<sub>CPD</sub>): a second feedback adjusts the DC voltage until that component <b>vanishes</b>, and the DC voltage applied is the <b>contact potential difference</b>, the difference of the work functions of tip and surface, in volts. <b>Amplitude modulation</b> senses the force, which the cone and the lever also feel, so sharp contrasts are averaged down; <b>frequency modulation</b> senses the force gradient, dominated by the tip apex, and comes closer to the true value. In air, adsorbed water and oxide screen part of it.`,
      stats: [['Detection', S.kpfmMode === 'am' ? 'AM-KPFM' : 'FM-KPFM', S.kpfmMode === 'am' ? 'force: averages over the cone' : 'gradient: the apex'], ['Lift height', `${S.lift} nm`, 'second pass'], ['Tip work function', `${P.TIP_PHI} eV`, 'PtIr or CoCr coating']],
    };
    case 'litho': { const k = S.lithoKind; return {
      title: 'Writing with the tip: <em>nanolithography</em>',
      body: `The tip that images can also <b>change</b> the surface. Draw a path on the image, then write it: with <b>force</b>, a stiff diamond tip ploughs a groove once the pressure exceeds the material's hardness; with <b>bias</b>, the water meniscus under a negative tip becomes an electrochemical cell that grows oxide on silicon a few nanometres high (local anodic oxidation), or the field under the tip switches the polarisation of a ferroelectric; and in contact with the feedback off, the tip <b>pushes</b> a loosely bound nanoparticle to a new place. The image afterwards is ordinary TappingMode: the same tip reads what it wrote.`,
      stats: [['Action', LITHO_NAME[k] ?? k, sim.spec.short], [k === 'scratch' ? 'Force' : k === 'push' ? 'Tip' : 'Tip bias', k === 'scratch' ? `${num(S.lithoF)} µN` : k === 'push' ? pr.short : `${f1(S.lithoV)} V`, k === 'scratch' ? `hardness ${m.Hd} GPa` : k === 'oxidize' ? 'negative tip grows oxide' : k === 'pole' ? `coercive ${m.Vc ?? '—'} V` : 'feedback off along the path'], ['Written', `${S.strokes.filter((s) => s.spec === S.spec).length}`, 'strokes on this specimen']],
    }; }
    default: return { title: MODE_NAME[S.mode] ?? '', body: '', stats: [] };
  }
}

// what a control just changed: [title, html]
export function changeText(key, S, sim) {
  const pr = sim.probe, cal = sim.cal, fam = fbOf(S);
  switch (key) {
    case 'spec': return ['Specimen', sim.spec.note];
    case 'probe': return ['Probe', `${pr.note} Nominal: <b>${num(pr.kNom)} N/m</b>, ${num(pr.f0Nom)} kHz, tip radius ${pr.RNom} nm. Every probe differs from the box label (spring constants by ±20 % and more), so quantitative force work starts with a calibration: sensitivity on a hard surface, then the thermal tune.`];
    case 'fov': return ['Scan size', `Field of view <b>${fmtLen(S.fov)}</b>, pixel ${num(pix(S))} nm. At a fixed line rate a larger scan moves the tip faster (now ${num(speed(S))} µm/s), which gives the feedback less time at every edge. A pixel much larger than the tip (${num(2 * pr.R)} nm) undersamples the surface; a much smaller one only oversamples the tip.`];
    case 'rate': return ['Scan rate', `<b>${S.rate} Hz</b>: ${num(speed(S))} µm/s at the tip, a frame every ${frameTime(S)}. The loop needs time to respond (the lever's amplitude settles in about Q/πf₀ = ${num(P.ampTau(pr.f0, pr.Q) * 1000)} ms): scan faster than that allows and trace and retrace separate at every step. Slow down, or raise the gains until just below ringing.`];
    case 'px': return ['Lines', `<b>${S.px} × ${S.px}</b> pixels of ${num(pix(S))} nm. The frame time grows with the number of lines (${frameTime(S)} now): thermal drift during a slow frame shears and stretches the image.`];
    case 'igain': return ['Integral gain', `<b>${S.igain}</b>: the Z scanner moves at ${num(S.igain * KI_GAIN)} nm/s for every nanometre of error. This is the gain that makes the tip follow the surface. Too low, and the tip lags behind slopes and parachutes off edges; too high, and the delays in the loop (the lever's response, the Z actuator's resonance) turn correction into overshoot at edges, then ringing, then a steady oscillation. Raise it until the noise appears in the error signal, then back off a little.`];
    case 'pgain': return ['Proportional gain', `<b>${S.pgain}</b>: an immediate Z correction of ${num(S.pgain * 0.1)} nm per nanometre of error, added to the integral term. It quickens the response to sudden steps and damps the ringing of a high integral gain; on its own it cannot hold the setpoint, and far too much of it excites the Z actuator's resonance.`];
    case 'rsp': return ['Amplitude setpoint', fam === 'tr' ? `The loop holds the torsional amplitude at <b>${Math.round(S.rsp * 100)} %</b> of its free value: lower means closer to the surface.` : `The loop holds the amplitude at <b>${Math.round(S.rsp * 100)} %</b> of the free ${S.a0} nm. A lower setpoint means a harder tap: better tracking on steep features and a stronger phase contrast, but more force on tip and sample. Near 100 % the tip barely touches and loses the surface behind every edge.`];
    case 'a0': return ['Drive amplitude', `Free amplitude <b>${S.a0} nm</b>. A large amplitude stores energy ½kA² = ${num(0.5 * pr.k * S.a0 * S.a0 * P.AJ_EV / 1000)} keV in the lever, enough to break out of the water layer on every swing and to follow tall features. A small amplitude taps gently; below a few nanometres the tip can stay in the <b>attractive regime</b> and never touch at all (phase above 90°).`];
    case 'setF': return [fam === 'pft' ? 'Peak force setpoint' : 'Deflection setpoint', fam === 'pft' ? `The loop holds the peak force of every cycle at <b>${num(S.setF)} nN</b> (as calibrated). Enough force is needed to indent measurably for a modulus, about a nanometre; more than that wears the tip and deforms soft material plastically.` : `The loop holds the lever's deflection at <b>${num(S.setF)} nN</b> of force. The adhesion adds to it, so the tip can stay in contact even at zero or negative setpoint. More force gives a larger contact, more friction and more wear.`];
    case 'pfAmp': return ['PeakForce amplitude', `Z is modulated by <b>±${S.pfAmp} nm</b>. It must be large enough to pull the tip free of the adhesion on every cycle; on sticky samples raise it.`];
    case 'pfFreq': return ['PeakForce frequency', `<b>${S.pfFreq} kHz</b>: one force curve every ${num(1 / S.pfFreq)} ms. The feedback sees one peak force per cycle, so the frequency sets how fast the surface can be followed.`];
    case 'lift': return ['Lift height', `The second pass retraces the surface <b>${S.lift} nm</b> above it. Long-range forces fall off slowly, topography crosstalk fast: lift until the surface features leave the image. The lateral resolution of a lift mode is about the lift height plus the tip radius; too low, and the oscillating tip strikes the surface.`];
    case 'bias': return ['Bias', S.mode === 'cafm' ? `<b>${f2(S.bias)} V</b> on the sample. Through an oxide the current rises exponentially with the field V/t, so a volt more can mean a hundred times the current, and choosing the amplifier range matters.` : S.mode === 'efm' ? `Tip bias <b>${f2(S.bias)} V</b>. The EFM phase shift goes with (V<sub>tip</sub> − V<sub>surface</sub>)²: reverse the bias and regions of different potential swap contrast.` : `DC bias <b>${f2(S.bias)} V</b>.`];
    case 'vac': return ['AC drive', S.mode === 'pfm' ? `<b>${f1(S.vac)} V</b> AC on the tip: the surface moves d₃₃·V. Keep it below the coercive voltage, or the measurement rewrites the domains it images.` : `<b>${f1(S.vac)} V</b> AC: a larger modulation depletes deeper and gives more signal, at the cost of spatial resolution.`];
    case 'amp': return ['Current amplifier', `<b>${P.AMPS[S.amp]?.name}</b>: full scale ±${num(S.amp * 10)} pA, noise about ${num(P.AMPS[S.amp]?.noise ?? 0)} pA. The TUNA ranges see femtoamps through an oxide but saturate on a metal; the C-AFM ranges do the opposite.`];
    case 'ssrmF': return ['SSRM force', `<b>${num(S.ssrmF)} µN</b>. Below about 2 µN the diamond tip rests on native oxide and the contact resistance hides the dopants. Above it the silicon under the tip yields into a conducting phase and the spreading resistance takes over.`];
    case 'ramp': return ['Ramp size', `The piezo travels <b>${S.ramp} nm</b> per curve: enough to start well clear of the surface and to pull off against the adhesion.`];
    case 'trig': return ['Trigger force', `Each ramp reverses at <b>${num(S.trig)} nN</b>. A relative trigger limits the indentation and protects the tip; to calibrate the sensitivity, press hard on a hard surface so the contact line is long and straight.`];
    case 'fvN': return ['Grid', `<b>${S.fvN} × ${S.fvN}</b> curves. Force volume is slow: each point is a full ramp.`];
    case 'kpfmMode': return ['KPFM detection', S.kpfmMode === 'am' ? '<b>Amplitude modulation</b>: nulls the electrostatic <b>force</b> at the AC frequency. Sensitive (millivolts), but the cone and the lever contribute, so the contrast between small features is reduced.' : '<b>Frequency modulation</b>: nulls the <b>force gradient</b>, which is dominated by the tip apex. Noisier, but the potential steps come out sharper and closer to their true size.'];
    case 'cafmFb': return ['Feedback', S.cafmFb === 'tr' ? '<b>TR-TUNA</b>: the tip is held in the near field by torsional resonance feedback, without a dragging contact force.' : '<b>Contact</b> feedback: the tip presses with the deflection setpoint while the current is measured.'];
    case 'darkLift': return ['Dark Lift', S.darkLift ? 'The current is recorded in a second pass along the stored profile with the <b>laser off</b>: no photocurrent, no photo-generated carriers.' : 'The deflection laser is on while the current is measured: silicon under the tip shows a photocurrent offset.'];
    case 'laserOn': return ['Laser', S.laserOn ? 'Laser on.' : 'Laser off: no deflection signal, so no feedback.'];
    case 'drive': case 'autotune': return ['Drive frequency', `Driving at <b>${f2(sim.drive)} kHz</b>; the resonance is at ${f2(pr.f0)} kHz. The tune sets the drive slightly <b>below</b> the peak, where the amplitude is about 5 % down: there, the frequency shift caused by the tip's repulsive contact lowers the amplitude smoothly, and the loop is stable.`];
    case 'laser': case 'laserX': case 'laserY': case 'pdV': case 'pdH': case 'autoalign': { const o = sim.optics; return ['Alignment', `Sum <b>${(o.sum * 100).toFixed(0)} %</b>, vertical ${f2(o.vert)} V, horizontal ${f2(o.horz)} V. The laser knobs move the spot on the lever (maximise the sum, near the free end where the bending angle is largest); the detector knobs move the photodiode under the reflected beam (zero both deflections, so the signal has its full range either way).`]; }
    case 'cal': case 'calK': case 'calS': case 'calR': return ['Calibration in use', `Forces are computed as k × sensitivity × volts: <b>${num(cal.k)} N/m</b> and <b>${num(cal.s)} nm/V</b>, with a tip radius of <b>${num(cal.R)} nm</b> for the modulus. With these the instrument's nanonewtons are ${num(cal.crF)}× the true force.`];
    case 'chan': { const d = channelDef(S.mode, S.chan); return ['Channel', `Showing <b>${d[1]}</b>. All channels are recorded together on every line, trace and retrace.`]; }
    case 'dir': return ['Direction', `Showing the <b>${S.dir}</b>. A well-tuned scan gives the same height both ways; where they differ, the feedback is lagging (or, in lateral force, friction is at work).`];
    case 'flatten': return ['Flatten', { raw: 'Height as recorded: the sample\'s tilt and the scanner\'s bow dominate.', plane: 'A fitted <b>plane</b> is removed: the tilt goes, steps and curvature stay true.', line: 'Each line gets its own straight-line fit removed: this also hides line-to-line jumps, but it distorts large features (a pit pulls its whole line up).' }[S.flatten]];
    case 'clarity': return ['View', S.clarity === 'real' ? '<b>Realistic</b>: full detector and scanner noise, thermal drift between lines.' : '<b>Textbook</b>: reduced noise and no drift, so each effect shows on its own.'];
    case 'lithoKind': return ['Lithography', { scratch: 'Plough: the tip is pressed in with the chosen force and dragged along the path.', oxidize: 'Local anodic oxidation: a negative tip bias grows oxide under the water meniscus.', pole: 'Ferroelectric writing: a DC bias above the coercive voltage sets the polarisation along the path.', push: 'Manipulation: the tip travels the path in contact with the feedback off and takes the particles it meets along.' }[S.lithoKind]];
    case 'lithoF': return ['Lithography force', `<b>${num(S.lithoF)} µN</b>. The surface yields when the contact pressure passes its hardness; the groove deepens with force and widens with the tip.`];
    case 'lithoV': return ['Lithography bias', `Tip at <b>${f1(S.lithoV)} V</b>. Oxide grows under a negative tip beyond about −4 V; a ferroelectric switches beyond its coercive voltage, in the direction of the field.`];
    case 'stage': return ['Stage', `Scan centred at (${f2(S.cx)}, ${f2(S.cy)}) µm.`];
    case 'erase': return ['Erased', 'Everything written on the specimens is gone: fresh surfaces.'];
    case 'profile': return ['Instrument profile', `${S.profile.name}: ${S.profile.scanner}, ${S.profile.xyRange} µm XY and ${S.profile.zRange} µm Z range, height noise ${num(S.profile.zNoise * 1000)} pm, drift ${num(S.profile.drift)} nm/min.${S.profile.closedLoop ? ' Position sensors close the loop on the scanner: no hysteresis or creep in the image.' : ' Open loop: the piezo\'s hysteresis and bow are in the image.'}`];
    case 'calibrated': return ['Calibrated', 'The value measured from the data is now in use, and is saved with the session.'];
    case 'session': return ['Session saved', 'The complete state, profile and calibrations as JSON. Load it here, or replay it headless: node tools/headless.mjs --session file.json.'];
    case 'loaded': return ['Session loaded', 'Settings, instrument profile and calibrations restored.'];
    case 'exported': return ['Data exported', 'A NumPy .npz: every channel of the scan, trace and retrace, and metadata.json (pixel size, probe, calibration in use, feedback). Load with numpy.load().'];
    default: return null;
  }
}

// instrument readout table
export function dataRows(S, sim) {
  const pr = sim.probe, cal = sim.cal, fam = fbOf(S), fl = sim.flags ?? {}, o = sim.optics, rows = [];
  rows.push(['Mode', MODE_NAME[S.mode]], ['Specimen', sim.spec.short], ['Probe', `${pr.short} · ${num(pr.kNom)} N/m, ${num(pr.f0Nom)} kHz`]);
  rows.push(['k / sensitivity in use', `${num(cal.k)} N/m · ${num(cal.s)} nm/V${S.calK == null && S.calS == null ? ' (nominal)' : ''}`], ['Tip radius in use', `${num(cal.R)} nm${S.calR == null ? ' (nominal)' : ''}`]);
  rows.push(['Laser sum / deflection', `${(o.sum * 100).toFixed(0)} % · ${f2(o.vert)} / ${f2(o.horz)} V`]);
  if (fam === 'tap' || S.mode === 'setup') rows.push(['Drive', `${f2(sim.drive)} kHz${S.drive == null ? ' (auto tune)' : ''}`]);
  if (S.mode === 'setup') return rows;
  if (fam === 'tap') rows.push(['Amplitude', `${num(S.rsp * S.a0)} of ${S.a0} nm (${Math.round(S.rsp * 100)} %)`]);
  else if (fam === 'tr') rows.push(['TR setpoint', `${Math.round(S.rsp * 100)} %`]);
  else if (fam === 'fv') rows.push(['Trigger / ramp', `${num(S.trig)} nN · ${S.ramp} nm`]);
  else rows.push(['Force setpoint', S.mode === 'ssrm' ? `${num(S.ssrmF)} µN` : `${num(S.setF)} nN`]);
  if (fam !== 'fv') rows.push(['Gains', `I ${S.igain} · P ${S.pgain}`]);
  rows.push(['Scan', `${fmtLen(S.fov)} · ${S.px} lines · ${S.rate} Hz`], ['Pixel / tip speed', `${num(pix(S))} nm · ${num(speed(S))} µm/s`], ['Stage', `${f2(S.cx)}, ${f2(S.cy)} µm`]);
  rows.push(['Line', fam === 'fv' ? `curve ${(sim.fvk ?? 0) % (S.fvN * S.fvN)} of ${S.fvN * S.fvN}` : `${sim.line + 1} of ${sim.aux?.n ?? S.px}${sim.up ? ' ↑' : ' ↓'} · frame ${sim.frames + 1}`]);
  if (fam && fam !== 'fv') rows.push(['Tracking error (RMS)', fam === 'tap' ? `${num(((fl.rmsErr ?? 0) * 1000) / pr.invols)} mV` : `${num((fl.rmsErr ?? 0) * pr.k)} nN`]);
  rows.push(['Status', sim.warn ? `<span style="color:#ffb45e">${sim.warn}</span>` : S.paused ? 'withdrawn' : 'scanning']);
  return rows;
}
