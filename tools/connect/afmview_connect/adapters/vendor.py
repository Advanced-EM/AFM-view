"""A real AFM through its vendor's API, as an afmview-connect/1 instrument.

Copyright (c) 2026 Roberto dos Reis. All rights reserved.

Two classes:
- **VendorAPI** is the short list of calls the connector needs from the instrument, in protocol units. Subclass
  it and fill each method with your vendor's SDK or scripting interface (see examples/my_afm.py).
- **VendorAFM** is the adapter built on it. It holds the parts that should not be rewritten per instrument: what
  is exposed, the safe order of a change, the checks before a scan, and a stop that never raises.

Commission it in stages. With no `drive` argument everything the instrument reports is **read-only**: the twin can
mirror the instrument and nothing can move. Then allow the scan and feedback settings, each with limits you choose,
and only then `engaged` and the stage:

    VendorAFM(MyAPI())                                                    # stage 1: read only
    VendorAFM(MyAPI(), drive={"scan_size_um": Control("scan_size_um", True, 0.5, 50),
                              "scan_rate_Hz": Control("scan_rate_Hz", True, 0.2, 2)}, acquire=True)
"""
from __future__ import annotations

import threading

from ..protocol import CONTROLS, Control, Description, ProtocolError
from .base import Adapter

# changed in this order, between "withdraw first" and "engage last"
ORDER = ("mode", "stage_x_um", "stage_y_um", "sample_bias_V", "ac_bias_V", "scan_size_um", "scan_rate_Hz", "samples_per_line",
         "scan_angle_deg", "offset_x_um", "offset_y_um", "drive_frequency_kHz", "free_amplitude_nm", "amplitude_setpoint_nm",
         "force_setpoint_nN", "lift_height_nm", "integral_gain", "proportional_gain")
# never writable while the tip is on the surface, whatever the lab's `drive` says
WITHDRAWN_ONLY = ("mode", "stage_x_um", "stage_y_um")


class VendorAPI:
    """What the connector needs from the instrument. Values are in protocol units (protocol.CONTROLS): convert from
    the vendor's units here (volts to nN with the calibration in use, metres to µm, and so on)."""

    name = "AFM"
    vendor = ""
    model = ""
    version = ""
    modes: tuple = ("tapping",)  # the twin's mode keys this instrument and probe can run now

    def read(self) -> dict:
        """The actual state: every protocol control this instrument can report, including "mode" and "engaged"."""
        raise NotImplementedError

    def keys(self) -> tuple:
        """Every protocol control this instrument can report in some mode (a setpoint that only exists in contact,
        say). By default: what read() reports now."""
        return tuple(self.read())

    def write(self, key: str, value) -> None:
        """Set one control (never "engaged": that is withdraw() and engage()). Block until it is set."""
        raise NotImplementedError

    def withdraw(self) -> None:
        """Take the tip off the surface. Block until it is off."""
        raise NotImplementedError

    def engage(self) -> None:
        """Approach and engage with the instrument's own engage routine. Block until it is on the surface."""
        raise NotImplementedError

    def scan_frame(self, lines: int | None, on_line, aborted: threading.Event) -> dict:
        """Capture one frame. Call on_line(j, n, height_so_far) as lines arrive (height_so_far: 2D array or None)
        and stop early if aborted.is_set(). Return {name: 2D float array}: height_sensor_trace, height_sensor_retrace
        and the other channels, named as the twin names them (amplitude_error_trace, phase_trace, …), with a
        matching {name: unit} under the key "units"."""
        raise NotImplementedError

    def force_curve(self) -> dict:
        """One force curve at the current position: curve_z_nm, curve_approach_nN, curve_retract_nN."""
        raise NotImplementedError

    def tune(self) -> dict:
        """A cantilever tune: tune_frequency_kHz, tune_amplitude, tune_phase."""
        raise NotImplementedError

    def abort(self) -> None:
        """Abort a running scan or ramp."""


class VendorAFM(Adapter):
    def __init__(self, api: VendorAPI, drive: dict[str, Control] | None = None, acquire: bool = False):
        self.api = api
        self.aborted = threading.Event()
        drive = dict(drive or {})
        for k, c in drive.items():
            if k not in CONTROLS or c.key != k:
                raise ProtocolError(f"{k} is not a protocol control")
            if k in WITHDRAWN_ONLY:
                c.withdrawn_only = True
        seen = [k for k in api.keys() if k in CONTROLS]
        controls = {k: drive.get(k, Control(k)) for k in seen}
        for k in drive:
            if k not in controls:
                raise ProtocolError(f"{k} is in drive but the instrument does not report it")
        own = type(api)
        what = tuple(w for w, m in (("frame", "scan_frame"), ("force_curve", "force_curve"), ("tune", "tune")) if getattr(own, m) is not getattr(VendorAPI, m))
        self.description = Description(
            name=api.name, kind="instrument", vendor=api.vendor, model=api.model, version=api.version, modes=tuple(api.modes),
            controls=controls, acquisitions=("acquire",) if acquire and what else (), what=what or ("frame",),
            notes="read-only" if not any(c.writable for c in controls.values()) else "",
        )

    def read_state(self) -> dict:
        return {k: v for k, v in self.api.read().items() if k in self.description.controls}

    def apply(self, changes: dict) -> dict:
        if changes.get("engaged") is False:
            self.api.withdraw()
        for k in ORDER:
            if k in changes:
                self.api.write(k, changes[k])
        if changes.get("engaged") is True:
            self.api.engage()
        return self.read_state()

    def run(self, job: dict, progress) -> dict:
        self.aborted.clear()
        st = self.read_state()
        what = job["what"]
        if st.get("mode") is not None and job["mode"] != st["mode"]:
            raise RuntimeError(f"the instrument is in {st['mode']} mode, not {job['mode']}")
        if what == "tune":
            if st.get("engaged"):
                raise RuntimeError("withdraw the tip before tuning the cantilever")
            progress("sweeping the drive frequency")
            res = self.api.tune()
        else:
            if not st.get("engaged"):
                raise RuntimeError("the tip is withdrawn: engage before scanning")
            if what == "force_curve":
                progress("ramping")
                res = self.api.force_curve()
            else:
                res = self.api.scan_frame(job.get("lines"), lambda j, n, img=None: progress(f"line {j + 1} of {n}", (j + 1) / n, preview=img), self.aborted)
        res = dict(res)
        units = res.pop("units", {})
        cal = {}
        frame = res.get("height_sensor_trace")
        if frame is not None and st.get("scan_size_um"):
            n = frame.shape[0]
            cal = {"pixel_nm": st["scan_size_um"] * 1000 / n, "fov_um": st["scan_size_um"], "lines": n, "scan_rate_Hz": st.get("scan_rate_Hz"), "fast_axis": "x (columns)"}
        return {"arrays": res, "meta": {"simulated": False, "instrument": self.description.name, "vendor": self.api.vendor, "model": self.api.model,
                                        "mode": st.get("mode"), "state": st, "calibration": cal,
                                        "arrays": {k: {"units": units.get(k, "")} for k in res}}}

    def stop(self) -> None:
        self.aborted.set()
        steps = [self.api.abort, self.api.withdraw]
        if self.description.controls.get("sample_bias_V") and self.description.controls["sample_bias_V"].writable:
            steps.append(lambda: self.api.write("sample_bias_V", 0.0))
        for fn in steps:
            try:
                fn()
            except Exception:
                pass  # stop must never raise
