"""Shared pytest configuration for HF PaperPulse pipeline tests."""

from __future__ import annotations

import sys
from pathlib import Path

PIPELINE_DIR = Path(__file__).resolve().parent.parent
REPO_ROOT = PIPELINE_DIR.parent

for path in (str(PIPELINE_DIR), str(REPO_ROOT)):
    if path not in sys.path:
        sys.path.insert(0, path)
