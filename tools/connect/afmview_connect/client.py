"""A Python client for any afmview-connect/1 connector (scripts, notebooks, other programs).

Copyright (c) 2026 Roberto dos Reis. All rights reserved.

    c = Client("http://127.0.0.1:8802", token="…")
    c.describe(); c.state()
    c.set(scan_size_um=10, integral_gain=3)        # refused outside the connector's limits
    c.set(engaged=True)
    data = c.frame()                               # dict of numpy arrays + "meta"
    c.stop()                                       # withdraw; needs no token
"""
from __future__ import annotations

import io
import json
import time
import urllib.error
import urllib.request
import zipfile

import numpy as np

from .protocol import FORMAT


class ConnectError(RuntimeError):
    pass


class Client:
    def __init__(self, url: str, token: str | None = None, timeout: float = 60):
        self.url, self.token, self.timeout = url.rstrip("/"), token, timeout

    def _req(self, method, path, body=None, raw=False):
        data = None if body is None else json.dumps(body).encode()
        r = urllib.request.Request(self.url + path, data=data, method=method, headers={"Content-Type": "application/json"})
        try:
            with urllib.request.urlopen(r, timeout=self.timeout) as f:
                b = f.read()
        except urllib.error.HTTPError as e:
            try:
                msg = json.loads(e.read()).get("error")
            except Exception:
                msg = str(e)
            raise ConnectError(f"{e.code}: {msg}") from None
        return b if raw else json.loads(b)

    def describe(self) -> dict:
        return self._req("GET", "/describe")

    def state(self) -> dict:
        return self._req("GET", "/state")["state"]

    def set(self, **changes) -> dict:
        return self._req("POST", "/state", {"token": self.token, "set": changes})["state"]

    def stop(self) -> dict:
        return self._req("POST", "/stop", {})

    def submit(self, job: dict) -> str:
        return self._req("POST", "/jobs", {"format": FORMAT, "token": self.token, **job})["id"]

    def run(self, job: dict, poll: float = 0.2, timeout: float = 3600, progress=None) -> dict:
        jid, t0 = self.submit(job), time.time()
        while True:
            s = self._req("GET", f"/jobs/{jid}")
            if progress:
                progress(s)
            if s["status"] == "done":
                z = zipfile.ZipFile(io.BytesIO(self._req("GET", f"/jobs/{jid}/result", raw=True)))
                out = {n[:-4]: np.load(io.BytesIO(z.read(n)), allow_pickle=False) for n in z.namelist() if n.endswith(".npy")}
                out["meta"] = json.loads(z.read("metadata.json"))
                return out
            if s["status"] == "error":
                raise ConnectError(s["error"])
            if time.time() - t0 > timeout:
                raise ConnectError("timed out")
            time.sleep(poll)

    def _acquire(self, what: str, mode: str | None, **kw) -> dict:
        return self.run({"kind": "acquire", "what": what, "mode": mode or self.state()["mode"], **kw})

    def frame(self, mode: str | None = None, lines: int | None = None, **kw) -> dict:
        """Scan one frame: every channel, trace and retrace."""
        return self._acquire("frame", mode, **({"lines": lines} if lines else {}), **kw)

    def force_curve(self, mode: str | None = None) -> dict:
        return self._acquire("force_curve", mode)

    def tune(self, mode: str | None = None) -> dict:
        return self._acquire("tune", mode)

    def events(self, jid: str):
        """The job's server-sent events as (kind, data) pairs, until it is done or fails."""
        with urllib.request.urlopen(f"{self.url}/jobs/{jid}/events", timeout=self.timeout * 20) as f:
            kind = "message"
            for raw in f:
                line = raw.decode().rstrip("\n")
                if line.startswith("event:"):
                    kind = line[6:].strip()
                elif line.startswith("data:"):
                    yield kind, json.loads(line[5:])
                    if kind in ("done", "error"):
                        return
