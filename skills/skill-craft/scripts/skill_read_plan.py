#!/usr/bin/env python3
"""Compatibility entry; implementation is generated from the standalone I/O owner."""

import sys as _sys
from pathlib import Path as _Path
_SCRIPT_DIR = str(_Path(__file__).resolve().parent)
_ROOT = str(_Path(__file__).resolve().parent.parent)
for _p in (_ROOT, _SCRIPT_DIR):
    if _p not in _sys.path:
        _sys.path.insert(0, _p)
from importlib.util import module_from_spec, spec_from_file_location
from pathlib import Path

_spec = spec_from_file_location(
    __name__ + "._owner", Path(__file__).resolve().parent / "_bounded_io" / "file_read.py")
_owner = module_from_spec(_spec)
_spec.loader.exec_module(_owner)

# Keep the established programmatic API as well as both CLI entry forms.
globals().update({name: value for name, value in vars(_owner).items()
                  if not name.startswith("__")})

if __name__ == "__main__":
    raise SystemExit(main())
