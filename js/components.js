// Instrument-physics cards for the labelled parts of the AFM.
import * as P from './physics.js';
import { fmtLen, num } from './render2d.js';
import { fbOf, MODE_NAME } from './modes.js';
import { KI_GAIN, KP_GAIN, Z_RES } from './sim.js';

const f1 = (v) => v.toFixed(1), f2 = (v) => v.toFixed(2);

export const COMPONENTS = {
  'Laser diode': {
    kicker: 'Detection',
    role: 'A low-power red diode laser, focused to a spot some tens of micrometres across on the back of the cantilever. It is the light source of the optical lever that reads the cantilever\'s bending.',
    physics: 'The beam reflects off the (often metal-coated) back of the lever. When the lever bends by an angle θ the reflected beam turns by <b>2θ</b>, and after a path of a few centimetres that becomes a displacement on the photodetector thousands of times larger than the tip\'s motion: the <b>optical lever</b>. Many instruments use a low-coherence (superluminescent) source instead of a laser, to suppress interference between light reflected from the lever and from the sample, which would add ripples to force curves.',
    specs: [['Wavelength', '~670–850 nm'], ['Power at the lever', '< 1 mW'], ['Spot on the lever', '~20–50 µm'], ['Optical gain', '~10³–10⁴ (detector motion / tip motion)']],
    metrology: 'Alignment is judged by the <b>sum</b> signal: steer the spot along and across the lever until it peaks, near the free end, where the bending angle is largest. Too close to the tip end, light spills past the lever onto the sample.',
    limits: 'Light that misses the lever heats the sample, makes photocurrent in semiconductors (hence Dark Lift for TUNA), and interferes with the reflected beam. The laser also warms the lever, which bends a coated one like a bimetal strip and drifts the deflection.',
    live: (S, sim) => { const o = sim.optics; return [['Laser', S.laserOn ? 'on' : 'off'], ['Sum', `${(o.sum * 100).toFixed(0)} %`], ['Spot offset (along, across)', `${f2(o.lx)}, ${f2(o.ly)}`]]; },
  },
  'Cantilever & tip': {
    kicker: 'The sensor',
    role: 'A micro-machined silicon or silicon nitride beam, 100–450 µm long, with a pyramidal tip at its free end whose apex is a few nanometres across. It is a spring that turns force into deflection, and the tip sets the resolution.',
    physics: 'A rectangular lever has the spring constant <b>k = E w t³ / 4L³</b>: the thickness enters as its cube, which is why probes of one type vary by tens of percent. Its first resonance f₀ ∝ t/L² and quality factor Q (hundreds in air, a few in liquid) decide how it responds in the dynamic modes. Contact mode uses soft levers (0.01–1 N/m) so that small forces bend them measurably; TappingMode uses stiff ones (5–50 N/m) that store enough energy to break free of the capillary neck on every cycle. Coatings add functions: PtIr for conductivity, CoCr for magnetism, doped diamond for wear resistance and hard electrical contacts.',
    specs: [['Length × width × thickness', '125 × 30 × 4 µm (tapping)'], ['Spring constant', '0.01–100 N/m'], ['Resonance in air', '10–500 kHz'], ['Q in air / liquid', '100–600 / 1–5'], ['Tip radius', '2–10 nm (sharp) · 20–40 nm (coated)'], ['Tip half-angle', '~15–25°']],
    metrology: 'The <b>deflection sensitivity</b> (nm/V) comes from the slope of a force curve on a hard surface; the <b>spring constant</b> from the thermal noise spectrum (equipartition: ½k⟨z²⟩ = ½k<sub>B</sub>T) or from the lever\'s plan dimensions, f₀ and Q (Sader). The <b>tip radius</b> is estimated by imaging known sharp features or spheres: the image is the surface dilated by the tip.',
    limits: 'The tip cannot enter features narrower than itself, and steep walls show the tip\'s flank instead of the wall. Tips wear and pick up debris, and a double tip doubles every feature. Thermal noise sets the force floor: √(4k<sub>B</sub>T k B / (2πf₀Q)).',
    live: (S, sim) => { const p = sim.probe, c = sim.cal; return [['Probe', p.name], ['Nominal k, f₀', `${num(p.kNom)} N/m, ${num(p.f0Nom)} kHz`], ['In use: k, sensitivity', `${num(c.k)} N/m, ${num(c.s)} nm/V`], ['Tip radius in use', `${num(c.R)} nm`], ['Thermal amplitude', `${num(P.thermalRms(p.kNom) * 1000)} pm RMS`], ['Coating', p.coat === 'none' ? 'none' : p.coat]]; },
  },
  'Photodetector': {
    kicker: 'Detection',
    role: 'A photodiode split into four quadrants. The difference between its top and bottom halves measures the cantilever\'s bending; left minus right measures its twist.',
    physics: 'With the spot centred, the four photocurrents are equal. Bending moves the spot up or down: <b>vertical deflection = (A+B) − (C+D)</b>, normalised by the sum. Torsion moves it sideways: <b>lateral = (A+C) − (B+D)</b>, the lateral force signal. The detector measures an <b>angle</b>, not a height, so the signal in volts becomes nanometres only through the deflection sensitivity, which changes whenever the laser is realigned or the probe is changed.',
    specs: [['Deflection noise', '~10–50 fm/√Hz'], ['Bandwidth', '> 5 MHz'], ['Range', '±10 V, a few µm of deflection'], ['Sensitivity', '~20–100 nm/V (depends on the lever)']],
    metrology: 'Centre the spot with the detector knobs until both deflections read zero, so the full range is available either way. Calibrate the sensitivity with a force curve on sapphire or silicon each time the alignment changes.',
    limits: 'The response is linear only for small spot displacements. Shot noise and the laser\'s pointing noise set the deflection floor; in air the lever\'s own thermal motion usually dominates near resonance.',
    live: (S, sim) => { const o = sim.optics; return [['Sum', `${f2(o.sum * 6.2)} V`], ['Vertical', `${f2(o.vert)} V`], ['Horizontal', `${f2(o.horz)} V`], ['Sensitivity in use', `${num(sim.cal.s)} nm/V${S.calS == null ? ' (nominal)' : ''}`]]; },
  },
  'Piezo scanner': {
    kicker: 'Positioning',
    role: 'Piezoelectric actuators that move the probe in X, Y and Z with sub-nanometre steps. In a tip-scanning AFM the scanner carries the probe (and the laser path with it), so the sample can be as large as a wafer.',
    physics: 'A piezoceramic changes length by about a nanometre per volt. Stacks in flexure guides give tens of micrometres of travel with straight, decoupled motion. Piezos are neither linear nor repeatable: they show <b>hysteresis</b> (10–15 %), <b>creep</b> after a step, and ageing. <b>Closed-loop</b> scanners measure the real position with capacitive or strain sensors and correct for it; the art is doing so without adding the sensors\' noise, so that a closed-loop image is as quiet as an open-loop one. The Z axis is the fast one: its resonance, together with the cantilever\'s response, limits how fast the feedback can follow the surface.',
    specs: [['XY range', '90 µm × 90 µm'], ['Z range', '~10 µm'], ['Z sensor noise', '~30 pm RMS'], ['XY position noise (closed loop)', '~0.15 nm RMS'], ['Thermal drift', '< 0.2 nm/min'], ['Integral nonlinearity', '< 0.5 %']],
    metrology: 'Calibrate X and Y on a <b>pitch standard</b> and Z on a <b>step-height standard</b>, at a size close to that of the features to be measured (Measure → Step height and pitch). Orthogonality is checked on a square grid.',
    limits: 'Scanner bow (the tip moves on a slight arc) adds a curved background to large scans. Drift after a large offset takes minutes to settle. The Z resonance caps the feedback bandwidth, and with it the scan speed.',
    live: (S, sim) => { const p = S.profile; return [['Scanner', p.scanner], ['Scan', `${fmtLen(S.fov)} of ${p.xyRange} µm`], ['Line rate / tip speed', `${S.rate} Hz · ${num(2 * S.fov * S.rate)} µm/s`], ['Z resonance', `${p.closedLoop ? Z_RES.closed : Z_RES.open} Hz`], ['Height noise', `${num(p.zNoise * 1000)} pm`], ['Drift', `${num(p.drift)} nm/min`]]; },
  },
  'Probe holder': {
    kicker: 'Drive',
    role: 'The clip that holds the probe chip at about 11° to the surface, with a small piezo that shakes it for the dynamic modes and electrical contacts for the biased ones.',
    physics: 'A <b>dither piezo</b> under the chip drives the cantilever at the chosen frequency. A drive of a fraction of a nanometre at the base becomes tens of nanometres at the tip, multiplied by Q at resonance. A lock-in amplifier measures the amplitude and phase of the response. Holders differ by application: a plain one for tapping and contact, one with an electrical connection for EFM, PFM and current modes, a torsional one with two piezos driven in antiphase for TRmode, and a sealed glass one for liquids.',
    specs: [['Tilt of the lever', '~11°'], ['Drive frequency', 'up to several MHz'], ['Drive amplitude at the tip', '1–200 nm'], ['Tip bias', '±10 V (±200 V with a high-voltage module)']],
    metrology: 'The <b>cantilever tune</b> sweeps the drive frequency, finds the resonance and Q, and sets the drive a few percent below the peak. A clean, single, symmetric peak means the chip is seated well; a "forest of peaks" means it is loose or dirty, or, in liquid, that the fluid cell itself is resonating.',
    limits: 'Piezo drive excites the mechanical resonances of the holder as well as the lever. The tilt adds a small lateral component to every vertical motion.',
    live: (S, sim) => { const p = sim.probe; return [['Drive', `${f2(sim.drive)} kHz${S.drive == null ? ' (auto tune)' : ''}`], ['Resonance / Q', `${f2(p.f0)} kHz / ${Math.round(p.Q)}`], ['Free amplitude', `${S.a0} nm`], ['Amplitude response time', `${num(P.ampTau(p.f0, p.Q) * 1000)} ms`]]; },
  },
  'Optical microscope': {
    kicker: 'Navigation',
    role: 'An on-axis video microscope that looks down through the head at the cantilever and the sample, to place the laser on the lever and the tip on the region of interest.',
    physics: 'A long-working-distance objective and a camera image a field from over a millimetre down to about 180 µm, with a resolution near a micrometre. Because the optics look along the tip axis, the tip position in the video image stays fixed while the stage moves the sample under it. Focusing first on the lever and then on the surface gives the tip–sample distance for a safe, fast approach.',
    specs: [['Field of view', '180–1465 µm, zoom'], ['Resolution', '< 1 µm'], ['Camera', '5 megapixel, colour'], ['Illumination', 'LED, coaxial']],
    metrology: 'The offset between the video crosshair and the tip is calibrated by imaging a small feature, so that a point clicked in the optical image lands in the centre of the scan.',
    limits: 'Diffraction: features below about a micrometre are invisible, so the last step of navigation is a large AFM scan.',
    live: (S) => [['Scan centre', `${f2(S.cx)}, ${f2(S.cy)} µm`], ['Scan size', fmtLen(S.fov)]],
  },
  'Sample chuck & stage': {
    kicker: 'Sample handling',
    role: 'A vacuum chuck that holds samples up to a 210 mm wafer, on a motorised XY stage that brings any point of it under the stationary tip.',
    physics: 'The scanner has only tens of micrometres of range, so coarse positioning is the stage\'s job: stepper or servo motors with a few micrometres of repeatability over 150 mm or more. The chuck holds the sample flat by vacuum and can be biased or grounded for the electrical modes. Since the tip scans and the sample rests, heavy or large samples are imaged without disturbing the scan.',
    specs: [['Sample size', '≤ 210 mm diameter, ≤ 15 mm thick'], ['Stage travel', '180 × 150 mm inspectable'], ['Repeatability', '~2–3 µm'], ['Chuck', 'vacuum, biasable ±10 V']],
    metrology: 'Stage coordinates are referenced to marks on the sample for automated, repeated measurements at programmed sites.',
    limits: 'After a stage move the sample creeps for a while as stresses relax and temperatures even out: wait before a high-resolution scan.',
    live: (S, sim) => [['Specimen', sim.spec.name], ['Position', `${f2(S.cx)}, ${f2(S.cy)} µm`], ['Sample bias', ['cafm', 'ssrm', 'scm'].includes(S.mode) ? `${f2(S.bias)} V` : 'grounded']],
  },
  'Z stage & bridge': {
    kicker: 'Approach',
    role: 'A rigid bridge over the stage carrying a motorised vertical slide. It lowers the scan head until the tip is within the Z piezo\'s reach of the surface: the engage.',
    physics: 'The tip must travel millimetres to the surface and stop within micrometres of it without crashing. The motor steps down while the feedback watches the signal (deflection or amplitude); when the setpoint is reached with the Z piezo near mid-range, the motor stops and the loop takes over. A <b>false engage</b> happens when the signal crosses the setpoint for another reason, for example air damping of the lever just above the surface, and the loop "holds" a surface that is not there. The structure\'s stiffness and short mechanical loop keep vibration out of the tip–sample gap.',
    specs: [['Z travel', '~30 mm motorised'], ['Engage', 'automatic, optical pre-positioning'], ['Mechanical loop', 'rigid bridge on a granite base']],
    metrology: 'After engaging, the Z piezo voltage should sit near the centre of its range; a slow walk of the Z position afterwards is thermal drift of the structure.',
    limits: 'Thermal expansion of the loop from tip to sample (tens of centimetres of metal) is the main source of vertical drift: about a micrometre per kelvin if nothing compensates.',
    live: (S, sim) => [['State', S.mode === 'setup' ? 'withdrawn (set-up)' : S.paused ? 'withdrawn' : sim.flags?.engaged === false ? 'not engaged' : 'engaged'], ['Z range of the piezo', `${S.profile.zRange} µm`]],
  },
  'Vibration isolation': {
    kicker: 'Environment',
    role: 'A massive granite base on an air table (or an active isolation platform). It keeps floor vibration out of the gap between tip and sample.',
    physics: 'The tip–sample gap must be stable to tens of picometres while buildings vibrate by micrometres at 1–100 Hz. Isolation is a low-pass filter: a mass on soft springs transmits vibration only below its resonance (around 1–2 Hz for an air table). The microscope does the rest by being small and stiff, so the vibration that does arrive moves tip and sample <b>together</b>.',
    specs: [['Isolation resonance', '~1–2 Hz'], ['Attenuation at 10 Hz', '> 90 %'], ['Floor requirement', 'VC-C or better for atomic steps']],
    metrology: 'The noise floor is measured as the RMS of the height signal with the scan size set to zero (the tip standing still on a hard, flat surface).',
    limits: 'Low-frequency building sway and nearby footsteps pass through. Mains hum and pumps appear as stripes at a fixed frequency in the image.',
    live: (S) => [['Height noise', `${num(S.profile.zNoise * 1000)} pm RMS`], ['View', S.clarity === 'real' ? 'realistic noise and drift' : 'textbook (reduced noise)']],
  },
  'Acoustic hood': {
    kicker: 'Environment',
    role: 'An enclosure around the microscope that shields it from sound, air currents and temperature swings.',
    physics: 'Sound is pressure, and a cantilever is a good microphone: speech and fans shake it by nanometres. The hood\'s heavy, damped walls reflect and absorb airborne noise. It also stops draughts and slows temperature changes, so <b>thermal drift</b> falls to a fraction of a nanometre per minute once the air inside has settled.',
    specs: [['Acoustic attenuation', '~20–30 dB'], ['Settling after closing', 'a few minutes'], ['Drift once settled', '< 0.2 nm/min']],
    metrology: 'Drift is measured by imaging the same feature repeatedly and tracking its position.',
    limits: 'Heat from the electronics and the illumination warms the air inside; opening the hood resets the thermal equilibrium.',
    live: (S) => [['Hood', S.showHood ? 'shown' : 'hidden'], ['Lateral drift', `${num(S.profile.drift)} nm/min`]],
  },
  'Controller': {
    kicker: 'Electronics',
    role: 'The digital controller: high-voltage amplifiers for the piezos, lock-in amplifiers for the oscillation, and the processor that runs the feedback loop and assembles the image.',
    physics: 'The feedback loop compares the signal (deflection, amplitude or peak force) with the <b>setpoint</b> and moves Z to cancel the error: Z = −(K<sub>p</sub>·e + K<sub>i</sub>·∫e dt). The integral term does the tracking; the proportional term quickens it. Every element adds delay: the cantilever needs about Q/πf₀ to change its amplitude, and the Z actuator has its own resonance. Raise the gain and the loop becomes faster until those delays turn correction into overshoot, ringing and finally oscillation. Trace and retrace are recorded for every channel; where they differ, the loop was not keeping up.',
    specs: [['Feedback', 'digital, ~500 kHz update'], ['ADC / DAC', '16–20 bit, up to 50 MHz'], ['Lock-in amplifiers', 'several, to MHz'], ['Channels per scan', 'up to 8, trace and retrace'], ['Image size', 'up to 5120 × 5120']],
    metrology: 'Tune the loop on the <b>error signal</b>: raise the integral gain until fine noise appears in it, then reduce it a little; a good scan has matching trace and retrace and an error image that shows only edges.',
    limits: 'The loop bandwidth is a few hundred hertz to a few kilohertz, set by the lever and the Z actuator rather than by the electronics.',
    live: (S, sim) => { const fl = sim.flags ?? {}, fam = fbOf(S); return [['Mode', MODE_NAME[S.mode]], ['Feedback on', { tap: 'amplitude', contact: 'deflection', pft: 'peak force', tr: 'torsional amplitude', fv: 'force trigger (per curve)' }[fam] ?? 'none'], ['Integral gain', `${S.igain} (${num(S.igain * KI_GAIN)} nm/s per nm)`], ['Proportional gain', `${S.pgain} (${num(S.pgain * KP_GAIN)} nm per nm)`], ['Loop ringing', `${num(fl.ring ?? 0)} nm`], ['Status', sim.warn ?? 'tracking']]; },
  },
  'Application module': {
    kicker: 'Electrical modes',
    role: 'A small amplifier mounted at the probe holder for the electrical modes: a current amplifier for TUNA and conductive AFM, a logarithmic one for SSRM, a capacitance sensor for SCM.',
    physics: 'Tiny currents must be amplified <b>next to the tip</b>, before cable capacitance and noise swamp them. A transimpedance amplifier turns current into voltage with a gain set by its feedback resistor: 10¹² V/A reads femtoamps but saturates at picoamps and is slow; 10⁶ V/A reads microamps. SSRM uses a <b>logarithmic</b> amplifier to span 10 pA to 0.1 mA in one image. SCM uses a ~1 GHz resonant circuit whose detuning by the tip–sample capacitance resolves attofarads.',
    specs: [['TUNA', '< 50 fA noise, to ~100 pA'], ['C-AFM', '2 pA to 1 µA'], ['SSRM', '10 pA to 0.1 mA, logarithmic'], ['SCM', '~1 GHz sensor, aF sensitivity'], ['Bias', '±10 V DC, AC to 100 kHz']],
    metrology: 'The offset is zeroed with the tip lifted. SSRM and SCM are calibrated on a staircase of known dopant concentrations, imaged with the same tip and force.',
    limits: 'Gain trades against bandwidth: the most sensitive range settles in milliseconds, which limits the scan rate. Stray capacitance couples the AC bias into the current signal.',
    live: (S) => [['Amplifier', P.AMPS[S.amp]?.name ?? '—'], ['Full scale', `±${num(S.amp * 10)} pA`], ['Noise', `${num(P.AMPS[S.amp]?.noise ?? 0)} pA`], ['Bias', `${f2(S.bias)} V DC${['scm', 'pfm'].includes(S.mode) ? `, ${f1(S.vac)} V AC` : ''}`]],
  },
  'Specimen': {
    kicker: 'What is under the tip',
    role: 'The sample. AFM needs no vacuum, no coating and no conductivity: any reasonably flat solid surface can be imaged, in air or in liquid.',
    physics: 'The image is the surface <b>dilated by the tip</b>: bumps come out wider by about the tip diameter while their heights stay true, and pits narrower than the tip are never reached. In air every surface carries a film of adsorbed water, which joins tip and sample by a capillary neck and dominates the adhesion. Height is the one direction in which AFM is a true metrology tool, traceable through step-height standards.',
    specs: [['Roughness', 'best below a few µm peak to valley'], ['Lateral resolution', '~ tip radius (1–10 nm)'], ['Height resolution', '< 0.05 nm'], ['Preparation', 'clean, fixed firmly, flat']],
    metrology: 'Standards: step heights and pitch gratings for the scanner, sharp-spiked arrays or nanoparticles for the tip, polymer blends of known modulus for nanomechanics, a dopant staircase for SCM and SSRM.',
    limits: 'Loose particles get pushed, soft samples deform, and steep walls record the tip\'s shape instead of the sample\'s.',
    live: (S, sim) => { const t = sim.spec.truth ?? {}; return [['Specimen', sim.spec.name], ...Object.entries(t).filter(([, v]) => typeof v === 'number').map(([k, v]) => [k.replace(/_/g, ' '), num(v)])]; },
  },
};

export function renderComponent(name, S, sim) {
  const c = COMPONENTS[name];
  if (!c) return null;
  let live = []; try { live = c.live(S, sim) || []; } catch { /* nothing scanned yet */ }
  const rows = (r) => r.map(([k, v]) => `<tr><td>${k}</td><td>${v}</td></tr>`).join('');
  return `<p class="eyebrow">${c.kicker} · instrument physics</p><h3>${name}</h3><p class="role">${c.role}</p>
    <h4>How it works</h4><p>${c.physics}</p>
    ${live.length ? `<h4>Right now</h4><table class="kv live">${rows(live)}</table>` : ''}
    <h4>Typical specifications</h4><table class="kv">${rows(c.specs)}</table>
    <h4>Measurement &amp; calibration</h4><p>${c.metrology}</p>
    <h4>What limits it</h4><p>${c.limits}</p>`;
}
