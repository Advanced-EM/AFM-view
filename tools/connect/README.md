# afmview-connect: connect a real AFM to the AFM-view digital twin

Copyright © 2026 Roberto dos Reis. All rights reserved.

One protocol, **afmview-connect/1**, lets a real instrument join the twin. A small service runs on the computer at
the instrument, in front of the vendor's scripting interface. The exhibit, Python scripts and AI agents talk to
that service, never to the vendor's API directly.

```
AFM-view (browser: Digital twin → Connections…, or Python: afmview_connect.Client)
        │  HTTP + JSON on 127.0.0.1, results as AFM-view .npz
        ▼
afmview-connect serve --adapter …   ──▶   adapter   ──▶   NanoScope scripting interface  ──▶   the AFM
```

With a connector running, the twin can:

- **mirror** the instrument: take its mode, scan, gains and setpoints as they change (read-only, no token);
- **send** it the twin's settings, each checked against the limits the instrument's owner set;
- have it **scan** a frame, take a force curve or a cantilever tune, and show the frame beside its own prediction,
  with the trace − retrace difference of both;
- **stop** it: withdraw the tip and abort the scan. Stop needs no token.

## Run

```bash
pip install -e tools/connect
```

```bash
afmview-connect serve --adapter mock
```

That starts a test AFM with no hardware on port 8802 (it scans the same 10 µm pitch, 180 nm grating the twin has).
Open the exhibit, **Digital twin → Connections…**: it looks on ports 8802–8804, and more addresses can be added there.

## A Bruker AFM (NanoScope)

`adapters/bruker.py` covers Dimension-class instruments in three layers, so only the bottom one depends on the
scripting interface your NanoScope version has (Bruker's Python NanoScope API, or the COM interface of an older
version):

| Layer | What it holds |
| --- | --- |
| `NanoScopeBinding` | A dozen calls into NanoScope: get and set a parameter by the name NanoScope shows, engage, withdraw, stage, capture, ramp, tune, abort. **You fill these in** with your API's functions: copy `examples/nanoscope_binding.py`. |
| `BrukerNanoScope` | The translation: parameter names (`PARAMS`), experiment names (`EXPERIMENTS`), and units. NanoScope keeps setpoints in volts; the protocol uses nN and nm, converted with the deflection sensitivity and spring constant NanoScope has calibrated. |
| `adapter(binding, level)` | The connector, at one commissioning level. |

Bring an instrument up in three levels:

| Level | What can change on the instrument | Use it to |
| --- | --- | --- |
| `read` (default) | Nothing | Check that names and units arrive correctly; let the twin mirror the instrument |
| `scan` | Scan size, rate, lines, offsets, gains, setpoints, lift height, bias, within `LIMITS`; frames, force curves and tunes can be captured | Run the twin's settings on a tip the operator engaged at the instrument |
| `full` | Also engage and withdraw, the motorised stage, and the experiment (mode) | Unattended runs |

```bash
afmview-connect serve --adapter bruker --binding nanoscope_binding:Binding
```

```bash
afmview-connect serve --adapter bruker --binding nanoscope_binding:Binding --level scan
```

To try the whole Bruker path without hardware (a fake NanoScope with its parameter names, volts and millivolts):

```bash
afmview-connect serve --adapter bruker --binding fake --level full
```

Before the first run on an instrument, check three tables in `adapters/bruker.py` against your software:
`PARAMS` (the parameter names and units your binding returns), `EXPERIMENTS` (the experiments installed) and
`LIMITS` (what you allow, for your scanner and your probes).

**Other vendors:** subclass `VendorAPI` in `adapters/vendor.py` (eight methods in protocol units) and wrap it in
`VendorAFM`, which keeps the same levels, order and stop. Start it with `--adapter yourpackage.module:factory`.

## Protocol

| Request | Does |
| --- | --- |
| `GET /describe` | Name, kind, modes, the controls with units, limits and whether each is writable, what can be acquired, and whether driving needs a token |
| `GET /state` | The instrument's actual state, in protocol units |
| `POST /state` `{"token", "set": {…}}` | Drives the instrument and returns the state reached |
| `POST /stop` | Withdraws the tip, aborts the scan, zeroes the bias. Always allowed, no token |
| `POST /jobs` `{"format": "afmview-connect/1", "kind": "acquire", "what": "frame"\|"force_curve"\|"tune", "mode", "lines"}` | Starts a job (needs the token) |
| `GET /jobs/<id>`, `/result`, `/preview`, `/events` | Status with `fraction`; the result as `.npz` (one `.npy` per channel, trace and retrace, plus `metadata.json`); the frame so far; server-sent progress events |

**Controls** use one instrument-neutral vocabulary in explicit units (`protocol.CONTROLS`):
- `mode`, `engaged`;
- `scan_size_um`, `scan_rate_Hz`, `samples_per_line`, `scan_angle_deg`, `offset_x_um`, `offset_y_um`, `stage_x_um`, `stage_y_um`;
- `integral_gain`, `proportional_gain`, `force_setpoint_nN`, `amplitude_setpoint_nm`, `free_amplitude_nm`, `drive_frequency_kHz`;
- `lift_height_nm`, `sample_bias_V`, `ac_bias_V`;
- read-backs: `z_position_nm`, `laser_sum_V`, `vertical_deflection_V`, `lateral_deflection_V`, `spring_constant_N_m`, `deflection_sensitivity_nm_V`.

A connector exposes the subset it supports. Channels come back under the twin's names (`height_sensor_trace`,
`amplitude_error_retrace`, `phase_trace`, …), so the twin's analyses and the Python package read them unchanged.

What flows which way:

| | Twin → instrument | Instrument → twin |
| --- | --- | --- |
| Mode, scan size, rate, lines, offsets, gains, setpoints, lift height, bias | yes, within limits | yes |
| Engaged / withdrawn | yes, at level `full` | yes |
| Cantilever tune (drive frequency, free amplitude) | never | free amplitude only |
| Probe calibration (spring constant, sensitivity) | never | shown, not copied: the twin's probe is its own |

Gains are on the instrument's own scale. The twin's gains behave like NanoScope's, but a value that tracks well in
the twin is a starting point on the instrument, not a guarantee.

## Safety when an instrument is driven

- **Local only.** The service listens on 127.0.0.1 and answers browsers only from the exhibit's site and localhost.
- **Read-only by default.** A Bruker connector changes nothing until it is started with `--level scan` or `full`.
- **Pairing token.** Everything that changes the instrument needs the token printed in the connector's terminal. Whoever starts the service at the instrument decides who drives it.
- **Limits.** Values outside the declared limits, or a step larger than allowed, are **refused, never clamped**.
- **The tip.** The stage and the mode are refused while the tip is on the surface. The adapter withdraws first, changes them, and engages last. A scan is refused with the tip withdrawn, a tune with it engaged, and settings are refused while a scan is running.
- **Rate limit and audit log.** Writes are rate-limited; every write, refusal and stop goes to a JSON-lines log.
- **Following.** *Instrument follows the twin* sends changes as you make them and stops by itself at the first value the instrument would refuse. A reminder stays on screen while it runs, and **Stop** always ends it.

The service does not replace the instrument's own protections or an operator at the microscope: start at `read`,
and move up a level only after checking the one below on a sample and probe you can afford to lose.

## From Python

```python
from afmview_connect import Client

afm = Client("http://127.0.0.1:8802", token="…")
afm.set(scan_size_um=10, integral_gain=3)      # refused outside the limits
afm.set(engaged=True)
data = afm.frame()                             # {"height_sensor_trace": array, …, "meta": {...}}
afm.stop()
```

## Tests

```bash
python3 -m pytest tools/connect/tests
```

```bash
node tests/connect.mjs
```

The first covers pairing, limits, the tip rule, the order of a change, stop, and the Bruker unit conversions
against the fake NanoScope. The second covers the exhibit's side and talks to both connectors.
