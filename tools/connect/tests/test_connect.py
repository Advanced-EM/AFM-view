"""afmview-connect/1 against the test AFM and the Bruker path without hardware: describe, pairing, limits, the
tip-safety rule, the safe order, acquiring, stop, origins, unit conversions."""
import json
import threading
import urllib.error
import urllib.request

import numpy as np
import pytest

from afmview_connect import Client, ConnectError, Control, serve
from afmview_connect.adapters import bruker
from afmview_connect.adapters.mock import MockAFM
from afmview_connect.adapters.vendor import VendorAFM


def start(adapter, tmp_path):
    log = tmp_path / "audit.jsonl"
    srv, svc = serve(adapter, 0, token="secret", log_path=str(log))
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    return srv, f"http://127.0.0.1:{srv.server_address[1]}", log


@pytest.fixture()
def conn(tmp_path):
    srv, url, log = start(MockAFM(speed=2000), tmp_path)
    yield url, log
    srv.shutdown()


def test_describe(conn):
    d = Client(conn[0]).describe()
    assert d["format"] == "afmview-connect/1" and d["kind"] == "instrument" and d["armed"]
    assert d["controls"]["integral_gain"]["writable"] and not d["controls"]["spring_constant_N_m"]["writable"]
    assert d["controls"]["stage_x_um"]["withdrawn_only"] and d["controls"]["stage_x_um"]["max_step"] == 2000
    assert set(d["what"]) == {"frame", "force_curve", "tune"}


def test_driving_needs_the_token(conn):
    with pytest.raises(ConnectError, match="401"):
        Client(conn[0]).set(integral_gain=3)
    with pytest.raises(ConnectError, match="401"):
        Client(conn[0], token="wrong").set(integral_gain=3)
    assert Client(conn[0], token="secret").set(integral_gain=3)["integral_gain"] == 3


def test_limits_are_refused_not_clamped(conn):
    c = Client(conn[0], token="secret")
    with pytest.raises(ConnectError, match="outside"):
        c.set(scan_size_um=200)
    with pytest.raises(ConnectError, match="read-only"):
        c.set(spring_constant_N_m=2)
    with pytest.raises(ConnectError, match="at most"):
        c.set(force_setpoint_nN=400)  # one jump larger than the allowed step
    with pytest.raises(ConnectError, match="one of"):
        c.set(mode="mfm")
    with pytest.raises(ConnectError, match="not a control"):
        c.set(laser_power_mW=5)
    with pytest.raises(ConnectError, match="true or false"):
        c.set(engaged=1)
    assert c.state()["scan_size_um"] == 30  # nothing changed


def test_the_stage_and_the_mode_only_change_while_withdrawn(conn):
    c = Client(conn[0], token="secret")
    assert c.set(stage_x_um=500)["stage_x_um"] == 500  # withdrawn: allowed
    c.set(engaged=True)
    with pytest.raises(ConnectError, match="withdrawn"):
        c.set(stage_x_um=900)
    with pytest.raises(ConnectError, match="withdrawn"):
        c.set(mode="contact")
    with pytest.raises(ConnectError, match="withdrawn"):
        c.set(stage_x_um=900, engaged=True)
    st = c.state()
    assert st["stage_x_um"] == 500 and st["mode"] == "tapping" and st["engaged"]
    st = c.set(engaged=False, stage_x_um=900, mode="contact")  # withdrawing in the same request is allowed
    assert st["stage_x_um"] == 900 and st["mode"] == "contact" and not st["engaged"]


def test_frame_and_stop(conn):
    url, log = conn
    c = Client(url, token="secret")
    with pytest.raises(ConnectError, match="withdrawn"):
        c.frame(lines=64)
    c.set(scan_size_um=20, engaged=True)
    out = c.frame(lines=64)
    h = out["height_sensor_trace"]
    assert h.shape == (64, 64) and out["amplitude_error_retrace"].shape == (64, 64)
    assert out["meta"]["format"] == "afm-view-data/1" and out["meta"]["calibration"]["fov_um"] == 20
    assert 150 < np.percentile(h, 99) - np.percentile(h, 1) < 400  # the 180 nm pits, on a tilted sample
    with pytest.raises(ConnectError, match="401"):
        Client(url).frame(lines=64)
    with pytest.raises(ConnectError, match="not available"):
        c.run({"kind": "acquire", "mode": "mfm"})
    with pytest.raises(ConnectError, match="lines"):
        c.frame(lines=5)
    c.set(sample_bias_V=2)
    st = Client(url).stop()["state"]  # stop needs no token
    assert st["engaged"] is False and st["sample_bias_V"] == 0
    events = [json.loads(l)["event"] for l in log.read_text().splitlines()]
    assert "set" in events and "refused" in events and "stop" in events and "job" in events


def test_the_loop_lags_at_low_gain(conn):
    c = Client(conn[0], token="secret")
    c.set(engaged=True)
    gap = {}
    for g in (0.1, 3.0):
        c.set(integral_gain=g)
        out = c.frame(lines=128)
        gap[g] = float(np.abs(out["height_sensor_trace"] - out["height_sensor_retrace"]).mean())
    assert gap[0.1] > 5 * gap[3.0]


def test_force_curve_and_tune(conn):
    c = Client(conn[0], token="secret")
    t = c.tune()
    assert abs(float(t["tune_frequency_kHz"][np.argmax(t["tune_amplitude"])]) - 298.4) < 0.1
    c.set(engaged=True)
    with pytest.raises(ConnectError, match="withdraw"):
        c.tune()
    f = c.force_curve()
    assert f["curve_retract_nN"].min() < 0 <= f["curve_approach_nN"].min()  # adhesion on the way out only


def test_foreign_origins_are_refused(conn):
    r = urllib.request.Request(conn[0] + "/describe", headers={"Origin": "https://evil.example"})
    with pytest.raises(urllib.error.HTTPError) as e:
        urllib.request.urlopen(r)
    assert e.value.code == 403
    r = urllib.request.Request(conn[0] + "/describe", headers={"Origin": "http://localhost:8771"})
    with urllib.request.urlopen(r) as f:
        assert f.headers["Access-Control-Allow-Origin"] == "http://localhost:8771"


# ------------------------------------------------------------------ the Bruker path, without hardware
def test_bruker_is_read_only_by_default(tmp_path):
    fake = bruker.FakeNanoScope(speed=2000)
    srv, url, _ = start(bruker.adapter(fake), tmp_path)
    try:
        c = Client(url, token="secret")
        d = c.describe()
        assert d["vendor"] == "Bruker" and d["notes"] == "read-only" and d["acquisitions"] == []
        assert not any(k["writable"] for k in d["controls"].values())
        st = c.state()
        assert st["mode"] == "tapping" and st["scan_size_um"] == 30 and st["engaged"] is False
        assert st["amplitude_setpoint_nm"] == pytest.approx(569.1 * 61.5 / 1000)  # mV × nm/V
        for change in ({"scan_size_um": 10}, {"engaged": True}, {"stage_x_um": 100}):
            with pytest.raises(ConnectError, match="read-only"):
                c.set(**change)
        with pytest.raises(ConnectError, match="does not"):
            c.frame()
        assert fake.calls == []  # nothing was asked of the instrument
    finally:
        srv.shutdown()


def test_bruker_scan_level_converts_units(tmp_path):
    fake = bruker.FakeNanoScope(speed=2000)
    srv, url, _ = start(bruker.adapter(fake, "scan"), tmp_path)
    try:
        c = Client(url, token="secret")
        c.set(amplitude_setpoint_nm=30, scan_size_um=20, samples_per_line=64)
        assert fake.p["Amplitude Setpoint"] == pytest.approx(30 * 1000 / 61.5) and fake.p["Scan Size"] == 20 and fake.p["Samples/Line"] == 64
        with pytest.raises(ConnectError, match="read-only"):
            c.set(engaged=True)  # not at this level
        fake.on = True  # the operator engages at the instrument
        out = c.frame()
        assert out["height_sensor_trace"].shape == (64, 64) and out["meta"]["simulated"] is False and out["meta"]["vendor"] == "Bruker"
        assert out["meta"]["arrays"]["height_sensor_trace"]["units"] == "nm"
        fake.exp = "Contact Mode in Air"
        assert c.state()["force_setpoint_nN"] == pytest.approx(0.1 * 61.5 * 38.4)  # V × nm/V × N/m
        c.set(force_setpoint_nN=200)
        assert fake.p["Deflection Setpoint"] == pytest.approx(200 / (61.5 * 38.4))
        with pytest.raises(ConnectError, match="409"):
            c.set(lift_height_nm=50)  # NanoScope has no lift height in this mode
    finally:
        srv.shutdown()


def test_bruker_full_level_keeps_the_safe_order(tmp_path):
    fake = bruker.FakeNanoScope(speed=2000)
    srv, url, _ = start(bruker.adapter(fake, "full"), tmp_path)
    try:
        c = Client(url, token="secret")
        c.set(engaged=True)
        with pytest.raises(ConnectError, match="withdrawn"):
            c.set(stage_x_um=1000)
        fake.calls.clear()
        c.set(engaged=False, stage_x_um=1000, mode="contact", scan_size_um=5)
        kinds = [x[0] for x in fake.calls]
        assert kinds == ["withdraw", "experiment", "stage", "set"]  # withdraw first, then the mode and the stage
        fake.calls.clear()
        c.set(scan_rate_Hz=2, engaged=True)
        assert [x[0] for x in fake.calls] == ["set", "engage"]  # engage last
        c.set(sample_bias_V=2)
        assert Client(url).stop()["state"]["engaged"] is False and fake.p["Sample Bias"] == 0
    finally:
        srv.shutdown()


def test_stop_never_raises():
    class Broken(bruker.FakeNanoScope):
        def withdraw(self):
            raise OSError("no answer")

        def abort(self):
            raise OSError("no answer")

    VendorAFM(bruker.BrukerNanoScope(Broken())).stop()


class MockAsApi(bruker.VendorAPI):
    def read(self):
        return {"mode": "tapping", "engaged": False, "scan_size_um": 30.0}


def test_drive_must_name_reported_controls():
    with pytest.raises(ValueError, match="does not report"):
        VendorAFM(MockAsApi(), drive={"lift_height_nm": Control("lift_height_nm", True, 5, 300)})
