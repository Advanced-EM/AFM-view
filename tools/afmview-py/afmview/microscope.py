"""The Microscope object and what it records. Every call goes to js/scripting.js through a transport, so a
script behaves the same headless, against an open exhibit, and inside the exhibit's Python IDE."""
from __future__ import annotations

import io
import json
import sys
import zipfile
from dataclasses import dataclass, field

import numpy as np


def in_browser() -> bool:
    """True inside the exhibit's Python IDE (Pyodide)."""
    return sys.platform == "emscripten"


class Acquisition(dict):
    """One recorded frame: a dict of NumPy arrays by name, with metadata.

    Every channel of the mode is there twice, as scanned left to right and back: "height_sensor_trace",
    "height_sensor_retrace", "phase_trace", "modulus_trace", ... (set-up mode records the cantilever tune and the
    thermal spectrum instead; force volume and C-AFM add the curve at the cursor).

    acq["phase_trace"]             any array by name; list(acq) names them
    acq.height                     the height (nm) as recorded: not flattened
    acq.image                      the channel the mode is about (modulus in PeakForce, potential in KPFM, ...)
    acq.channel("phase", "retrace")
    acq.units                      the unit of each array
    acq.pixel_nm, acq.calibration  pixel size, scan size, lines, scan rate
    acq.meta                       probe (nominal and assumed), feedback, state
    acq.save("x.npz")              the same .npz the exhibit's Export button writes
    """

    def __init__(self, npz: bytes, meta: dict | None = None, main: str | None = None):
        super().__init__()
        self.npz = bytes(npz)
        with zipfile.ZipFile(io.BytesIO(self.npz)) as z:
            for name in z.namelist():
                if name.endswith(".npy"):
                    self[name[:-4]] = np.load(io.BytesIO(z.read(name)))
                elif name == "metadata.json":
                    meta = json.loads(z.read(name))
        self.meta: dict = meta or {}
        self.main = main if main in self else next((k for k in self if k.endswith("_trace")), next(iter(self), None))

    @property
    def arrays(self) -> dict:
        return self

    @property
    def image(self) -> np.ndarray:
        return self[self.main]

    @property
    def height(self) -> np.ndarray:
        return self["height_sensor_trace"]

    def channel(self, name: str, direction: str = "trace") -> np.ndarray:
        """A channel by its name ("height", "phase", "modulus", "potential", ...) and scan direction."""
        for key in (f"{name}_{direction}", f"{name}_sensor_{direction}"):
            if key in self:
                return self[key]
        hits = [k for k in self if k.endswith(f"_{direction}") and name in k]  # "error" → amplitude_error_trace
        if len(hits) == 1:
            return self[hits[0]]
        raise KeyError(f"no {direction} channel {name!r}; recorded: {', '.join(self)}")

    @property
    def units(self) -> dict:
        return {k: v.get("units") for k, v in self.meta.get("arrays", {}).items()}

    @property
    def calibration(self) -> dict:
        return self.meta.get("calibration") or {}

    @property
    def pixel_nm(self) -> float | None:
        return self.calibration.get("pixel_nm")

    def save(self, path: str) -> str:
        with open(path, "wb") as f:
            f.write(self.npz)
        return path

    def __repr__(self) -> str:
        shapes = ", ".join(f"{k} {tuple(v.shape)}" for k, v in self.items())
        return f"<Acquisition {self.meta.get('mode', '?')}: {shapes}>"


@dataclass
class ForceCurve:
    """A force–distance curve as the instrument reports it. z is the piezo travel past contact (nm, + pushes in);
    the forces (nN) use the spring constant and the deflection sensitivity in use, so they are only as right as
    the calibration."""

    z: np.ndarray
    approach: np.ndarray
    retract: np.ndarray
    at: tuple = (0.5, 0.5)
    trigger_nN: float = 0.0

    def contact_slope(self, fraction: float = 0.4) -> float:
        """Slope (nN/nm) of the steep end of the retract curve, above `fraction` of its highest force."""
        m = self.retract > fraction * self.retract.max()
        if m.sum() < 3:
            raise ValueError("the curve has too little contact: raise the trigger force or the number of points")
        z = self.z[m] - self.z[m].mean()
        return float((z * self.retract[m]).sum() / (z * z).sum())


@dataclass
class Spectrum:
    """Arrays against frequency (kHz): the thermal noise spectrum (psd, V²/kHz) or the cantilever tune
    (amplitude in nm, phase in degrees)."""

    frequency: np.ndarray
    psd: np.ndarray | None = None
    amplitude: np.ndarray | None = None
    phase: np.ndarray | None = None
    info: dict = field(default_factory=dict)


def _setting(name: str, doc: str):
    return property(lambda self: self.get(name), lambda self, v: self.set(**{name: v}), doc=doc)


class Microscope:
    """One simulated AFM. Get one with afmview.connect()."""

    def __init__(self, transport):
        self._t = transport

    # -- the instrument: what is mounted, the scan, the feedback loop (read them, or assign to them)
    mode = _setting("mode", "setup, contact, tapping, pft, lfm, harmonix, fv, tr, cafm, scm, ssrm, pfm, mfm, efm, kpfm or litho")
    specimen = _setting("specimen", "grating, blend, hopg, nano, disk, kpfm, device, ferro or oxide")
    probe = _setting("probe", "contact, scanasyst, tap150, tap300, hmx, ptir, mag or diamond (mounting one resets the calibration)")
    scan_size = _setting("scan_size_um", "scan size (µm)")
    scan_rate = _setting("scan_rate_Hz", "lines per second")
    lines = _setting("lines", "128, 256 or 512 lines, and samples per line")
    integral_gain = _setting("integral_gain", "integral gain of the feedback loop")
    proportional_gain = _setting("proportional_gain", "proportional gain of the feedback loop")
    amplitude_setpoint = _setting("amplitude_setpoint", "amplitude setpoint as a fraction of the free amplitude (tapping, lift modes)")
    force_setpoint = _setting("setpoint_nN", "force setpoint in nN (contact modes, PeakForce)")
    drive_amplitude = _setting("drive_amplitude_nm", "free amplitude of the driven lever (nm)")
    drive_frequency = _setting("drive_kHz", "drive frequency (kHz); None returns to the automatic tune")
    lift_height = _setting("lift_nm", "lift height of the second pass (nm): MFM, EFM, KPFM")
    bias = _setting("bias_V", "sample bias (V)")
    channel = _setting("channel", "the channel on screen")
    # -- the calibration the instrument uses: what you believe about this probe, not what is true of it
    spring_constant = _setting("spring_constant_N_m", "spring constant in use (N/m); assign your thermal tune, or None for the value on the box")
    deflection_sensitivity = _setting("deflection_sensitivity_nm_V", "deflection sensitivity in use (nm/V); assign your force-curve slope, or None for nominal")
    tip_radius = _setting("tip_radius_nm", "tip radius the modulus fit assumes (nm); None for nominal")

    @property
    def setpoint(self) -> float:
        """The setpoint of the feedback in use: the amplitude ratio in tapping and the lift modes, the force (nN)
        in contact modes and PeakForce."""
        return self.get(self._setpoint_key())

    @setpoint.setter
    def setpoint(self, v: float) -> None:
        self.set(**{self._setpoint_key(): v})

    def _setpoint_key(self) -> str:
        return "amplitude_setpoint" if self.state()["feedback"]["kind"] in ("tap", "tr") else "setpoint_nN"

    # -- reading and changing the instrument
    def info(self) -> dict:
        """What this backend offers: modes, specimens, probes, channels, settings, analyses, challenges, presets."""
        return self._t.call("info")

    def state(self) -> dict:
        """What an operator sees: mode, specimen, probe (nominal and assumed calibration), feedback, scan, optics,
        the channels of the mode, the feedback loop's flags and the warning the instrument shows, if any."""
        return self._t.call("state")

    def get(self, *names: str):
        """Settings by the names set() takes: get("lines") → 256; get("lines", "bias_V") or get() → a dict."""
        r = self._t.call("get", {"keys": list(names)} if names else {})
        return r[names[0]] if len(names) == 1 else r

    def set(self, **settings) -> list:
        """Change settings, e.g. set(mode="pft", specimen="blend", scan_size_um=5, lines=256, integral_gain=3).
        See info()["settings"] for the full list. Returns what was done."""
        return self._t.call("set", settings)

    def command(self, text: str) -> dict:
        """Run a plain-language command with the exhibit's grammar: "scan size 5 microns", "show phase"."""
        return self._t.call("command", {"text": text})

    def new_probe(self, kind: str | None = None) -> list:
        """Mount another probe out of the box (of the same type, or `kind`): its true spring constant, sensitivity
        and tip radius differ from the last one's, and the calibration starts over."""
        return self.set(new_probe=True, **({"probe": kind} if kind else {}))

    def autotune(self) -> dict:
        """The instrument's cantilever tune: sets the drive frequency just below resonance."""
        return self._t.call("action", {"name": "autotune"})

    def autoalign(self) -> dict:
        """The instrument's laser and photodetector alignment."""
        return self._t.call("action", {"name": "autoalign"})

    def engage(self) -> dict:
        return self._t.call("action", {"name": "engage"})

    def withdraw(self) -> dict:
        return self._t.call("action", {"name": "withdraw"})

    def profile(self, **fields) -> dict:
        """The digital twin's instrument profile. profile() reads it; profile(preset="tube") picks a preset;
        profile(xCal=1.03, zCal=0.97) sets scanner calibrations. Fields: xyRange, zRange, zNoise, drift, hyst,
        bow, xCal, yCal, zCal, ortho."""
        return self._t.call("profile", fields)

    # -- recording and measuring
    def acquire(self, frames: int | None = None, fresh: bool = False) -> Acquisition:
        """Scan a complete frame with the settings as they are and record it: a dict of NumPy arrays (every channel
        of the mode, trace and retrace) with metadata. A frame already scanned with these settings is returned as
        it is, unless fresh=True."""
        args: dict = {"fresh": True} if fresh else {}
        if frames is not None:
            args["frames"] = int(frames)
        r = self._t.call("acquire", args)
        return Acquisition(r["npz"], r.get("meta"), r.get("main"))

    def settle(self, frames: int | None = None, fresh: bool = False) -> dict:
        """Scan until a complete frame shows the current settings; returns the loop's flags and the warning."""
        args: dict = {"fresh": True} if fresh else {}
        if frames is not None:
            args["frames"] = int(frames)
        return self._t.call("settle", args)

    def step(self, n: int = 1) -> dict:
        """Advance the live scan n display steps of 50 ms (a few lines each)."""
        return self._t.call("step", {"n": int(n)})

    def analyze(self, name: str | None = None, apply: bool = False) -> dict:
        """Measure the recorded data and compare it with the simulator's truth: measure_roughness,
        calibrate_scanner, measure_particles, calibrate_probe (thermal tune, set-up mode), calibrate_sensitivity
        (force volume mode), measure_modulus, measure_friction, measure_period, measure_potential, measure_oxide.
        None picks by mode. The result has "rows" (label, value, unit, truth) and "values"; apply=True puts a
        calibration it found (spring constant, deflection sensitivity) to use."""
        args: dict = {"apply": True} if apply else {}
        if name is not None:
            args["name"] = name
        return self._t.call("analyze", args)

    def force_curve(self, u: float | None = None, v: float | None = None, points: int | None = None, ramp_nm: float | None = None, trigger_nN: float | None = None) -> ForceCurve:
        """A force–distance curve at the image point (u, v), fractions 0–1 (default: the cursor)."""
        args = {k: x for k, x in dict(u=u, v=v, points=points, ramp_nm=ramp_nm, trigger_nN=trigger_nN).items() if x is not None}
        r = self._t.call("force_curve", args)
        return ForceCurve(np.asarray(r["z_nm"]), np.asarray(r["approach_nN"]), np.asarray(r["retract_nN"]), tuple(r["at"]), r["trigger_nN"])

    def thermal_tune(self, points: int | None = None, averages: int | None = None) -> Spectrum:
        """The thermal noise spectrum of the free lever: .frequency (kHz) and .psd (V²/kHz, detector volts).
        With the deflection sensitivity s (nm/V), the area under the peak × s² is ⟨z²⟩, and k = k_BT / ⟨z²⟩
        (.info["kT_aJ"], in nN·nm)."""
        args = {k: x for k, x in dict(points=points, averages=averages).items() if x is not None}
        r = self._t.call("thermal", args)
        return Spectrum(np.asarray(r["frequency_kHz"]), psd=np.asarray(r["psd_V2_per_kHz"]), info={"units": r["units"], "kT_aJ": r["kT_aJ"]})

    def tune(self, points: int | None = None) -> Spectrum:
        """The cantilever tune: .amplitude (nm) and .phase (°) against .frequency (kHz); .info has the drive."""
        r = self._t.call("tune", {} if points is None else {"points": int(points)})
        return Spectrum(np.asarray(r["frequency_kHz"]), amplitude=np.asarray(r["amplitude_nm"]), phase=np.asarray(r["phase_deg"]), info={k: r[k] for k in ("drive_kHz", "auto_drive_kHz") if k in r})

    def iv(self, u: float | None = None, v: float | None = None, points: int | None = None) -> dict:
        """Current (pA) against sample bias (V) at an image point (C-AFM, TUNA): {"bias_V", "current_pA"} arrays."""
        r = self._t.call("iv", {k: x for k, x in dict(u=u, v=v, points=points).items() if x is not None})
        return {**r, "bias_V": np.asarray(r["bias_V"]), "current_pA": np.asarray(r["current_pA"])}

    def pfm_loop(self, u: float | None = None, v: float | None = None, points: int | None = None) -> dict:
        """The piezoresponse switching loop at an image point: {"bias_V", "amplitude_pm", "phase_deg"} arrays."""
        r = self._t.call("pfm_loop", {k: x for k, x in dict(u=u, v=v, points=points).items() if x is not None})
        return {**r, **{k: np.asarray(r[k]) for k in ("bias_V", "amplitude_pm", "phase_deg")}}

    # -- lithography and manipulation
    def write(self, path, kind: str | None = None, force_uN: float | None = None, bias_V: float | None = None) -> dict:
        """Write along a path of (x, y) points in µm on the specimen (the coordinates of stage_um) with the tip:
        kind "scratch" (plough with force_uN), "oxidize" (local anodic oxidation with bias_V), "pole" (ferroelectric
        domains with bias_V) or "push" (nanoparticles). Raises with the reason when nothing is written."""
        args: dict = {"points": [[float(p[0]), float(p[1])] for p in path]}
        args.update({k: x for k, x in dict(kind=kind, force_uN=force_uN, bias_V=bias_V).items() if x is not None})
        return self._t.call("write", args)

    def erase(self) -> dict:
        """Remove everything written on the specimens."""
        return self._t.call("action", {"name": "erase"})

    def truth(self) -> dict:
        """What the simulator knows to be true: this probe's spring constant, sensitivity and tip radius, the
        specimen, the scanner. Refused while a training task or a challenge is running."""
        return self._t.call("truth")

    # -- challenges: a training task's hidden misalignment, for testing automation
    def challenge(self, id: str, seed: int | None = None) -> dict:
        """Start a training task as a challenge (info()["challenges"] lists them). score() says how well your
        script did."""
        return self._t.call("challenge", {"id": id} if seed is None else {"id": id, "seed": int(seed)})

    def score(self) -> dict:
        """The challenge's score from the true instrument (the same metrics the training task reports)."""
        return self._t.call("score")

    def reveal(self) -> dict:
        """What the running challenge hid."""
        return self._t.call("reveal")

    def end_challenge(self) -> dict:
        return self._t.call("end_challenge")

    def close(self) -> None:
        self._t.close()

    def __enter__(self):
        return self

    def __exit__(self, *exc):
        self.close()

    def __repr__(self) -> str:
        return f"<AFM {self._t.name}>"


def connect(backend: str = "auto", **options) -> Microscope:
    """Open a microscope.

    backend="headless"  the simulator in a Node.js process (default on a desktop); options: node, root
    backend="live"      an exhibit in a browser; options: port=8794, timeout=120 (seconds to wait for
                        "Connect agent" in the exhibit)
    backend="browser"   inside the exhibit's Python IDE (default there)
    """
    from . import transports

    if backend == "auto":
        backend = "browser" if in_browser() else "headless"
    if backend == "browser":
        return Microscope(transports.Browser())
    if backend == "headless":
        return Microscope(transports.Headless(**options))
    if backend == "live":
        return Microscope(transports.Live(**options))
    raise ValueError('backend must be "auto", "headless", "live" or "browser"')


def _as_array(x):
    return x.image if isinstance(x, Acquisition) else np.asarray(x)


def show(x, title: str | None = None):
    """Display an image (2D) or a curve, spectrum or profile (1D). Accepts an Acquisition (its main channel) or
    an array. In the IDE it draws in the output panel; on a desktop it uses matplotlib."""
    a = _as_array(x)
    if a.ndim > 2:
        raise ValueError(f"show() takes a 1D or 2D array; this one is {a.shape}")
    if in_browser():
        from js import afmviewIDE  # provided by the exhibit's IDE
        from pyodide.ffi import to_js

        a = np.nan_to_num(a.astype(np.float64))
        if a.ndim == 2:
            lo, hi = np.percentile(a, [0.5, 99.5])
            g = np.clip((a - lo) / ((hi - lo) or 1) * 255, 0, 255).astype(np.uint8)
            afmviewIDE.showImage(to_js(g.tobytes()), g.shape[1], g.shape[0], title or "")
        else:
            afmviewIDE.showPlot(to_js(a.astype(np.float32).tobytes()), len(a), title or "")
        return None
    try:
        import matplotlib.pyplot as plt
    except ImportError as e:
        raise ImportError("show() needs matplotlib on a desktop: pip install matplotlib") from e
    plt.figure()
    if a.ndim == 2:
        plt.imshow(a, cmap="afmhot")
        plt.axis("off")
    else:
        plt.plot(a)
    if title:
        plt.title(title)
    plt.show()
