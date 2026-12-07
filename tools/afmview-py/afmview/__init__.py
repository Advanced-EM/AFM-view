"""afmview: script the AFM-view atomic force microscope simulator from Python.

    import afmview as av
    afm = av.connect()                      # headless on a desktop; the open exhibit inside its Python IDE
    afm.set(mode="tapping", specimen="grating", scan_size_um=30)
    afm.integral_gain = 3
    img = afm.acquire()                     # a dict of NumPy arrays (every channel, trace and retrace) with metadata
    av.show(img.height)

Backends, all with the same calls:
    av.connect("headless")   the simulator in a Node.js process, no browser (needs Node 20+)
    av.connect("live")       an exhibit open in a browser: select "Connect agent" there (needs `websockets`)
    av.connect("browser")    inside the exhibit's Python IDE (Pyodide); the default there
"""
from .microscope import Microscope, Acquisition, ForceCurve, Spectrum, connect, show, in_browser
from .transports import AfmviewError

__all__ = ["Microscope", "Acquisition", "ForceCurve", "Spectrum", "AfmviewError", "connect", "show", "in_browser"]
__version__ = "0.1.0"
