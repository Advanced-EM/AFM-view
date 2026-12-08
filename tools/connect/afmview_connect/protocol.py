"""afmview-connect/1: one protocol between the AFM-view digital twin and real instruments or other simulators.

Copyright (c) 2026 Roberto dos Reis. All rights reserved.

A *connector* is a small local HTTP service in front of something that can take the microscope's state:
- an **instrument** (a real AFM, through its vendor's API) is read and, if its owner allows it, driven: it reports
  its actual state, receives settings, engages, scans, and withdraws on request;
- a **simulator** (another AFM model) runs the current acquisition and returns data.

The state is instrument-neutral and in explicit units (see CONTROLS). A connector declares which controls it reads
and which it writes, with its own limits; AFM-view never sends a value outside them and the connector enforces them
again. Data come back in AFM-view's .npz layout (afm-view-data/1).
"""
from __future__ import annotations

import math
from dataclasses import dataclass, field

FORMAT = "afmview-connect/1"
# the twin's own mode keys (js/modes.js), without set-up and lithography
MODES = ("contact", "tapping", "pft", "lfm", "harmonix", "fv", "tr", "cafm", "scm", "ssrm", "pfm", "mfm", "efm", "kpfm")
JOB_KINDS = ("simulate", "acquire")
# what an acquire job records: a frame (every channel, trace and retrace), one force curve, or a cantilever tune
WHAT = ("frame", "force_curve", "tune")

# The shared vocabulary: key -> (unit, kind, description). A connector exposes a subset, each with its limits.
CONTROLS: dict[str, tuple[str, str, str]] = {
    "mode": ("", "choice", "operating mode: " + ", ".join(MODES)),
    "engaged": ("", "bool", "tip engaged on the surface (false = withdrawn)"),
    "scan_size_um": ("µm", "number", "scan size (the side of the square frame)"),
    "scan_rate_Hz": ("Hz", "number", "line rate (trace and retrace are one line)"),
    "samples_per_line": ("", "number", "points per line, and lines per frame"),
    "scan_angle_deg": ("deg", "number", "direction of the fast axis"),
    "offset_x_um": ("µm", "number", "scan centre, x (scanner offset)"),
    "offset_y_um": ("µm", "number", "scan centre, y (scanner offset)"),
    "stage_x_um": ("µm", "number", "motorised stage x"),
    "stage_y_um": ("µm", "number", "motorised stage y"),
    "integral_gain": ("", "number", "feedback integral gain (the instrument's own scale)"),
    "proportional_gain": ("", "number", "feedback proportional gain (the instrument's own scale)"),
    "force_setpoint_nN": ("nN", "number", "force setpoint: deflection in contact, peak force in peak-force tapping"),
    "amplitude_setpoint_nm": ("nm", "number", "amplitude setpoint in tapping"),
    "free_amplitude_nm": ("nm", "number", "free-air amplitude the drive is set for"),
    "drive_frequency_kHz": ("kHz", "number", "cantilever drive frequency"),
    "lift_height_nm": ("nm", "number", "lift height of the second pass (MFM, EFM, surface potential)"),
    "sample_bias_V": ("V", "number", "DC sample bias"),
    "ac_bias_V": ("V", "number", "AC bias amplitude (SCM, PFM, surface potential)"),
    # read-backs: what the instrument measures or has calibrated
    "z_position_nm": ("nm", "number", "Z piezo position"),
    "laser_sum_V": ("V", "number", "photodetector sum signal"),
    "vertical_deflection_V": ("V", "number", "vertical deflection"),
    "lateral_deflection_V": ("V", "number", "lateral deflection"),
    "spring_constant_N_m": ("N/m", "number", "calibrated spring constant of the mounted probe"),
    "deflection_sensitivity_nm_V": ("nm/V", "number", "calibrated deflection sensitivity"),
}


class ProtocolError(ValueError):
    pass


@dataclass
class Control:
    """One control as a connector exposes it."""

    key: str
    writable: bool = False
    min: float | None = None
    max: float | None = None
    choices: tuple | None = None
    max_step: float | None = None  # largest change in one write (a stage jump, a force step), None = any
    withdrawn_only: bool = False  # may only be written while the tip is off the surface (stage moves, a mode change)

    def describe(self) -> dict:
        unit, kind, text = CONTROLS[self.key]
        d = {"unit": unit, "kind": kind, "text": text, "writable": self.writable}
        for k in ("min", "max", "max_step"):
            if getattr(self, k) is not None:
                d[k] = getattr(self, k)
        if self.choices is not None:
            d["choices"] = list(self.choices)
        if self.withdrawn_only:
            d["withdrawn_only"] = True
        return d

    def check(self, value, current=None):
        """The value this control will take, or ProtocolError. Numbers are refused (not clamped) outside the
        limits: on an instrument, a silently changed request is worse than a refused one."""
        unit, kind, _ = CONTROLS[self.key]
        if not self.writable:
            raise ProtocolError(f"{self.key} is read-only here")
        if kind == "bool":
            if not isinstance(value, bool):
                raise ProtocolError(f"{self.key} must be true or false")
            return value
        if kind == "choice":
            v = str(value)
            if self.choices is not None and v not in self.choices:
                raise ProtocolError(f"{self.key} must be one of {', '.join(map(str, self.choices))}")
            return v
        if not isinstance(value, (int, float)) or isinstance(value, bool) or not math.isfinite(value):
            raise ProtocolError(f"{self.key} must be a number")
        v = float(value)
        if self.min is not None and v < self.min or self.max is not None and v > self.max:
            lo = "−∞" if self.min is None else f"{self.min:g}"
            hi = "∞" if self.max is None else f"{self.max:g}"
            raise ProtocolError(f"{self.key} = {v:g} {unit} is outside [{lo}, {hi}] {unit}")
        if self.max_step is not None and isinstance(current, (int, float)) and abs(v - float(current)) > self.max_step:
            raise ProtocolError(f"{self.key} would change by {abs(v - float(current)):g} {unit}; this connector allows "
                                f"at most {self.max_step:g} {unit} per step")
        return v


@dataclass
class Description:
    """What GET /describe returns."""

    name: str
    kind: str  # "instrument" or "simulator"
    version: str = ""
    vendor: str = ""
    model: str = ""
    modes: tuple = ()
    controls: dict[str, Control] = field(default_factory=dict)
    acquisitions: tuple = ()  # what POST /jobs can do: JOB_KINDS
    what: tuple = ("frame",)  # what an acquire job can record: WHAT
    notes: str = ""
    links: dict = field(default_factory=dict)

    def to_json(self, armed: bool) -> dict:
        return {
            "format": FORMAT, "name": self.name, "kind": self.kind, "version": self.version, "vendor": self.vendor,
            "model": self.model, "modes": list(self.modes), "controls": {k: c.describe() for k, c in self.controls.items()},
            "acquisitions": list(self.acquisitions), "what": list(self.what), "armed": armed, "notes": self.notes, "links": self.links,
        }


def check_changes(desc: Description, changes, current: dict) -> dict:
    """Validate a POST /state request against the connector's controls and the tip-safety rule; returns the checked
    values. Controls marked withdrawn_only are refused while the tip is on the surface, unless the same request
    withdraws it (the adapter then withdraws first)."""
    if not isinstance(changes, dict) or not changes:
        raise ProtocolError("set must be a non-empty object of control: value")
    checked = {}
    for k, v in changes.items():
        c = desc.controls.get(k)
        if c is None:
            raise ProtocolError(f"{k} is not a control of this connector")
        checked[k] = c.check(v, current.get(k))
    on_surface = bool(current.get("engaged")) and checked.get("engaged") is not False
    for k in checked:
        if desc.controls[k].withdrawn_only and on_surface and checked[k] != current.get(k):
            raise ProtocolError(f"{k} can only change while the tip is withdrawn: withdraw first (engaged: false)")
    return checked


def validate_job(job: dict, desc: Description) -> dict:
    if not isinstance(job, dict) or job.get("format") != FORMAT:
        raise ProtocolError(f"not a {FORMAT} job")
    kind = job.get("kind")
    if kind not in desc.acquisitions:
        raise ProtocolError(f"this connector does not {kind!r} (it can: {', '.join(desc.acquisitions) or 'nothing'})")
    mode = job.get("mode")
    if mode not in desc.modes:
        raise ProtocolError(f"mode {mode!r} is not available here (modes: {', '.join(desc.modes)})")
    what = job.get("what", "frame")
    if what not in WHAT or what not in desc.what:
        raise ProtocolError(f"this connector records: {', '.join(desc.what)}")
    lines = job.get("lines")
    if lines is not None and (not isinstance(lines, int) or isinstance(lines, bool) or not 16 <= lines <= 4096):
        raise ProtocolError("lines must be a whole number from 16 to 4096")
    return {**job, "what": what}
