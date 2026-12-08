"""afmview-connect: one protocol (afmview-connect/1) between the AFM-view digital twin and real instruments.

    afmview-connect serve --adapter mock                                  # a test AFM, no hardware
    afmview-connect serve --adapter bruker --binding mylab.icon:Binding   # a Bruker AFM through NanoScope, read-only
    afmview-connect serve --adapter bruker --binding fake --level full    # the Bruker path without hardware

Copyright (c) 2026 Roberto dos Reis. All rights reserved.
"""
from .adapters.base import Adapter
from .client import Client, ConnectError
from .protocol import CONTROLS, FORMAT, Control, Description, ProtocolError
from .server import Service, serve

__all__ = ["Adapter", "Client", "ConnectError", "CONTROLS", "FORMAT", "Control", "Description", "ProtocolError", "Service", "serve"]
__version__ = "0.1.0"
