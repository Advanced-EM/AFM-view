# Probing with a Tip

An interactive atomic force microscope in the browser, built as a small science-museum exhibit and a digital twin.
It's the sibling exhibit of [Seeing with Electrons](https://advanced-em.github.io/TEM-view/) (TEM-view),
[Scanning with Electrons](https://advanced-em.github.io/SEM-view/) (SEM-view) and
[Sculpting with Ions](https://advanced-em.github.io/FIB-view/) (FIB-view): the same look, the same AI and scripting
tools, for the AFM.

The instrument follows a large-sample, tip-scanning AFM of the Bruker Dimension Icon class and covers its
operating modes.

- **3D cutaway AFM:** laser diode, cantilever and tip, quadrant photodetector, tip-scanning piezo scanner, probe holder, optical microscope, vacuum chuck on a motorised stage, Z stage and granite bridge, vibration isolation, acoustic hood, controller and application modules. The lever bends, taps or lifts as the mode does, the laser spot moves on the photodetector, and the tip rasters over the live image. Click any label for an instrument-physics card.
- **The forward model**, in three stages ([`js/sim.js`](js/sim.js)):
  1. the surface is sampled at the pixel pitch and **dilated by the tip** (radius and half-angle of the probe that is mounted);
  2. for each probe and material a **cantilever table** is computed by integrating the driven oscillator through a DMT contact with contact damping: amplitude, phase, peak force, indentation and dissipation against distance;
  3. the raster is run **in the time domain**: a filtered detector (the lever's own Q/πf₀ response in tapping), a PI feedback loop and a second-order Z actuator. Each pixel is the average over its dwell.

  So the artefacts are not painted on: a low integral gain smears the far wall of a pit and the tip **parachutes** off each ledge; a high one overshoots at every cliff and then **rings**; a fast scan does both. Height Sensor and the error channel (amplitude, deflection or peak force) are recorded together, trace and retrace.
- **Set-up (Align & tune):** put the laser on the lever (sum signal), centre the spot on the photodetector, tune the cantilever (amplitude and phase against drive frequency), and read the thermal noise spectrum.
- **Topography:** **Contact** (constant deflection), **TappingMode** (amplitude feedback, with **phase imaging** and the attractive/repulsive regimes), **PeakForce Tapping** (a force curve at every pixel: modulus, adhesion, deformation, dissipation).
- **Mechanical:** **LFM** (lateral force and friction from trace minus retrace), **HarmoniX** (torsional harmonics of an offset-tip lever: stiffness, adhesion, dissipation, peak force), **Force volume** (a grid of full force curves; click the map for any of them), **TR mode** (torsional resonance feedback).
- **Electrical:** **TUNA and C-AFM** (femtoamps through a gate oxide to microamps on metal, four amplifier ranges, I–V curves at the cursor, Fowler–Nordheim and direct tunnelling), **TR-TUNA** (current under torsional-resonance feedback), **Dark Lift** (current in a second pass with the laser off, without photocurrent), **SCM** (dC/dV amplitude and phase across a dopant staircase and a p–n junction), **SSRM** (spreading resistance with a diamond tip, and the force it needs to break through the oxide), **PFM** (piezoresponse amplitude and phase, hysteresis loops at the cursor).
- **Lift modes:** **MFM** (phase shift over magnetic bits), **EFM** (electric force gradient), **Surface potential** (Kelvin probe, amplitude- or frequency-modulated). The second pass retraces the stored profile at the lift height: too low and topography leaks in, too high and the features blur.
- **Nanolithography and nanomanipulation:** draw a path on the image, then plough it with force, grow oxide lines under a negative tip (local anodic oxidation), write ferroelectric domains, or push gold nanoparticles. What is written stays on the specimen and is imaged by every mode.
- **Probes:** soft nitride (contact), a sharp PeakForce lever, 5 N/m and 40 N/m silicon tapping levers, a torsional-harmonic lever, PtIr-coated, CoCr magnetic and doped-diamond conductive levers. Every probe that is mounted differs from the label on the box (spring constant, resonance, Q, tip radius), as real ones do: **calibrate** the deflection sensitivity from a force curve on a hard surface and the spring constant from the thermal tune, or the forces and moduli are wrong.
- **Specimens:** a 10 µm pitch, 180 nm calibration grating; a PS–LDPE polymer blend; cleaved graphite with atomic steps; 20 nm gold nanoparticles on silicon; a magnetic recording medium; aluminium and gold stripes on silicon; a silicon device cross-section with a dopant staircase; a PZT ferroelectric film; a thin gate oxide with weak spots.
- **Acquire:** the camera button above the image (or `I`) records every channel into a gallery, each downloadable as PNG or NumPy `.npz`.
- **Measure:** analyses of the recorded data, each checked against the simulator's truth ([`js/analyze.js`](js/analyze.js)):

  | Command | Analysis |
  | --- | --- |
  | "measure the roughness" | `measure_roughness`: Rq, Ra and peak-to-valley of the plane-fitted height |
  | "calibrate the scanner" | `calibrate_scanner`: step height and pitch of the grating, and the Z and X corrections they give |
  | "measure the particles" | `measure_particles`: particle diameter from the heights, tip radius from the apparent widths |
  | "calibrate the spring constant" | `calibrate_probe`: resonance, Q and spring constant from the thermal noise spectrum |
  | "calibrate the sensitivity" | `calibrate_sensitivity`: deflection sensitivity from the contact slope of a force curve |
  | "measure the modulus" | `measure_modulus`: DMT modulus of each phase (PeakForce, HarmoniX, force volume) |
  | "measure the friction" | `measure_friction`: friction force, coefficient and contrast from the lateral force |
  | "measure the period" | `measure_period`: bit or stripe period from the autocorrelation |
  | "measure the potential" | `measure_potential`: contact potential difference between the metals |
  | "measure the oxide thickness" | `measure_oxide`: oxide thickness from a Fowler–Nordheim fit of the I–V curve |

- **Digital twin:**
  - *Instrument profile*: what belongs to one particular AFM: scan range, height noise, drift, open- or closed-loop scanner, scanner bow, X/Y/Z calibration. The default is a large-sample tip-scanning AFM (height noise below 30 pm in TappingMode, drift below 200 pm per minute, closed loop); an open-loop tube scanner and a compact teaching AFM are there to compare.
  - *Sessions*: save and load the complete state, profile, probe calibration and everything written by lithography as JSON; *Export* the recorded channels as `.npz` with `metadata.json`.
  - *Headless*: `node tools/headless.mjs --mode tapping --spec grating --igain 2 --analysis auto --out scan.npz`, or `--session file.json`.
  - *Connections*: [`tools/connect`](tools/connect/README.md) connects a real AFM. A small local service at the instrument (`afmview-connect serve`) sits in front of the vendor's scripting interface; a Bruker adapter for NanoScope is included, read-only until its owner allows more. The twin mirrors the instrument's settings, sends it its own within the owner's limits, has it scan, and shows the frame beside its prediction. Driving needs a pairing token, the stage and the mode only change with the tip withdrawn, and Stop always withdraws.
  - *Measured scans*: load scans taken on the instrument (NanoScope `.spm`, or AFM-view `.npz`) in **Digital twin → Measured scans…**, or run `node tools/calibrate.mjs scans/*.spm --out my-afm.json`. The twin scans the surface under each scan at the settings it was taken with; the profile's feedback **gain scale** is fitted until the twin's trace − retrace difference matches the measured one (with a second, direct estimate from the height and the error signal), and the height noise is read from the data. The calibrated twin then searches scan rate and gains for the fastest settings that keep the height as close to the surface as the measured scan did. Each fit reports how much of the measured difference the twin reproduces and what it had to assume. Not fitted: the tip (the measured surface already holds its shape), scanner creep and drift.
- **Training tasks and behavior telemetry (research pilot):** the **Training** button (or `T`) opens tasks with a hidden, seeded answer: **Align the laser and the photodetector**, **Tune the feedback** (make trace and retrace agree on the grating without ringing), **Calibrate the probe** (sensitivity, then spring constant, of a probe whose true values are hidden) and **Measure a modulus** (which needs that calibration first). With the visitor's consent a session is recorded as anonymous JSON (settings, events, judgments), can be downloaded and replayed, and is shared only if a collector is configured in [`js/config.js`](js/config.js) (none is: everything stays in the browser).
- **AI mode, voice and agents:**
  - **AI mode** (the brain button, or `/`): a command bar for typed commands, with history and suggestions. Near misses are spell-corrected and confirmed before they run. The grammar is in [`js/voice.js`](js/voice.js).
  - **Voice:** hold `M` (or the microphone) and say the same commands. The browser's speech recognition does the listening (in Chrome and Edge on Google's or Microsoft's servers); the exhibit asks for consent the first time.
  - **AI agents:** [`tools/afmview-mcp`](tools/afmview-mcp/README.md) is an MCP server. An agent can run the twin headlessly, or drive an open exhibit after the visitor clicks *Connect agent*: read the state, change settings, acquire data, run the analyses and answer spoken questions out loud.
  - **Python scripting:** [`tools/afmview-py`](tools/afmview-py/README.md) scripts the AFM from Python: set the scan and the feedback, acquire NumPy channels with calibrations, take force curves, tunes and I–V curves, run analyses, and test automation against a hidden probe. The same script runs in the exhibit's Python IDE (terminal button, or `P`; Pyodide in the browser), headless on a desktop, or driving a live exhibit.
- **Experiments:** *Tune the feedback* (parachuting, tracking, ringing), *Lift off the surface* (MFM lift height), *Write, then read* (pole ferroelectric domains, read them with PFM), and a fly-through tour.
- **Keys:** `` ` `` set-up, `1`–`0`, `-`, `=`, `\`, `;`, `'` the modes in order, `Space` withdraw or engage, `C` clarity, `L` labels, `H` hood, `R` reset the view, `X` enlarge the results, `I` acquire, `/` AI mode, `M` hold to talk, `T` training, `P` Python, `N` auto-narration, `[` and `]` hide or show the side panels, `Enter` write the lithography path, `Esc` close.

## Guides

Printable procedures for using the twin with an instrument are in [`docs/guides/`](docs/guides/) (web pages, and PDFs
in `docs/guides/pdf/`), linked from the exhibit as *Guides (PDF)*:

| Guide | What it covers |
| --- | --- |
| SOP-01 Connect the twin to the AFM | Safety rules, a dry run with no hardware, the NanoScope binding, a read-only check, sending settings, troubleshooting, a session record |
| SOP-02 Calibrate the twin | Fitting the gain scale and height noise from measured scans |
| SOP-03 Find faster settings | The search with the calibrated twin, and taking its result to the instrument |
| SOP-04 Write the NanoScope binding | The methods, the order to fill and test them, the names and units expected |
| SOP-05 Operator checklist | One page for a session in which the twin sends settings |

They are first drafts: only the dry run has been done (on a fake NanoScope); the steps that touch a real AFM have not
been run on one. `node tools/guide-figs.mjs` retakes the figures from the exhibit and `node tools/guides.mjs` prints
the PDFs; both need Chrome.

## Run

```bash
python3 -m http.server 8771
```

Open http://localhost:8771. Three.js loads from jsDelivr, Pyodide and CodeMirror (for the Python IDE) from their
CDNs on first use. It's plain static files, so it can be hosted on GitHub Pages directly. Before each release run
`node tools/stamp.mjs`: it stamps a version onto every module so browsers load the new code.

## Tests

```bash
node tests/core.mjs && node tests/feedback.mjs && node tests/analyses.mjs && node tests/scenarios.mjs   # every mode, the feedback loop, analyses vs truth, training tasks
node tests/voice.mjs                                                                                  # command grammar
python3 -m pytest tools/connect/tests && node tests/connect.mjs                                       # instrument connector, both sides
node tests/calibrate.mjs                                                                              # measured scans: the reader, the fit, the faster settings
python3 -m pytest tools/afmview-py/tests                                                              # Python package, headless
node tools/afmview-mcp/test.mjs                                                                       # MCP server (npm install there first)
```

The same checks run on every push and pull request (`.github/workflows/tests.yml`).

## Code map

| File | Role |
| --- | --- |
| `js/physics.js` | Contact mechanics (DMT), tip shapes, resonance and thermal noise, tunnelling, spreading resistance, capacitance, materials, probes, specimens |
| `js/modes.js` | The operating modes: channels, feedback family, probes and specimens each one needs |
| `js/sim.js` | Tip dilation, cantilever tables, the time-domain raster with detector, PI loop and Z actuator, lift passes, force curves, tunes, I–V and PFM loops, lithography |
| `js/state.js`, `js/profile.js` | Default state and session keys; instrument profile and presets |
| `js/ops.js` | Instrument operations on the state alone, shared by the exhibit and every headless backend |
| `js/analyze.js` | Analyses of the recorded data, checked against the truth |
| `js/export.js`, `js/npy.js`, `js/acquire.js` | Recorded channels as NumPy `.npz`; acquisitions and their gallery |
| `js/voice.js`, `js/agent.js` | Command grammar, spelling correction, confirmation, push-to-talk; bridge to an AI agent |
| `js/scripting.js`, `js/ide.js` | The script calls every backend shares; the in-browser Python IDE |
| `js/scenarios.js`, `js/telemetry.js` | Training tasks with hidden answers, judgment, reveal, replay; the opt-in session recorder |
| `js/connect.js` | Connections: the twin's state in protocol units, what to send, the instrument's state back, the dialog |
| `js/nanoscope.js`, `js/measured.js` | Measured scans: the NanoScope image reader; the surface under a scan and that surface as a specimen |
| `js/calibrate.js`, `js/fitui.js` | The fit of the feedback gain scale and height noise to measured scans, the search for faster settings; the dialog |
| `js/config.js` | Where shared sessions would go, the agent's and the connectors' addresses, links to the sibling exhibits |
| `js/render2d.js`, `js/scene3d.js`, `js/explain.js`, `js/components.js` | Image, scope and mode plots; the 3D instrument; explanations and instrument-physics cards |
| `js/main.js` | State, controls, wiring, loop |
| `tools/afmview-py/`, `tools/afmview-mcp/`, `tools/headless.mjs` | Python package, MCP server, headless runner |
| `tools/connect/` | `afmview-connect`: the service at the instrument, the test AFM, the Bruker NanoScope adapter |
| `tools/calibrate.mjs` | The same calibration and search from a terminal |
| `docs/guides/`, `tools/guide-figs.mjs`, `tools/guides.mjs` | The printable guides; their screenshots from the exhibit; their PDFs |

## License

Copyright © 2026 Roberto dos Reis. All rights reserved while the licenses for the software and documentation are decided. See [LICENSE](LICENSE).
