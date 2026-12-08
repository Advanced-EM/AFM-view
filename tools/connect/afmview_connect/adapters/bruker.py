"""Bruker Dimension-class AFMs (NanoScope software) as an afmview-connect/1 instrument.

Copyright (c) 2026 Roberto dos Reis. All rights reserved.

Three layers, so that only the bottom one depends on the scripting interface your NanoScope version has
(Bruker's Python NanoScope API, or an older COM interface):

- **NanoScopeBinding**: a dozen calls (get and set a parameter by the name NanoScope shows for it, engage,
  withdraw, stage, capture, ramp, tune, abort). Fill these with your API's functions: see
  examples/nanoscope_binding.py. Nothing in this file guesses the vendor's function names.
- **BrukerNanoScope** (a VendorAPI): translates between the protocol and NanoScope: parameter names (PARAMS),
  experiment names (EXPERIMENTS), and units. NanoScope holds setpoints in volts; the protocol uses nN and nm, so the
  conversion uses the deflection sensitivity and spring constant the instrument has calibrated:
      force [nN] = setpoint [V] × sensitivity [nm/V] × k [N/m]
      amplitude [nm] = amplitude [mV] × sensitivity [nm/V] / 1000
- **adapter(binding, level)**: a VendorAFM with the limits of one commissioning level:
      read   nothing can be changed (the twin mirrors the instrument)
      scan   scan size, rate, offsets, gains and setpoints, within LIMITS; frames can be captured
      full   also engage and withdraw, the motorised stage and the experiment (mode)

`FakeNanoScope` is a binding with no hardware (volts and millivolts as NanoScope has them) for testing this path:
    afmview-connect serve --adapter bruker --binding fake --level full
"""
from __future__ import annotations

import threading

import numpy as np

from ..protocol import Control
from .vendor import VendorAFM, VendorAPI

# protocol control -> (the parameter's name in NanoScope's parameter list, factor from NanoScope's unit to the
# protocol's). Check the names against your software version and the units against what your binding returns.
PARAMS = {
    "scan_size_um": ("Scan Size", 1.0),            # µm
    "scan_rate_Hz": ("Scan Rate", 1.0),            # Hz
    "samples_per_line": ("Samples/Line", 1.0),
    "scan_angle_deg": ("Scan Angle", 1.0),         # deg
    "offset_x_um": ("X Offset", 1.0),              # µm
    "offset_y_um": ("Y Offset", 1.0),              # µm
    "integral_gain": ("Integral Gain", 1.0),
    "proportional_gain": ("Proportional Gain", 1.0),
    "drive_frequency_kHz": ("Drive Frequency", 1.0),  # kHz
    "lift_height_nm": ("Lift Scan Height", 1.0),   # nm
    "sample_bias_V": ("Sample Bias", 1.0),         # V
    "ac_bias_V": ("AC Bias", 1.0),                 # V
    "z_position_nm": ("Z Position", 1.0),          # nm
    "laser_sum_V": ("Sum", 1.0),                   # V
    "vertical_deflection_V": ("Vertical Deflection", 1.0),
    "lateral_deflection_V": ("Horizontal Deflection", 1.0),
    "spring_constant_N_m": ("Spring Constant", 1.0),
    "deflection_sensitivity_nm_V": ("Deflection Sensitivity", 1.0),
}
# setpoints, in the controller's volts (or millivolts): converted with the calibration in use
SETPOINT_V = {"contact": "Deflection Setpoint", "pft": "Peak Force Setpoint"}   # V
AMPLITUDE_SETPOINT_MV = "Amplitude Setpoint"                                    # mV
FREE_AMPLITUDE_MV = "Free Amplitude"                                            # mV, the target the auto tune drives to
# which feedback each mode of the twin uses (js/modes.js fbOf)
FEEDBACK = {"contact": "contact", "lfm": "contact", "cafm": "contact", "scm": "contact", "ssrm": "contact", "pfm": "contact",
            "pft": "pft", "fv": "contact", "tapping": "tap", "harmonix": "tap", "tr": "tap", "mfm": "tap", "efm": "tap", "kpfm": "tap"}
# the twin's mode -> the NanoScope experiment that runs it. Edit to the experiments installed on your system.
EXPERIMENTS = {
    "contact": "Contact Mode in Air", "tapping": "Tapping Mode in Air", "pft": "PeakForce QNM in Air", "lfm": "Lateral Force Microscopy",
    "fv": "Force Volume", "tr": "Torsional Resonance Mode", "cafm": "TUNA", "scm": "SCM", "ssrm": "SSRM", "pfm": "Piezoresponse",
    "mfm": "MFM", "efm": "EFM", "kpfm": "Surface Potential",
}
# limits for the levels that drive: conservative for a 90 µm scanner; edit for your instrument and your probes
LIMITS = {
    "scan_size_um": dict(min=0.1, max=90), "scan_rate_Hz": dict(min=0.1, max=4), "samples_per_line": dict(min=64, max=1024),
    "scan_angle_deg": dict(min=-180, max=180), "offset_x_um": dict(min=-40, max=40, max_step=20), "offset_y_um": dict(min=-40, max=40, max_step=20),
    "integral_gain": dict(min=0.05, max=20), "proportional_gain": dict(min=0, max=80),
    "force_setpoint_nN": dict(min=0.05, max=500, max_step=100), "amplitude_setpoint_nm": dict(min=1, max=200),
    "lift_height_nm": dict(min=5, max=300), "sample_bias_V": dict(min=-10, max=10, max_step=5),
}
FULL = {"engaged": {}, "mode": {}, "stage_x_um": dict(min=-75_000, max=75_000, max_step=2_000), "stage_y_um": dict(min=-75_000, max=75_000, max_step=2_000)}
LEVELS = ("read", "scan", "full")


class NanoScopeBinding:
    """The calls into NanoScope. Each takes and returns what NanoScope itself shows (its names, its units)."""

    software = "NanoScope"
    model = "Dimension"

    def get(self, name: str):
        """The value of a parameter, by its name in NanoScope's parameter list. None if this mode does not have it."""
        raise NotImplementedError("bind NanoScopeBinding.get to your NanoScope API")

    def set(self, name: str, value) -> None:
        raise NotImplementedError("bind NanoScopeBinding.set to your NanoScope API")

    def experiment(self) -> str:
        """The name of the experiment that is open."""
        raise NotImplementedError

    def set_experiment(self, name: str) -> None:
        raise NotImplementedError

    def engaged(self) -> bool:
        raise NotImplementedError

    def engage(self) -> None:
        raise NotImplementedError

    def withdraw(self) -> None:
        raise NotImplementedError

    def stage(self) -> tuple[float, float]:
        """The motorised stage position, (x, y) in µm."""
        raise NotImplementedError

    def move_stage(self, x_um: float, y_um: float) -> None:
        raise NotImplementedError

    def capture(self, on_line, aborted: threading.Event) -> dict:
        """Capture the next whole frame. Returns {channel name as NanoScope shows it: {"trace": 2D array,
        "retrace": 2D array, "unit": str}}, for example "Height Sensor", "Amplitude Error", "Phase"."""
        raise NotImplementedError

    def ramp(self) -> dict:
        """One force ramp: {"z_nm": array, "approach_V": array, "retract_V": array} (deflection in volts)."""
        raise NotImplementedError

    def tune(self) -> dict:
        """A cantilever tune: {"frequency_kHz": array, "amplitude_mV": array, "phase_deg": array}."""
        raise NotImplementedError

    def abort(self) -> None:
        """Abort the capture or ramp that is running."""


def channel_key(name: str) -> str:
    """NanoScope's channel name as the twin names its arrays: "Height Sensor" -> "height_sensor"."""
    return "_".join(name.lower().replace("-", " ").split())


class BrukerNanoScope(VendorAPI):
    vendor = "Bruker"

    def __init__(self, binding: NanoScopeBinding, experiments: dict | None = None):
        self.b = binding
        self.name = f"Bruker {binding.model} ({binding.software})"
        self.model, self.version = binding.model, binding.software
        self.experiments = dict(experiments or EXPERIMENTS)
        self.modes = tuple(self.experiments)

    # -- the calibration NanoScope has for the mounted probe
    def _cal(self) -> tuple[float | None, float | None]:
        return self.b.get(PARAMS["deflection_sensitivity_nm_V"][0]), self.b.get(PARAMS["spring_constant_N_m"][0])

    def _mode(self) -> str | None:
        exp = self.b.experiment()
        return next((m for m, e in self.experiments.items() if e == exp), None)

    def keys(self) -> tuple:
        k = ["engaged", "mode", *PARAMS, "force_setpoint_nN", "amplitude_setpoint_nm", "free_amplitude_nm"]
        try:
            self.b.stage()
            k += ["stage_x_um", "stage_y_um"]
        except NotImplementedError:
            pass
        return tuple(k)

    def read(self) -> dict:
        out = {"engaged": bool(self.b.engaged())}
        mode = self._mode()
        if mode:
            out["mode"] = mode
        for key, (name, f) in PARAMS.items():
            v = self.b.get(name)
            if isinstance(v, (int, float)) and not isinstance(v, bool):
                out[key] = float(v) * f
        sens, k = out.get("deflection_sensitivity_nm_V"), out.get("spring_constant_N_m")
        fb = FEEDBACK.get(mode)
        if fb in SETPOINT_V and sens and k:
            v = self.b.get(SETPOINT_V[fb])
            if isinstance(v, (int, float)):
                out["force_setpoint_nN"] = float(v) * sens * k
        if fb == "tap" and sens:
            for key, name in (("amplitude_setpoint_nm", AMPLITUDE_SETPOINT_MV), ("free_amplitude_nm", FREE_AMPLITUDE_MV)):
                v = self.b.get(name)
                if isinstance(v, (int, float)):
                    out[key] = float(v) * sens / 1000
        try:
            out["stage_x_um"], out["stage_y_um"] = (float(v) for v in self.b.stage())
        except NotImplementedError:
            pass
        return out

    def write(self, key: str, value) -> None:
        if key == "mode":
            return self.b.set_experiment(self.experiments[value])
        if key in ("stage_x_um", "stage_y_um"):
            x, y = self.b.stage()
            return self.b.move_stage(value if key == "stage_x_um" else x, value if key == "stage_y_um" else y)
        sens, k = self._cal()
        if key == "force_setpoint_nN":
            fb = FEEDBACK.get(self._mode())
            if fb not in SETPOINT_V:
                raise RuntimeError("this mode has no force setpoint")
            if not sens or not k:
                raise RuntimeError("the force setpoint needs the deflection sensitivity and spring constant: calibrate the probe in NanoScope first")
            return self.b.set(SETPOINT_V[fb], value / (sens * k))
        if key == "amplitude_setpoint_nm":
            if not sens:
                raise RuntimeError("the amplitude setpoint needs the deflection sensitivity: calibrate it in NanoScope first")
            return self.b.set(AMPLITUDE_SETPOINT_MV, value * 1000 / sens)
        name, f = PARAMS[key]
        if self.b.get(name) is None:
            raise RuntimeError(f"NanoScope has no {name!r} in this mode")
        self.b.set(name, int(round(value)) if key == "samples_per_line" else value / f)

    def withdraw(self) -> None:
        self.b.withdraw()

    def engage(self) -> None:
        self.b.engage()

    def scan_frame(self, lines, on_line, aborted) -> dict:
        if lines and lines != self.b.get(PARAMS["samples_per_line"][0]):
            raise RuntimeError(f"the instrument is set to {self.b.get(PARAMS['samples_per_line'][0]):g} samples per line: change it there, or send samples_per_line first")
        out, units = {}, {}
        for name, ch in self.b.capture(on_line, aborted).items():
            for d in ("trace", "retrace"):
                if ch.get(d) is not None:
                    out[f"{channel_key(name)}_{d}"] = np.asarray(ch[d], dtype=np.float32)
                    units[f"{channel_key(name)}_{d}"] = ch.get("unit", "")
        return out | {"units": units}

    def force_curve(self) -> dict:
        sens, k = self._cal()
        if not sens or not k:
            raise RuntimeError("a force curve in nN needs the deflection sensitivity and spring constant: calibrate the probe in NanoScope first")
        r = self.b.ramp()
        nN = lambda v: (np.asarray(v, dtype=np.float32) * sens * k).astype(np.float32)
        return {"curve_z_nm": np.asarray(r["z_nm"], dtype=np.float32), "curve_approach_nN": nN(r["approach_V"]), "curve_retract_nN": nN(r["retract_V"]),
                "units": {"curve_z_nm": "nm", "curve_approach_nN": "nN", "curve_retract_nN": "nN"}}

    def tune(self) -> dict:
        r = self.b.tune()
        sens, _ = self._cal()
        amp = np.asarray(r["amplitude_mV"], dtype=np.float32)
        return {"tune_frequency_kHz": np.asarray(r["frequency_kHz"], dtype=np.float32), "tune_amplitude": amp * sens / 1000 if sens else amp,
                "tune_phase": np.asarray(r["phase_deg"], dtype=np.float32),
                "units": {"tune_frequency_kHz": "kHz", "tune_amplitude": "nm" if sens else "mV", "tune_phase": "deg"}}

    def abort(self) -> None:
        self.b.abort()


def adapter(binding: NanoScopeBinding, level: str = "read", limits: dict | None = None, experiments: dict | None = None) -> VendorAFM:
    """The connector for one commissioning level (read, scan or full)."""
    if level not in LEVELS:
        raise ValueError(f"level is one of {', '.join(LEVELS)}")
    api = BrukerNanoScope(binding, experiments)
    lim = {**LIMITS, **(limits or {})}
    drive = {}
    if level != "read":
        drive = {k: Control(k, True, **v) for k, v in lim.items() if k in api.keys()}
    if level == "full":
        for k, v in FULL.items():
            drive[k] = Control(k, True, choices=tuple(api.experiments) if k == "mode" else None, **v)
    return VendorAFM(api, drive=drive, acquire=level != "read")


class FakeNanoScope(NanoScopeBinding):
    """A NanoScope with no hardware, for testing the Bruker path: parameters under NanoScope's names and in its
    units (setpoints in V and mV), over the test AFM's grating and feedback loop."""

    software = "NanoScope (fake, no hardware)"
    model = "Dimension Icon"

    def __init__(self, speed: float = 20.0):
        from .mock import MockAFM

        self.afm = MockAFM(speed)
        self.calls: list = []  # what was asked of it, in order (tests)
        self.p = {"Scan Size": 30.0, "Scan Rate": 1.0, "Samples/Line": 256, "Scan Angle": 0.0, "X Offset": 0.0, "Y Offset": 0.0,
                  "Integral Gain": 2.0, "Proportional Gain": 5.0, "Drive Frequency": 297.6, "Sample Bias": 0.0, "Z Position": 0.0, "Sum": 6.2,
                  "Vertical Deflection": 0.02, "Horizontal Deflection": -0.01, "Spring Constant": 38.4, "Deflection Sensitivity": 61.5,
                  "Amplitude Setpoint": 569.1, "Free Amplitude": 813.0, "Deflection Setpoint": 0.1, "Peak Force Setpoint": 0.05}
        self.exp, self.on, self.xy = "Tapping Mode in Air", False, [0.0, 0.0]

    def get(self, name):
        return self.p.get(name)

    def set(self, name, value):
        self.calls.append(("set", name, value))
        if name not in self.p:
            raise RuntimeError(f"NanoScope has no parameter {name!r} in this mode")
        self.p[name] = value

    def experiment(self):
        return self.exp

    def set_experiment(self, name):
        self.calls.append(("experiment", name))
        self.exp = name

    def engaged(self):
        return self.on

    def engage(self):
        self.calls.append(("engage",))
        self.on = True

    def withdraw(self):
        self.calls.append(("withdraw",))
        self.on = False

    def stage(self):
        return tuple(self.xy)

    def move_stage(self, x_um, y_um):
        self.calls.append(("stage", x_um, y_um))
        if self.on:
            raise RuntimeError("NanoScope refuses to move the stage while engaged")
        self.xy = [x_um, y_um]

    def capture(self, on_line, aborted):
        self.calls.append(("capture",))
        mode = {"Contact Mode in Air": "contact", "PeakForce QNM in Air": "pft"}.get(self.exp, "tapping")
        st = self.afm.read_state() | {"mode": mode, "engaged": True, "scan_size_um": self.p["Scan Size"], "scan_rate_Hz": self.p["Scan Rate"],
                                      "offset_x_um": self.p["X Offset"], "offset_y_um": self.p["Y Offset"], "stage_x_um": self.xy[0], "stage_y_um": self.xy[1],
                                      "integral_gain": self.p["Integral Gain"]}
        self.afm.state.update(st)
        self.afm.aborted = aborted
        res = self.afm.run({"mode": mode, "what": "frame", "lines": int(self.p["Samples/Line"])},
                           lambda msg, frac=None, preview=None: on_line(int(round(frac * self.p["Samples/Line"])) - 1, int(self.p["Samples/Line"]), preview))
        a, err = res["arrays"], {"tapping": "Amplitude Error", "contact": "Deflection Error", "pft": "Peak Force Error"}[mode]
        ek = channel_key(err)
        return {"Height Sensor": {"trace": a["height_sensor_trace"], "retrace": a["height_sensor_retrace"], "unit": "nm"},
                err: {"trace": a[f"{ek}_trace"], "retrace": a[f"{ek}_retrace"], "unit": "nN" if mode == "pft" else "mV"}}

    def ramp(self):
        self.calls.append(("ramp",))
        z = np.linspace(-100, 50, 300)
        s = self.p["Deflection Sensitivity"]
        return {"z_nm": z, "approach_V": np.where(z > 0, z / s, 0.0), "retract_V": np.where(z > -12, z / s, 0.0)}

    def tune(self):
        self.calls.append(("tune",))
        f0, q = 298.4, 420.0
        f = np.linspace(f0 * 0.985, f0 * 1.015, 400)
        r = f / f0
        return {"frequency_kHz": f, "amplitude_mV": self.p["Free Amplitude"] / q / np.sqrt((1 - r**2) ** 2 + (r / q) ** 2),
                "phase_deg": np.degrees(np.arctan2(r / q, 1 - r**2))}

    def abort(self):
        self.calls.append(("abort",))
