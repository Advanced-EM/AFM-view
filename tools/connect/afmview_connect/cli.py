"""afmview-connect serve --adapter mock|bruker|module:factory [--binding fake|module:Class] [--level read|scan|full]

Copyright (c) 2026 Roberto dos Reis. All rights reserved.
"""
from __future__ import annotations

import argparse
import importlib


def _load(spec: str):
    mod, _, name = spec.partition(":")
    if not name:
        raise SystemExit(f"{spec!r}: give it as package.module:Name")
    return getattr(importlib.import_module(mod), name)


def load_adapter(name: str, binding: str | None = None, level: str = "read"):
    if name == "mock":
        from .adapters.mock import MockAFM

        return MockAFM()
    if name == "bruker":
        from .adapters import bruker

        if not binding:
            raise SystemExit("the Bruker adapter needs --binding package.module:Class, your NanoScopeBinding (see examples/nanoscope_binding.py), "
                             "or --binding fake to try it without hardware")
        return bruker.adapter(bruker.FakeNanoScope() if binding == "fake" else _load(binding)(), level)
    return _load(name)()  # your own: a function or class that returns an Adapter


def main(argv=None):
    p = argparse.ArgumentParser(prog="afmview-connect", description="Connect an instrument or a simulator to AFM-view (afmview-connect/1).")
    sub = p.add_subparsers(dest="cmd", required=True)
    s = sub.add_parser("serve", help="run a connector on this computer")
    s.add_argument("--adapter", default="mock", help="mock (a test AFM), bruker, or package.module:factory for your own adapter")
    s.add_argument("--binding", default=None, help="bruker: package.module:Class of your NanoScopeBinding, or fake")
    s.add_argument("--level", default="read", choices=("read", "scan", "full"), help="bruker: what may be driven (default: read, nothing)")
    s.add_argument("--port", type=int, default=8802)
    s.add_argument("--log", default="afmview-connect-audit.jsonl", help="audit log of every write and stop ('' for none)")
    s.add_argument("--token", default=None, help="pairing token (default: a new random one, printed)")
    a = p.parse_args(argv)
    from .server import serve

    srv, _ = serve(load_adapter(a.adapter, a.binding, a.level), a.port, a.token, a.log or None)
    try:
        srv.serve_forever()
    except KeyboardInterrupt:
        pass


if __name__ == "__main__":
    main()
