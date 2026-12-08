"""Your instrument's binding: the calls into NanoScope that the Bruker adapter needs.

Copy this file next to your scripts, fill in each method with the function your NanoScope scripting interface
provides (Bruker's Python NanoScope API, or the COM interface of an older version), and start the connector with

    afmview-connect serve --adapter bruker --binding nanoscope_binding:Binding                # read-only
    afmview-connect serve --adapter bruker --binding nanoscope_binding:Binding --level scan   # after checking it

Start read-only. Only get(), experiment(), engaged() and stage() are used at that level, so nothing can move while
you check that the names and units in afmview_connect/adapters/bruker.py (PARAMS, EXPERIMENTS) match your software.
"""
from afmview_connect.adapters.bruker import NanoScopeBinding


class Binding(NanoScopeBinding):
    software = "NanoScope"         # put the version here
    model = "Dimension Icon"

    def __init__(self):
        # connect to NanoScope here, e.g. self.ns = <your API's connect call>
        raise NotImplementedError("connect to NanoScope with your API")

    # ---- read-only level
    def get(self, name):
        """A parameter by the name NanoScope shows ("Scan Size", "Integral Gain", "Deflection Sensitivity", …), in
        the unit NanoScope shows it in. Return None for a parameter the current mode does not have."""
        raise NotImplementedError

    def experiment(self):
        """The name of the open experiment, as in EXPERIMENTS ("Tapping Mode in Air", …)."""
        raise NotImplementedError

    def engaged(self):
        raise NotImplementedError

    def stage(self):
        """(x, y) of the motorised stage in µm."""
        raise NotImplementedError

    # ---- level scan
    def set(self, name, value):
        raise NotImplementedError

    def capture(self, on_line, aborted):
        """Capture the next whole frame and return its channels:
        {"Height Sensor": {"trace": 2D array, "retrace": 2D array, "unit": "nm"}, "Amplitude Error": {...}, ...}.
        Call on_line(j, n) as lines arrive if the API reports them, and stop if aborted.is_set()."""
        raise NotImplementedError

    def ramp(self):
        """{"z_nm": array, "approach_V": array, "retract_V": array}"""
        raise NotImplementedError

    def tune(self):
        """{"frequency_kHz": array, "amplitude_mV": array, "phase_deg": array}"""
        raise NotImplementedError

    def abort(self):
        raise NotImplementedError

    # ---- level full
    def engage(self):
        raise NotImplementedError

    def withdraw(self):
        raise NotImplementedError

    def set_experiment(self, name):
        raise NotImplementedError

    def move_stage(self, x_um, y_um):
        raise NotImplementedError
