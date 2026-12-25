"""Ensure Windows checkout conversion preserves LF in tracked text files."""

import subprocess
import tempfile
from pathlib import Path

with tempfile.TemporaryDirectory() as directory:
    root = Path(directory)
    subprocess.run(
        ["git", "-c", "core.autocrlf=true", "checkout-index", "--all", f"--prefix={root.as_posix()}/"],
        check=True,
    )
    invalid = []
    for path in root.rglob("*"):
        if path.is_file() and not path.is_symlink():
            data = path.read_bytes()
            if b"\x00" not in data and b"\r\n" in data:
                invalid.append(str(path.relative_to(root)))
    if invalid:
        raise SystemExit("Unexpected CRLF after checkout: " + ", ".join(sorted(invalid)))
