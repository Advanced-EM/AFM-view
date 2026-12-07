# afmview

Script the AFM-view atomic force microscope simulator from Python. The same script runs three ways:

| Backend | How | Needs |
| --- | --- | --- |
| `av.connect("headless")` | the simulator in a Node.js process, no browser (the default on a desktop) | Node 20+ |
| `av.connect("live")` | an exhibit open in a browser: click **Connect agent** there | `websockets>=13` |
| `av.connect("browser")` | inside the exhibit's Python IDE (terminal button, or <kbd>P</kbd>; Pyodide) | nothing |

```bash
pip install -e tools/afmview-py            # add [live] for the live backend, [plot] for show()
```

```python
import afmview as av

afm = av.connect()
afm.set(mode="tapping", specimen="grating", scan_size_um=30, lines=256, integral_gain=4)
a = afm.acquire()                      # NumPy arrays: a.height, a["phase_retrace"], a.pixel_nm, a.units, a.meta
print(afm.state()["warning"] or "tracking")
print(afm.analyze("calibrate_scanner")["rows"])
```

`acquire()` scans a complete frame with the settings as they are and returns every channel the mode records, trace
and retrace, as the instrument reports them: heights through the scanner calibration of the profile, forces and
moduli through the spring constant, deflection sensitivity and tip radius in use (the numbers on the probe's box
until you calibrate). `truth()` holds what the simulator knows.

## Calls

| Call | |
| --- | --- |
| `set(**settings)` | mode, specimen, probe, new_probe, scan_size_um, scan_rate_Hz, lines, stage_um, integral_gain, proportional_gain, amplitude_setpoint, drive_amplitude_nm, setpoint_nN, drive_kHz, peak_force_amplitude_nm, peak_force_frequency_kHz, spring_constant_N_m, deflection_sensitivity_nm_V, tip_radius_nm, lift_nm, bias_V, ac_bias_V, amplifier_pA_V, ssrm_force_uN, kpfm_mode, cafm_feedback, dark_lift, laser_on, ramp_nm, trigger_nN, fv_points, litho_kind, litho_force_uN, litho_bias_V, laser_x, laser_y, detector_vertical, detector_horizontal, channel, direction, flatten, cursor, realistic, scanning; `info()["settings"]` describes each |
| properties | `afm.integral_gain = 3`, `afm.setpoint`, `afm.scan_size`, `afm.scan_rate`, `afm.lines`, `afm.lift_height`, `afm.bias`, `afm.drive_frequency`, `afm.spring_constant`, `afm.deflection_sensitivity`, `afm.tip_radius`, ... |
| `get(*names)`, `state()`, `info()` | settings; what the instrument shows (probe, feedback, optics, channels, warning); modes, specimens, probes, analyses |
| `command(text)` | the exhibit's command grammar: "peak force tapping on the polymer blend", "integral gain 3" |
| `autotune()`, `autoalign()`, `engage()`, `withdraw()`, `new_probe()`, `erase()` | the instrument's buttons |
| `profile(**fields)` | the digital twin's instrument profile: `preset` (icon, tube, compact) or its fields (xCal, yCal, zCal, ...) |
| `acquire(frames=1, fresh=False)` | scan and record: an `Acquisition` (a dict of arrays, with `.height`, `.image`, `.channel(name, direction)`, `.save(path)`) |
| `analyze(name, apply=False)` | measure_roughness, calibrate_scanner, measure_particles, calibrate_probe, calibrate_sensitivity, measure_modulus, measure_friction, measure_period, measure_potential, measure_oxide; each with the truth. `apply=True` puts a calibration it found to use |
| `force_curve(u, v)`, `thermal_tune()`, `tune()`, `iv(u, v)`, `pfm_loop(u, v)` | spectroscopy at a point of the image (fractions 0–1): force against distance, the thermal noise spectrum, the cantilever tune, current against bias, the piezoresponse loop |
| `write(path, kind)` | lithography along a path of [x, y] in µm: scratch, oxidize, pole or push |
| `truth()` | the probe on the holder (k, sensitivity, tip radius, f0, Q), the specimen, the scanner |
| `challenge(id, seed)`, `score()`, `reveal()`, `end_challenge()` | a training task with something hidden, scored from the true instrument: `align`, `feedback`, `calibrate`, `modulus` |
| `av.show(x, title)` | an image or a profile (matplotlib on a desktop, the IDE's output panel in the browser) |

## Examples

`examples/`: `quickstart.py`, `tune_feedback.py` (sweep the integral gain on the grating, compare trace with
retrace, keep the best gain that does not oscillate), `calibrate_probe.py` (deflection sensitivity from a force curve
on silicon, spring constant from the thermal noise), `step_height.py` (digital twin: scanner calibration in Z and X
from the 180 nm, 10 µm standard, in NumPy and built in), `modulus_map.py` (PeakForce on the PS–LDPE blend:
histogram of log modulus, two phases), `kpfm_lift.py` (potential contrast against lift height, AM and FM). Open one
in the exhibit with `?script=<name>`.

## Tests

```bash
python3 -m pytest tools/afmview-py/tests
```
