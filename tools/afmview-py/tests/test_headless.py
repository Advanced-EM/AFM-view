"""Headless backend tests: python3 -m pytest tools/afmview-py/tests (needs Node 20+)."""
import shutil

import numpy as np
import pytest

import afmview as av

pytestmark = pytest.mark.skipif(not shutil.which("node"), reason="needs Node.js")


@pytest.fixture(scope="module")
def afm():
    with av.connect("headless") as m:
        yield m


def test_info(afm):
    i = afm.info()
    assert "pft" in i["modes"] and "grating" in i["specimens"] and "tap300" in i["probes"]
    assert "calibrate_scanner" in i["analyses"] and "scan_size_um" in i["settings"]


def test_set_and_acquire(afm):
    afm.set(mode="tapping", specimen="grating", scan_size_um=30, lines=128, integral_gain=4)
    assert afm.mode == "tapping" and afm.scan_size == 30 and afm.get("lines", "integral_gain") == {"lines": 128, "integral_gain": 4}
    a = afm.acquire()
    assert a.height.shape == (128, 128) and np.isfinite(a.height).all()
    assert {"height_sensor_trace", "height_sensor_retrace", "amplitude_error_trace", "phase_trace"} <= set(a.arrays)
    assert abs(a.pixel_nm - 30000 / 128) < 1e-6 and a.units["height_sensor_trace"] == "nm"
    assert 150 < np.ptp(a.height) < 500          # the 180 nm pits, on the tilt of the raw (unflattened) data


def test_gain_changes_the_frame(afm):
    afm.set(mode="tapping", specimen="grating", scan_size_um=30, lines=128, scan_rate_Hz=1)
    rms = []
    for gain in (0.3, 4):
        afm.integral_gain = gain
        a = afm.acquire()
        rms.append(float(np.sqrt(np.mean((a["height_sensor_trace"] - a["height_sensor_retrace"]) ** 2))))
    assert rms[0] > 1.5 * rms[1]                  # too little gain: trace and retrace disagree
    afm.integral_gain = 14
    afm.acquire()
    assert "oscillat" in (afm.state()["warning"] or "")
    afm.integral_gain = 4


def test_calibrate_scanner(afm):
    afm.profile(zCal=0.95, xCal=1.03)
    afm.set(mode="tapping", specimen="grating", scan_size_um=40, lines=256, integral_gain=4)
    v = afm.analyze("calibrate_scanner")["values"]
    assert abs(v["zCal"] - 0.95) < 0.01 and abs(v["xCal"] - 1.03) < 0.01
    afm.profile(preset="icon")


def test_peakforce_channels(afm):
    afm.set(mode="pft", specimen="blend", scan_size_um=10, lines=128)
    a = afm.acquire()
    assert {"modulus_trace", "adhesion_trace", "deformation_trace"} <= set(a.arrays)
    logE = np.log10(a["modulus_trace"])
    assert logE.max() - logE.min() > 0.8          # two phases, more than a decade apart


def test_probe_calibration(afm):
    afm.set(mode="fv", specimen="grating", probe="tap150", trigger_nN=100)
    afm.new_probe()                               # a lever out of the box: the calibrations start over
    assert afm.get("spring_constant_N_m") == 5
    true = afm.truth()["probe"]
    c = afm.force_curve(0.5, 0.5, points=400)
    s = afm.spring_constant * afm.deflection_sensitivity / c.contact_slope()
    assert abs(s / true["deflection_sensitivity_nm_V"] - 1) < 0.06
    afm.deflection_sensitivity = s
    afm.set(mode="setup")
    r = afm.analyze("calibrate_probe", apply=True)
    assert abs(r["values"]["k_N_m"] / true["k_N_m"] - 1) < 0.15 and abs(afm.spring_constant / true["k_N_m"] - 1) < 0.15
    th = afm.thermal_tune(points=400)
    assert abs(th.frequency[np.argmax(th.psd)] / true["f0_kHz"] - 1) < 0.01
    afm.set(spring_constant_N_m=None, deflection_sensitivity_nm_V=None)
    assert afm.state()["probe"]["calibrated"]["spring_constant"] is False


def test_command(afm):
    afm.set(mode="tapping", specimen="grating")
    r = afm.command("scan size 20 microns")
    assert r["understood"] and afm.scan_size == 20
    assert not afm.command("make me a sandwich")["understood"]


def test_challenge(afm):
    t = afm.challenge("align", seed=1)
    assert "laser" in t["task"].lower() and t["target"]["sum_min"] == 0.9
    for call in (afm.autotune, afm.autoalign, afm.truth):
        with pytest.raises(av.AfmviewError):
            call()
    before = afm.score()
    hidden = afm.reveal()["hidden"]
    afm.set(laser_x=hidden["mis"]["laser"][0], laser_y=hidden["mis"]["laser"][1], detector_vertical=hidden["mis"]["pd"][0], detector_horizontal=hidden["mis"]["pd"][1])
    tn = afm.tune(points=2000)
    below = (tn.frequency < tn.frequency[np.argmax(tn.amplitude)]) & (tn.amplitude < 0.95 * tn.amplitude.max())
    afm.drive_frequency = float(tn.frequency[below][-1])      # just below the peak, 5 % under its top
    after = afm.score()
    assert not before["success"] and after["laser_ok"] and after["detector_ok"] and after["success"]
    assert afm.end_challenge()["ended"] == "align" and afm.state()["challenge"] is None


def test_errors(afm):
    with pytest.raises(av.AfmviewError):
        afm.set(bogus=1)
    with pytest.raises(av.AfmviewError):
        afm.set(mode="stm")
    with pytest.raises(av.AfmviewError):
        afm.analyze("no_such_analysis")
