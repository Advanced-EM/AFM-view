"""The adapter interface: what an instrument or a simulator implements to join afmview-connect/1.

Copyright (c) 2026 Roberto dos Reis. All rights reserved.

Write one subclass per instrument or program. The server (afmview_connect.server) handles HTTP, origins, pairing,
limits, the tip-safety rule, queueing and logging; the adapter only talks to the device.
"""
from __future__ import annotations

from typing import Callable

from ..protocol import Description


class Adapter:
    description: Description

    def read_state(self) -> dict:
        """The device's actual state, in protocol units (only the controls it exposes)."""
        return {}

    def apply(self, changes: dict) -> dict:
        """Apply already-validated changes, in a safe order (withdraw first, move the stage only while withdrawn,
        engage last); return the state actually reached."""
        raise NotImplementedError("this connector cannot be driven")

    def run(self, job: dict, progress: Callable) -> dict:
        """Acquire or simulate. job["what"] is frame, force_curve or tune. Call progress("text", fraction,
        preview=2D array) as lines arrive. Return {"arrays": {name: numpy array}, "meta": {...}}."""
        raise NotImplementedError

    def stop(self) -> None:
        """Make the device safe now: withdraw the tip, abort the scan, zero the bias. Must not raise."""
