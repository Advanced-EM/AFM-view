"""A test instrument: behaves like an AFM behind a vendor API, without hardware.

Copyright (c) 2026 Roberto dos Reis. All rights reserved.

Use it to develop and test driving from AFM-view (and as a reference for a real adapter). It keeps a state, takes
time to move the stage and to engage, refuses to scan with the tip withdrawn, and scans the same 10 µm pitch,
180 nm calibration grating the twin has, line by line, through a feedback loop that lags at low gain and rings at
high gain. So a client can see that its settings arrived, and the twin's prediction can be compared with it.
"""
from __future__ import annotations

import math
import threading
import time

import numpy as np

from ..protocol import Control, Description
from .base import Adapter

ERROR_NAME = {"tapping": "amplitude_error", "contact": "deflection_error", "pft": "peak_force_error"}
PITCH_UM, DEPTH_NM = 10.0, 180.0


class MockAFM(Adapter):
    def __init__(self, speed: float = 20.0):
        self.speed = speed  # how much faster than real time it scans and moves (a 256-line frame at 1 Hz: 13 s)
        C = Control
        self.description = Description(
            name="Test AFM (no hardware)", kind="instrument", version="1", vendor="AFM-view", model="mock",
            modes=("contact", "tapping", "pft"), acquisitions=("acquire",), what=("frame", "force_curve", "tune"),
            notes="A simulated instrument for testing. It scans a 10 µm pitch, 180 nm grating.",
            controls={
                "mode": C("mode", True, choices=("contact", "tapping", "pft"), withdrawn_only=True),
                "engaged": C("engaged", True),
                "scan_size_um": C("scan_size_um", True, 0.1, 90),
                "scan_rate_Hz": C("scan_rate_Hz", True, 0.1, 20),
                "samples_per_line": C("samples_per_line", True, 64, 1024),
                "offset_x_um": C("offset_x_um", True, -45, 45, max_step=20),
                "offset_y_um": C("offset_y_um", True, -45, 45, max_step=20),
                "stage_x_um": C("stage_x_um", True, -75_000, 75_000, max_step=2_000, withdrawn_only=True),
                "stage_y_um": C("stage_y_um", True, -75_000, 75_000, max_step=2_000, withdrawn_only=True),
                "integral_gain": C("integral_gain", True, 0.05, 20),
                "proportional_gain": C("proportional_gain", True, 0, 80),
                "force_setpoint_nN": C("force_setpoint_nN", True, 0.05, 500, max_step=100),
                "amplitude_setpoint_nm": C("amplitude_setpoint_nm", True, 1, 200),
                "free_amplitude_nm": C("free_amplitude_nm", True, 2, 200),
                "drive_frequency_kHz": C("drive_frequency_kHz", True, 250, 350),
                "sample_bias_V": C("sample_bias_V", True, -10, 10, max_step=5),
                "z_position_nm": C("z_position_nm"), "laser_sum_V": C("laser_sum_V"),
                "vertical_deflection_V": C("vertical_deflection_V"), "lateral_deflection_V": C("lateral_deflection_V"),
                "spring_constant_N_m": C("spring_constant_N_m"), "deflection_sensitivity_nm_V": C("deflection_sensitivity_nm_V"),
            },
        )
        self.state = {"mode": "tapping", "engaged": False, "scan_size_um": 30.0, "scan_rate_Hz": 1.0, "samples_per_line": 256.0,
                      "offset_x_um": 0.0, "offset_y_um": 0.0, "stage_x_um": 0.0, "stage_y_um": 0.0, "integral_gain": 2.0,
                      "proportional_gain": 5.0, "force_setpoint_nN": 150.0, "amplitude_setpoint_nm": 35.0, "free_amplitude_nm": 50.0,
                      "drive_frequency_kHz": 297.6, "sample_bias_V": 0.0, "z_position_nm": 0.0, "laser_sum_V": 6.2,
                      "vertical_deflection_V": 0.02, "lateral_deflection_V": -0.01, "spring_constant_N_m": 38.4,
                      "deflection_sensitivity_nm_V": 61.5}
        self.lock = threading.Lock()
        self.aborted = threading.Event()

    def read_state(self) -> dict:
        with self.lock:
            return dict(self.state)

    def apply(self, changes: dict) -> dict:
        # a safe order: withdraw first if asked, then the mode and the stage (both only while withdrawn), the bias,
        # the scan and the feedback, and engage last
        order = ["engaged"] if changes.get("engaged") is False else []
        order += [k for k in ("mode", "stage_x_um", "stage_y_um", "sample_bias_V", "scan_size_um", "scan_rate_Hz", "samples_per_line",
                              "offset_x_um", "offset_y_um", "drive_frequency_kHz", "free_amplitude_nm", "amplitude_setpoint_nm",
                              "force_setpoint_nN", "integral_gain", "proportional_gain") if k in changes]
        if changes.get("engaged") is True:
            order.append("engaged")
        for k in order:
            if k.startswith("stage"):  # motion takes time
                time.sleep(min(2.0, abs(changes[k] - self.state[k]) / 1000) / self.speed)
            if k == "engaged" and changes[k] and not self.state["engaged"]:  # the approach
                time.sleep(4.0 / self.speed)
            with self.lock:
                self.state[k] = changes[k]
                if k == "engaged":
                    self.state["z_position_nm"] = -1200.0 if changes[k] else 0.0
        return self.read_state()

    # ------------------------------------------------------------------ the specimen and the loop
    def _surface(self, st: dict, n: int) -> np.ndarray:
        """The grating under the scan: 5 µm square pits on a 10 µm pitch, 180 nm deep, on a slightly tilted sample."""
        s = st["scan_size_um"]
        x = st["stage_x_um"] + st["offset_x_um"] + (np.arange(n) / n - 0.5) * s
        y = st["stage_y_um"] + st["offset_y_um"] + (np.arange(n) / n - 0.5) * s
        X, Y = np.meshgrid(x, y)
        pit = (np.mod(X, PITCH_UM) < PITCH_UM / 2) & (np.mod(Y, PITCH_UM) < PITCH_UM / 2)
        return -DEPTH_NM * pit + 3.0 * (X - X.mean()) - 1.5 * (Y - Y.mean())  # nm; tilt in nm per µm

    def _track(self, h: np.ndarray, st: dict, forward: bool) -> np.ndarray:
        """The height the loop records along each line: a first-order follower whose bandwidth grows with the
        integral gain, with a momentum term that makes it ring when the gain is too high."""
        n = h.shape[1]
        dt = 1.0 / (2 * st["scan_rate_Hz"] * n)  # seconds per pixel
        a = 1 - math.exp(-2 * math.pi * 60 * st["integral_gain"] * dt)
        m = min(0.9, max(0.0, (st["integral_gain"] - 8) / 10))
        z = np.empty_like(h)
        cols = range(n) if forward else range(n - 1, -1, -1)
        cur = prev = h[:, 0 if forward else n - 1].copy()
        for i in cols:
            nxt = cur + a * (h[:, i] - cur) + m * (cur - prev)
            prev, cur = cur, nxt
            z[:, i] = cur
        return z

    def run(self, job: dict, progress) -> dict:
        self.aborted.clear()
        st = self.read_state()
        what = job["what"]
        if job["mode"] != st["mode"]:
            raise RuntimeError(f"the instrument is in {st['mode']} mode, not {job['mode']}")
        if what == "tune":
            return self._tune(st, progress)
        if not st["engaged"]:
            raise RuntimeError("the tip is withdrawn: engage before scanning")
        if what == "force_curve":
            return self._curve(st, progress)
        n = int(job.get("lines") or st["samples_per_line"])
        rng = np.random.default_rng(int(job.get("seed", 0)))
        h = self._surface(st, n)
        out = {}
        for name, fwd in (("trace", True), ("retrace", False)):
            z = self._track(h, st, fwd)
            out[f"height_sensor_{name}"] = (z + rng.normal(0, 0.05, z.shape)).astype(np.float32)
            out[f"{ERROR_NAME[st['mode']]}_{name}"] = ((h - z) * 8 + rng.normal(0, 0.4, z.shape)).astype(np.float32)
        line_s = 1.0 / st["scan_rate_Hz"] / self.speed
        shown = np.full((n, n), np.nan, dtype=np.float32)
        for j in range(n):  # the frame arrives line by line
            end = time.time() + line_s
            while time.time() < end:
                if self.aborted.is_set():
                    raise RuntimeError("scan aborted")
                time.sleep(min(0.02, line_s))
            shown[j] = out["height_sensor_trace"][j]
            if j % 8 == 7 or j == n - 1:
                progress(f"line {j + 1} of {n}", (j + 1) / n, preview=np.nan_to_num(shown, nan=float(np.nanmin(shown))))
        err_unit = "nN" if st["mode"] == "pft" else "mV"
        units = {k: ("nm" if k.startswith("height") else err_unit) for k in out}
        return {"arrays": out, "meta": self._meta(st, {"pixel_nm": st["scan_size_um"] * 1000 / n, "fov_um": st["scan_size_um"], "lines": n,
                                                        "scan_rate_Hz": st["scan_rate_Hz"], "fast_axis": "x (columns)"}, units)}

    def _curve(self, st: dict, progress) -> dict:
        progress("ramping")
        time.sleep(1.0 / self.speed)
        z = np.linspace(-100, 50, 300, dtype=np.float32)  # nm, piezo travel past contact
        k = st["spring_constant_N_m"]
        app = np.where(z > 0, k * z, 0.0)
        ret = np.where(z > -12, k * z, 0.0)  # adhesion holds the tip until −12 nm
        return {"arrays": {"curve_z_nm": z, "curve_approach_nN": app.astype(np.float32), "curve_retract_nN": ret.astype(np.float32)},
                "meta": self._meta(st, {}, {"curve_z_nm": "nm", "curve_approach_nN": "nN", "curve_retract_nN": "nN"})}

    def _tune(self, st: dict, progress) -> dict:
        if st["engaged"]:
            raise RuntimeError("withdraw the tip before tuning the cantilever")
        progress("sweeping the drive frequency")
        time.sleep(2.0 / self.speed)
        f0, q = 298.4, 420.0
        f = np.linspace(f0 * 0.985, f0 * 1.015, 400)
        r = f / f0
        amp = st["free_amplitude_nm"] / q / np.sqrt((1 - r**2) ** 2 + (r / q) ** 2)
        ph = np.degrees(np.arctan2(r / q, 1 - r**2))
        return {"arrays": {"tune_frequency_kHz": f.astype(np.float32), "tune_amplitude": amp.astype(np.float32), "tune_phase": ph.astype(np.float32)},
                "meta": self._meta(st, {"resonance_kHz": f0, "Q": q}, {"tune_frequency_kHz": "kHz", "tune_amplitude": "nm", "tune_phase": "deg, phase lag"})}

    def _meta(self, st: dict, cal: dict, units: dict) -> dict:
        return {"simulated": True, "instrument": self.description.name, "mode": st["mode"], "state": st, "calibration": cal,
                "arrays": {k: {"units": u} for k, u in units.items()}}

    def stop(self) -> None:
        self.aborted.set()
        with self.lock:
            self.state.update(engaged=False, sample_bias_V=0.0, z_position_nm=0.0)
