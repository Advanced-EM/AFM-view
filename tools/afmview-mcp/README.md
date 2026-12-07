# afmview-mcp

An MCP server that lets an AI agent (Claude, an emskills agent, …) use the AFM-view digital twin.

- **Headless:** `simulate` runs the simulator in Node, scans a complete frame and writes every channel the mode
  records, trace and retrace, as NumPy `.npz` (height sensor, error, phase, modulus, adhesion, friction, current,
  potential, … in physical units) with `metadata.json`. `twin` drives one persistent headless AFM with the same
  calls as the Python package: challenges, the instrument profile, probe calibration, force curves, analyses.
- **Live:** after the visitor clicks **Connect agent** (Controls → Voice and agent), the exhibit connects to
  `ws://127.0.0.1:8794` and the `exhibit_*` tools read the state, change settings, acquire, analyze, speak, and
  receive what the visitor says or types that the exhibit does not understand itself.

| Tool | What it does |
| --- | --- |
| `simulate` | one-off headless acquisition, optionally analyzed |
| `twin` | `info`, `state`, `get`, `set`, `command`, `action`, `profile`, `acquire`, `analyze`, `step`, `settle`, `force_curve`, `tune`, `thermal`, `iv`, `pfm_loop`, `write`, `truth`, `challenge`, `score`, `reveal`, `end_challenge` |
| `exhibit_status`, `exhibit_set`, `exhibit_action`, `exhibit_command` | read and drive the open exhibit |
| `exhibit_acquire`, `exhibit_analyze` | record (images inline, `.npz` on disk) and measure |
| `exhibit_say`, `exhibit_wait_for_voice` | talk with the visitor |

Analyses: `measure_roughness`, `calibrate_scanner` (step height and pitch of the grating), `measure_particles` (tip
radius from the gold particles), `calibrate_probe` (thermal tune), `calibrate_sensitivity` (force curve on a hard
surface), `measure_modulus`, `measure_friction`, `measure_period`, `measure_potential`, `measure_oxide`. Each returns
the measurement and the simulator's truth. Forces and moduli come through the probe calibration in use, which starts
at the values on the probe's box: calibrating is part of the work.

## Install

```bash
cd tools/afmview-mcp && npm install
claude mcp add afmview -- node "$PWD/server.mjs"
```

Environment: `AFMVIEW_PORT` (8794; TEM-view's server uses 8790 and SEM-view's 8792, so all can run; the exhibit also
tries 8795, for a second server started with `AFMVIEW_PORT=8795`), `AFMVIEW_ORIGINS` (sites allowed to connect besides
localhost; default the exhibit's GitHub Pages site), `AFMVIEW_OUT` (where files go; `./afmview-out`).
The exhibit refuses changes while a training task runs, so the behavior data stays the visitor's own.

## Test

```bash
node test.mjs           # headless
node test.mjs --live    # then open the exhibit and click Connect agent
```
